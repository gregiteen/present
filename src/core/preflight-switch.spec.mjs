import { test } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { requestDesktopReply, notifyPreflightSwitchEvent, createPreflightDisableRequest, consumePreflightDisableCode, readPreflightSwitch, setPreflightSwitch, preflightSwitchFile, disabledNotice, notifyPreflightApproval } from './preflight-switch.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tr-preflight-switch-'));

test('default is enabled: no file means the gate enforces', () => {
  assert.deepEqual(readPreflightSwitch(tmp()), { disabled: false });
});

test('setPreflightSwitch(true) disables; false enables again', () => {
  const brain = tmp();
  const on = setPreflightSwitch(true, { brainDir: brain, reason: 'fixing', now: 1000 });
  assert.equal(on.disabled, true);
  assert.equal(on.reason, 'fixing');
  assert.deepEqual(readPreflightSwitch(brain, { now: 1000 }), {
    disabled: true, reason: 'fixing', at: new Date(1000).toISOString(), expiresAt: on.expiresAt,
  });
  assert.deepEqual(readPreflightSwitch(brain, { now: Date.parse(on.expiresAt) }), {
    disabled: false, expiredAt: on.expiresAt,
  });
  setPreflightSwitch(false, { brainDir: brain });
  assert.deepEqual(readPreflightSwitch(brain), { disabled: false });
});

test('an unreadable or malformed switch file leaves the gate enabled', () => {
  const brain = tmp();
  fs.mkdirSync(path.dirname(preflightSwitchFile(brain)), { recursive: true });
  fs.writeFileSync(preflightSwitchFile(brain), '{not json');
  assert.deepEqual(readPreflightSwitch(brain), { disabled: false });
  fs.writeFileSync(preflightSwitchFile(brain), JSON.stringify({ disabled: 'yes' }));
  assert.deepEqual(readPreflightSwitch(brain), { disabled: false });
});

test('the disabled notice names the reason and the re-enable command', () => {
  assert.match(disabledNotice({ disabled: true, reason: 'x' }), /disabled by the operator \(x\)/);
  assert.match(disabledNotice({ disabled: true, reason: 'x' }), /preflight enable/);
});

test('the macOS operator approval sends a short message privately and opens Terminal', () => {
  const run = (program, args, options) => {
    assert.equal(program, 'terminal-notifier');
    assert.equal(args.includes('com.apple.Terminal'), true);
    assert.equal(args.join(' ').includes('123456'), false);
    assert.match(options.input, /^Code 123456\./);
    return { status: 0 };
  };
  assert.equal(notifyPreflightApproval('123456', { run, platform: 'darwin', live: true }), true);
  assert.equal(notifyPreflightApproval('123456', { run: () => ({ status: 1 }), platform: 'darwin', live: true }), false);
});


test('manual pause survives a year, explicit enable restores enforcement', () => {
  const brainDir = tmp();
  try {
    setPreflightSwitch(true, { brainDir, ttlMs: null, now: 1000, approvedBy: 'operator-direct' });
    const state = readPreflightSwitch(brainDir, { now: 366 * 86400000 });
    assert.equal(state.disabled, true);
    assert.equal(state.expiresAt, undefined);
    assert.match(disabledNotice(state), /until manually enabled/);
    setPreflightSwitch(false, { brainDir });
    assert.equal(readPreflightSwitch(brainDir).disabled, false);
  } finally { fs.rmSync(brainDir, { recursive: true, force: true }); }
});

test('timed approval cannot authorize an indefinite pause or be replayed', () => {
  const home = tmp();
  try {
    const { code } = createPreflightDisableRequest({ home, reason: 'repair' });
    assert.equal(consumePreflightDisableCode(code, { home, untilEnabled: true }).ok, false);
    assert.equal(consumePreflightDisableCode(code, { home }).ok, true);
    assert.equal(consumePreflightDisableCode(code, { home }).ok, false);
    const manual = createPreflightDisableRequest({ home, reason: 'repair', untilEnabled: true });
    assert.equal(consumePreflightDisableCode(manual.code, { home, untilEnabled: true }).ok, true);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('switch events use just the incident owner, never a second AppleScript banner', () => {
  const calls = [];
  const result = notifyPreflightSwitchEvent({ title: 'Paused', message: 'Manual' }, {
    live: true, run(...args) { calls.push(args); return { status: 0 }; },
  });
  assert.equal(result.sent, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], process.execPath);
  assert.deepEqual(calls[0][1].slice(1, 3), ['alerts', 'send']);
});

test('only a typed desktop reply can reach approval validation', () => {
  const run = (stdout, status = 0) => requestDesktopReply('123456', {
    live: true, platform: 'darwin', run(binary, args, opts) {
      assert.equal(binary, 'terminal-notifier');
      assert.ok(args.includes('-reply'));
      assert.ok(!args.join(' ').includes('123456'));
      assert.match(opts.input, /123456/);
      return { status, stdout };
    },
  });
  assert.equal(run('@ACTIONCLICKED'), null);
  assert.equal(run('123456', 6), null);
  assert.equal(run(''), null);
  assert.equal(run('654321\n'), '654321');
});
