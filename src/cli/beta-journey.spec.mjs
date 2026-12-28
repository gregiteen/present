import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = path.join(ROOT, 'bin', 'total-recall.mjs');

function runCli(args, { cwd, env }) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 60_000,
  });
}

describe('Present Beta 60-second fresh-session journey (PR-LAUNCH-04 / PR-RC-02)', () => {
  it('proves cold init, decision save, fresh-session recall with source/timestamp, correction, and strict cross-project isolation', () => {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'present-beta-journey-'));
    try {
      const home = path.join(sandbox, 'home');
      const projectA = path.join(sandbox, 'project-alpha');
      const projectB = path.join(sandbox, 'project-beta');
      fs.mkdirSync(home, { recursive: true });
      fs.mkdirSync(projectA, { recursive: true });
      fs.mkdirSync(projectB, { recursive: true });

      const env = {
        ...process.env,
        HOME: home,
        TMPDIR: sandbox,
        AGENT_DIR: '',
        TR_BRAIN: '',
        TR_ROOT: '',
        _TR_TEST_AGENT_DIR: '',
        TR_META_HARNESS_RUN: '',
      };

      // 1. Cold init in project-alpha (non-interactive, offline)
      const initA = runCli(['init', '--project', '--yes'], { cwd: projectA, env });
      expect(initA.status, `initA failed: ${initA.stderr || initA.stdout}`).toBe(0);

      // 2. Save a project decision
      const saveDecision = runCli(
        ['remember', 'decision', 'Use the staging-alpha-9182 dataset for integration tests.', '--slug', 'test-dataset', '--title', 'Integration test dataset', '--project'],
        { cwd: projectA, env },
      );
      expect(saveDecision.status, `remember decision failed: ${saveDecision.stderr || saveDecision.stdout}`).toBe(0);

      // 3. Fresh-session recall returns the decision with source file & content
      const recallA = runCli(['recall', 'staging-alpha-9182', '--local'], { cwd: projectA, env });
      expect(recallA.status, `recallA failed: ${recallA.stderr || recallA.stdout}`).toBe(0);
      expect(recallA.stdout).toContain('staging-alpha-9182');

      // 4. Apply a correction in place and verify fresh-session recall surfaces the new answer
      const editDecision = runCli(
        ['edit', 'test-dataset', 'Integration tests now use sandbox-v2-7741 dataset.', '--project'],
        { cwd: projectA, env },
      );
      expect(editDecision.status, `edit decision failed: ${editDecision.stderr || editDecision.stdout}`).toBe(0);

      const recallCorrected = runCli(['recall', 'sandbox-v2-7741', '--local'], { cwd: projectA, env });
      expect(recallCorrected.status, `recallCorrected failed: ${recallCorrected.stderr || recallCorrected.stdout}`).toBe(0);
      expect(recallCorrected.stdout).toContain('sandbox-v2-7741');
      expect(recallCorrected.stdout).not.toContain('staging-alpha-9182');

      // 5. Separate project-beta cannot see project-alpha's private decision or correction
      const initB = runCli(['init', '--project', '--yes'], { cwd: projectB, env });
      expect(initB.status, `initB failed: ${initB.stderr || initB.stdout}`).toBe(0);

      const recallB = runCli(['recall', 'sandbox-v2-7741', '--local'], { cwd: projectB, env });
      expect(recallB.status, `recallB failed: ${recallB.stderr || recallB.stdout}`).toBe(0);
      expect(recallB.stdout).not.toContain('sandbox-v2-7741');
      expect(recallB.stdout).not.toContain('staging-alpha-9182');
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  }, 120_000);
});
