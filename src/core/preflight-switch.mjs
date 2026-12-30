/**
 * Operator switch for the preflight gate, with out-of-band operator approval,
 * instant notifications, and automatic TTL re-enable.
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
      if (Number.isFinite(expMs) && now >= expMs) {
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
export function consumePreflightDisableCode(code, { home = os.homedir(), now = Date.now() } = {}) {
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

/** Fire an immediate desktop + Operator Alerts notification whenever preflight is requested/disabled/enabled. */
export function notifyPreflightSwitchEvent({ title, message, severity = 'high' } = {}) {
  if (!shouldSendLiveOperatorAlert()) return { sent: false, skipped: 'test-env' };
  let desktopSent = false;
  let alertsSent = false;
  if (process.platform === 'darwin') {
    try {
      const safeTitle = String(title || 'Present Preflight').replace(/["\\]/g, "'").slice(0, 80);
      const safeMsg = String(message || '').replace(/["\\]/g, "'").replace(/\s+/g, ' ').slice(0, 220);
      const r = spawnSync('osascript', ['-e', `display notification "${safeMsg}" with title "${safeTitle}" sound name "Ping"`], {
        stdio: 'ignore',
        timeout: 2500,
      });
      desktopSent = r.status === 0;
    } catch { /* best effort */ }
  }
  try {
    const cliBin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'total-recall.mjs');
    const r = spawnSync(process.execPath, [
      cliBin, 'alerts', 'send',
      '--title', String(title || 'Present Preflight'),
      '--message', String(message || ''),
      '--severity', severity,
      '--source', 'preflight-switch',
    ], { stdio: 'ignore', timeout: 5000 });
    alertsSent = r.status === 0;
  } catch { /* best effort */ }
  return { sent: desktopSent || alertsSent, desktopSent, alertsSent };
}

/** The one-line notice every gate call prints while the operator switch is on. */
export function disabledNotice(state) {
  const until = state?.expiresAt ? ` until ${state.expiresAt}` : '';
  return `TR-PREFLIGHT gate is disabled by the operator${state?.reason ? ` (${state.reason})` : ''}${until}; allowing this call. Re-enable with: total-recall preflight enable`;
}
