/**
 * Operator switch for the preflight gate, with out-of-band operator approval,
 * instant notifications, and manual or timed re-enable.
 *
 * Default is enabled (the gate enforces). A missing, unreadable, or expired
 * switch file means enabled so preflight can never stay disabled accidentally.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { globalBrainDirFor } from './brain-registry.mjs';

export const DEFAULT_DISABLE_TTL_MS = 15 * 60 * 1000;
export const MAX_AGENT_DISABLE_TTL_MS = 60 * 60 * 1000;
export const DISABLE_REQUEST_TTL_MS = 10 * 60 * 1000;

export function preflightSwitchFile(brainDir = globalBrainDirFor()) {
  return path.join(brainDir, 'config', 'preflight.json');
}

export function disableRequestDir(home = os.homedir()) {
  return path.join(home, '.agent', 'tr-preflight', 'disable-requests');
}

function pendingDisableRequestFile(home = os.homedir()) {
  return path.join(disableRequestDir(home), 'pending.json');
}

const sha256Hex = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

/** Read the operator switch. Missing/unreadable/invalid/expired => enabled (the gate enforces). */
export function readPreflightSwitch(brainDir = globalBrainDirFor(), { now = Date.now() } = {}) {
  try {
    const parsed = JSON.parse(fs.readFileSync(preflightSwitchFile(brainDir), 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { disabled: false };
    if (parsed.disabled !== true) return { disabled: false };
    if (typeof parsed.expiresAt === 'string') {
      const expMs = Date.parse(parsed.expiresAt);
      if (!Number.isFinite(expMs)) return { disabled: false };
      if (now >= expMs) {
        return { disabled: false, expiredAt: parsed.expiresAt };
      }
    }
    return {
      disabled: true,
      reason: typeof parsed.reason === 'string' ? parsed.reason : null,
      at: typeof parsed.at === 'string' ? parsed.at : null,
      ...(typeof parsed.expiresAt === 'string' && { expiresAt: parsed.expiresAt }),
      ...(typeof parsed.approvedBy === 'string' && { approvedBy: parsed.approvedBy }),
    };
  } catch {
    return { disabled: false };
  }
}

/** Operator control: true disables the gate (with default 15m TTL); false enables it again. */
export function setPreflightSwitch(disabled, {
  reason = null,
  ttlMs = DEFAULT_DISABLE_TTL_MS,
  approvedBy = null,
  brainDir = globalBrainDirFor(),
  now = Date.now(),
} = {}) {
  const file = preflightSwitchFile(brainDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const effectiveTtl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : null;
  const next = disabled
    ? {
        disabled: true,
        reason: reason || null,
        at: new Date(now).toISOString(),
        ...(effectiveTtl && { expiresAt: new Date(now + effectiveTtl).toISOString() }),
        ...(approvedBy && { approvedBy }),
      }
    : { disabled: false, at: new Date(now).toISOString() };
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  return next;
}

/** Create a single-use 6-digit operator approval challenge stored hashed under 0o700/0o600. */
export function createPreflightDisableRequest({
  reason,
  home = os.homedir(),
  now = Date.now(),
  untilEnabled = false,
  harness = null,
  cwd = process.cwd(),
} = {}) {
  const code = String(crypto.randomInt(100000, 1000000));
  const dir = disableRequestDir(home);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch { /* best effort */ }
  const expiresAt = new Date(now + DISABLE_REQUEST_TTL_MS).toISOString();
  const record = {
    codeHash: sha256Hex(code),
    reason: String(reason || '').trim(),
    untilEnabled,
    requestedAt: new Date(now).toISOString(),
    expiresAt,
    harness,
    cwd,
  };
  const file = pendingDisableRequestFile(home);
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
  return { code, expiresAt, record };
}

/** Verify and consume a single-use 6-digit approval code. */
export function consumePreflightDisableCode(code, { untilEnabled = false, home = os.homedir(), now = Date.now() } = {}) {
  const normalized = String(code || '').trim();
  if (!/^\d{6}$/.test(normalized)) return { ok: false, error: 'Approval code must be a 6-digit number.' };
  const file = pendingDisableRequestFile(home);
  let record;
  try {
    record = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { ok: false, error: 'No pending preflight disable request found. Run `present preflight request-disable --reason "..."` first.' };
  }
  const expMs = Date.parse(record?.expiresAt || '');
  if (!Number.isFinite(expMs) || now >= expMs) {
    try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
    return { ok: false, error: 'Pending preflight disable code expired (10m limit). Request a new code.' };
  }
  if (untilEnabled !== (record.untilEnabled === true)) {
    return { ok: false, error: 'Pause duration differs from the approval request. Request a matching code.' };
  }
  const expected = Buffer.from(String(record.codeHash || ''), 'hex');
  const actual = Buffer.from(sha256Hex(normalized), 'hex');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    return { ok: false, error: 'Invalid preflight disable approval code.' };
  }
  try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
  return { ok: true, reason: record.reason || null };
}

/** True when running in a live non-test user home where real operator notifications should fire. */
function shouldSendLiveOperatorAlert() {
  if (process.env.VITEST || process.env.VITEST_WORKER_ID || process.env.NODE_ENV === 'test') return false;
  if (process.env._TR_TEST_AGENT_DIR) return false;
  if (process.env.AGENT_DIR && !process.env.AGENT_DIR.startsWith(path.join(os.homedir(), '.agent'))) return false;
  const tmp = os.tmpdir();
  const home = os.homedir();
  if (!home || home.startsWith(tmp) || home.startsWith('/private/var/folders/') || home.startsWith('/var/folders/')) return false;
  return true;
}

/** Deliver the code to the operator's desktop, outside the ordinary alert log. */
export function notifyPreflightApproval(code, { untilEnabled = false, run = spawnSync, platform = process.platform, live = shouldSendLiveOperatorAlert() } = {}) {
  if (!live || platform !== 'darwin' || !/^\d{6}$/.test(code)) return false;
  try {
    const result = run('terminal-notifier', [
      '-title', 'Present Preflight Approval',
      '-group', 'present-preflight-approval',
      '-activate', 'com.apple.Terminal',
      '-sound', 'Ping',
    ], { input: `Code ${code}. Expires in 10 minutes. ${untilEnabled ? 'Pause until manually enabled.' : 'Timed pause.'}\n`, stdio: ['pipe', 'ignore', 'ignore'], timeout: 2500 });
    return result.status === 0;
  } catch { return false; }
}

/** Keep the approval response in this process. Clicks, timeouts and dismissals never authorize. */
export function requestDesktopReply(code, { report = () => {}, run = spawnSync, platform = process.platform, live = shouldSendLiveOperatorAlert() } = {}) {
  if (!live || platform !== 'darwin' || !/^\d{6}$/.test(code)) return null;
  try {
    const result = run('terminal-notifier', [
      '-title', 'Present • Pause preflight until manually enabled?',
      '-group', 'present-preflight-approval',
      '-reply', 'Type the six digits to approve',
      '-timeout', '300', '-sound', 'Ping',
    ], {
      input: `Hover → Reply → enter ${code}. Keep all harnesses paused until you enable them.\n`,
      encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], timeout: 305000,
    });
    const answer = String(result.stdout || '').trim();
    if (result.status === 0 && /^\d{6}$/.test(answer)) return answer;
    report(['@CLOSED', '@ACTIONCLICKED', '@TIMEOUT'].includes(answer) ? answer : 'notifier status ' + (result.status ?? result.error?.code ?? 'unknown'));
  } catch { report('notifier unavailable'); }
  return null;
}

/** The incident owner sends one clickable banner. Never send a parallel Script Editor alert. */
export function notifyPreflightSwitchEvent({ title, message, severity = 'high' } = {}, {
  live = shouldSendLiveOperatorAlert(), run = spawnSync,
} = {}) {
  if (!live) return { sent: false, skipped: 'test-env' };
  let alertsSent = false;
  try {
    const cliBin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'total-recall.mjs');
    const r = run(process.execPath, [
      cliBin, 'alerts', 'send',
      '--title', String(title || 'Present Preflight'),
      '--message', String(message || ''),
      '--severity', severity,
      '--source', 'preflight-switch',
    ], { stdio: 'ignore', timeout: 5000 });
    alertsSent = r.status === 0;
  } catch { /* best effort */ }
  return { sent: alertsSent, alertsSent };
}

/** The one-line notice every gate call prints while the operator switch is on. */
export function disabledNotice(state) {
  const until = state?.expiresAt ? ` until ${state.expiresAt}` : ' until manually enabled';
  return `TR-PREFLIGHT gate is disabled by the operator${state?.reason ? ` (${state.reason})` : ''}${until}; allowing this call. Re-enable with present preflight enable`;
}
