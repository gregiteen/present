import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import {
  controlPlaneSecretReadDenial,
  decide,
  isPlainTotalRecall,
  isSatisfyingCommand,
  preflightDisableApprovalDenial,
  splitSequentialSegments,
} from './preflight-gate.mjs';
import {
  consumePreflightDisableCode,
  createPreflightDisableRequest,
  readPreflightSwitch,
  setPreflightSwitch,
} from './preflight-switch.mjs';
import { safePath } from '../cli/fs.mjs';
import { matchRoutedSkills } from '../cli/context.mjs';
import { currentRuleSet } from './rule-source.mjs';
import { SKILLS, acknowledge, findRoot, markSessionAck, touchProjectDocs } from './preflight-receipt.mjs';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'total-recall.mjs');

describe('PR-ENFORCE-P0-01..05: Helpful-by-design zero-bypass enforcement', () => {
  const consulted = { check: () => ({ ok: true, problems: [] }), recentConsult: () => true };

  it('PR-ENFORCE-P0-02: allows chaining valid present commands (including fs grep and satisfying commands) while blocking pipes and raw shell', () => {
    expect(splitSequentialSegments('cd /repo && present fs grep "needle" src && present alerts --help')).toEqual([
      'cd /repo',
      'present fs grep "needle" src',
      'present alerts --help',
    ]);
    expect(splitSequentialSegments('present fs grep "needle" src | head -5')).toBeNull();

    expect(isSatisfyingCommand('present context --skill git && present context --skill openwiki')).toBe(true);
    expect(isSatisfyingCommand('cd /repo && present recall "topic" --local && present help "deploy"')).toBe(true);
    expect(isSatisfyingCommand('present context --skill git && rm -rf /tmp/x')).toBe(false);
    expect(isSatisfyingCommand('present tr-preflight --ack --task "x" | head -5')).toBe(false);

    expect(isPlainTotalRecall('present project-manager status && present git status --short')).toBe(true);
    expect(isPlainTotalRecall('present project-manager status; ls -la')).toBe(false);

    expect(decide({ tool: 'shell', command: 'cd /repo && present fs grep "section" src && present alerts --help' }, consulted).decision).toBe('allow');
    expect(decide({ tool: 'shell', command: 'present fs grep "section" src && ls' }, consulted)).toMatchObject({ decision: 'deny', rule: 'cli-first' });
    expect(decide({ tool: 'shell', command: 'present fs grep "section" src && rg raw' }, consulted)).toMatchObject({ decision: 'deny', rule: 'grep' });
    expect(decide({ tool: 'shell', command: 'present fs grep "section" src | head -10' }, consulted)).toMatchObject({ decision: 'deny', rule: 'grep' });
  });

  it('PR-ENFORCE-P0-02: supports universal --head and --tail on non-capsule commands and refuses them on capsules', () => {
    const headRun = spawnSync(process.execPath, [BIN, 'preflight', '--help', '--head', '4'], { encoding: 'utf8' });
    expect(headRun.status).toBe(0);
    const lines = headRun.stdout.trimEnd().split('\n');
    expect(lines.length).toBe(5);
    expect(lines.at(-1)).toContain('truncated to --head 4');

    const tailRun = spawnSync(process.execPath, [BIN, 'preflight', '--help', '--tail', '3'], { encoding: 'utf8' });
    expect(tailRun.status).toBe(0);
    expect(tailRun.stdout).toContain('earlier lines omitted via --tail 3');

    const blockedCapsule = spawnSync(process.execPath, [BIN, 'context', 'test query', '--head', '5'], { encoding: 'utf8' });
    expect(blockedCapsule.status).toBe(1);
    expect(blockedCapsule.stderr).toContain('--head and --tail cannot be used on preflight or context capsules');
  });

  it('PR-ENFORCE-P0-03: auto-routes git and openwiki rules on read capsules', () => {
    const index = { git: { count: 2, hash: 'g1' }, openwiki: { count: 2, hash: 'o1' }, deploy: { count: 3, hash: 'd1' } };
    expect(matchRoutedSkills('inspect architecture', '/tmp/example-app', index, ['read'])).toEqual(['git', 'openwiki']);
  });

  it('PR-ENFORCE-P0-04: requires 6-digit operator code for agent preflight disable, blocks reading disable-requests, and enforces expiresAt TTL', () => {
    expect(preflightDisableApprovalDenial('present preflight disable --reason "bypass"')).toMatchObject({
      decision: 'deny',
      rule: 'preflight:operator-approval-required',
    });
    expect(preflightDisableApprovalDenial('present preflight disable --reason "approved repair" --code 482915')).toBeNull();
    expect(decide({ tool: 'shell', command: 'present preflight disable --reason "no code"' }, consulted)).toMatchObject({
      decision: 'deny',
      rule: 'preflight:operator-approval-required',
    });

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-disable-approval-'));
    const brainDir = path.join(tmpHome, '.agent', 'skills', 'total-recall');
    try {
      const { code } = createPreflightDisableRequest({ reason: 'broken gate test', home: tmpHome, now: 1_000_000, harness: 'agy' });
      expect(code).toMatch(/^\d{6}$/);

      // Agents cannot read disable-requests via gate or fs.safePath
      const pendingPath = path.join(tmpHome, '.agent', 'tr-preflight', 'disable-requests', 'pending.json');
      expect(controlPlaneSecretReadDenial({ tool: 'read', path: pendingPath }, tmpHome)).toMatchObject({
        decision: 'deny',
        rule: 'control-plane:secret-read',
      });
      expect(controlPlaneSecretReadDenial({ tool: 'shell', command: `cat ${pendingPath}` }, tmpHome)).toMatchObject({
        decision: 'deny',
        rule: 'control-plane:secret-read',
      });
      expect(() => safePath(pendingPath, tmpHome, { allowOutside: true })).toThrow(/forbidden/);

      // Wrong code fails without consuming; right code succeeds once (single-use)
      const wrongCode = code === '111111' ? '222222' : '111111';
      expect(consumePreflightDisableCode(wrongCode, { home: tmpHome, now: 1_001_000 }).ok).toBe(false);
      const consumed = consumePreflightDisableCode(code, { home: tmpHome, now: 1_001_000 });
      expect(consumed).toEqual({ ok: true, reason: 'broken gate test' });
      expect(consumePreflightDisableCode(code, { home: tmpHome, now: 1_002_000 }).ok).toBe(false);

      // TTL auto-re-enables after expiresAt
      setPreflightSwitch(true, { reason: 'short repair', ttlMs: 60_000, approvedBy: 'operator-code', brainDir, now: 2_000_000 });
      expect(readPreflightSwitch(brainDir, { now: 2_030_000 }).disabled).toBe(true);
      expect(readPreflightSwitch(brainDir, { now: 2_060_001 })).toMatchObject({ disabled: false });
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it('PR-ENFORCE-P0-01: redirects direct edits on gitignored SSSS-projected docs/projects files to present project-manager doc/log', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-pm-cas-guard-'));
    const home = path.join(tmp, 'home');
    const repo = path.join(tmp, 'repo');
    try {
      fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
      fs.mkdirSync(path.join(repo, 'docs', 'projects', 'in-progress', 'DEMO'), { recursive: true });
      fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\ndocs/projects/\n');
      const tracker = path.join(repo, 'docs', 'projects', 'in-progress', 'DEMO', 'DEMO_PROJECT_TRACKER.md');
      fs.writeFileSync(tracker, '# DEMO\n');
      for (const base of [home, repo]) {
        for (const rel of SKILLS) {
          const f = path.join(base, rel);
          fs.mkdirSync(path.dirname(f), { recursive: true });
          fs.writeFileSync(f, rel);
        }
      }
      const root = findRoot(repo);
      const session = 'pm-cas-sess';
      acknowledge({
        root,
        task: 'test pm cas',
        home,
        session,
        run: (a) => (a[0] === 'context' ? { ok: true, out: 'ready:true tokens:1 version:aa rules_hash:bb', err: '', code: 0 } : { ok: true, out: '', err: '', code: 0 }),
      });
      markSessionAck(root, session, { home });
      touchProjectDocs(root, session, { home });

      const env = { ...process.env, HOME: home, AGENT_DIR: path.join(home, '.agent'), _TR_TEST_AGENT_DIR: '', TR_META_HARNESS_RUN: '' };
      const res = spawnSync(process.execPath, [BIN, 'preflight', 'gate'], {
        cwd: root,
        env,
        input: JSON.stringify({ tool: 'write', path: tracker, cwd: root, session_id: session }),
        encoding: 'utf8',
      });
      expect(res.status).toBe(2);
      const verdict = JSON.parse(res.stdout.trim().split('\n').pop());
      expect(verdict.decision).toBe('deny');
      expect(verdict.rule).toBe('project-manager:first');
      expect(verdict.reason).toContain('present project-manager doc');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
