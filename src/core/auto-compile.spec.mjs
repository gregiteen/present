import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { autoCompileSurfaces } from './auto-compile.mjs';

/**
 * `autoCompileSurfaces` runs on every rule edit, plugin install and plugin
 * removal, so it is the highest-traffic surface writer. It previously built
 * `instructionsFile` from `resolveAgentDir()`, which is the brain's directory
 * (`<repo>/.agent`) rather than the workspace root, so a project's rules were
 * written to `<repo>/.agent/INSTRUCTIONS.md` while harnesses read
 * `<repo>/INSTRUCTIONS.md`. The call still reported success.
 */
describe('autoCompileSurfaces writes the surface where the harness reads it', () => {
  let root, previous, previousAgent, previousFanout;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-autocompile-'));
    previous = process.env._TR_TEST_AGENT_DIR;
    previousAgent = process.env.AGENT_DIR;
    previousFanout = process.env.TR_COMPILE_PROJECTS;
    delete process.env.TR_COMPILE_PROJECTS;
    delete process.env._TR_TEST_AGENT_DIR;
    delete process.env.AGENT_DIR;
    const brainDir = path.join(root, '.agent', 'skills', 'total-recall');
    fs.mkdirSync(path.join(brainDir, 'memory-vault', 'invariants'), { recursive: true });
    fs.mkdirSync(path.join(brainDir, 'memory-derived'), { recursive: true });
    fs.writeFileSync(path.join(brainDir, 'SKILL.md'), '# Project brain\n');
    fs.writeFileSync(
      path.join(brainDir, 'memory-vault', 'invariants', 'rule-a.md'),
      [
        '---',
        'type: memory',
        'slug: rule-a',
        'category: invariants',
        'title: Always do the thing',
        'project: auto-compile-fixture',
        'status: active',
        'confidence: 1',
        'importance: 5',
        'modality: must',
        'subject: system',
        'predicate: remembers_fact',
        'object: brain',
        'schema_version: 2',
        '---',
        'Always do the thing, without exception.',
        '',
      ].join('\n'),
    );
  });

  afterEach(() => {
    if (previous === undefined) delete process.env._TR_TEST_AGENT_DIR;
    else process.env._TR_TEST_AGENT_DIR = previous;
    if (previousAgent === undefined) delete process.env.AGENT_DIR;
    else process.env.AGENT_DIR = previousAgent;
    if (previousFanout === undefined) delete process.env.TR_COMPILE_PROJECTS;
    else process.env.TR_COMPILE_PROJECTS = previousFanout;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('writes a project surface at the repo root, never inside .agent/', async () => {
    const cwd = process.cwd();
    process.chdir(root);
    try {
      const ok = await autoCompileSurfaces({ layer: 'project', semantic: false, force: true, silent: true });
      expect(ok).toBe(true);
    } finally {
      process.chdir(cwd);
    }

    // The contract this pins is PLACEMENT: the surface must be the file the
    // harness reads. What is rendered into it (rule selection, budget) is a
    // separate concern with its own tests.
    const atRoot = path.join(root, 'INSTRUCTIONS.md');
    expect(fs.existsSync(atRoot), 'project surface should be at the repo root').toBe(true);
    expect(fs.readFileSync(atRoot, 'utf8')).toContain('Present: start here');

    // The bug wrote it here instead. It must never return.
    expect(
      fs.existsSync(path.join(root, '.agent', 'INSTRUCTIONS.md')),
      'surface must not be buried in .agent/',
    ).toBe(false);
  });

  it.each(['stale-surface-code', 'unknown-skip'])('does not report %s as a successful activation', async reason => {
    process.env.AGENT_DIR = path.join(root, '.agent');
    const compile = vi.fn().mockResolvedValue({ skipped: true, reason });
    const compileProjects = vi.fn();
    process.env.TR_COMPILE_PROJECTS = '1';
    expect(await autoCompileSurfaces({ layer: 'global', semantic: false, silent: true }, { compile, compileProjects })).toBe(false);
    expect(compileProjects).not.toHaveBeenCalled();
  });

  it('defaults to independent projection hashes without disabling semantic indexing', async () => {
    process.env.AGENT_DIR = path.join(root, '.agent');
    const compile = vi.fn().mockResolvedValue({ skipped: true, reason: 'vault-hash-unchanged' });
    expect(await autoCompileSurfaces({ layer: 'global', silent: true }, { compile })).toBe(true);
    expect(compile).toHaveBeenCalledWith(expect.objectContaining({ force: false, semantic: true, rebuildVectors: false }));
  });

  it('accepts a verified unchanged projection without project fanout', async () => {
    process.env.AGENT_DIR = path.join(root, '.agent');
    const compile = vi.fn().mockResolvedValue({ skipped: true, reason: 'vault-hash-unchanged' });
    const compileProjects = vi.fn();
    expect(await autoCompileSurfaces({ layer: 'global', semantic: false, force: false, silent: true }, { compile, compileProjects })).toBe(true);
    expect(compileProjects).not.toHaveBeenCalled();
  });

  it.each([[0, true], [1, false], [3, false]])('reports requested fanout result (%s failed)', async (failures, expected) => {
    process.env.AGENT_DIR = path.join(root, '.agent');
    process.env.TR_COMPILE_PROJECTS = '1';
    const compile = vi.fn().mockResolvedValue({ skipped: false });
    const compileProjects = vi.fn().mockResolvedValue(failures);
    expect(await autoCompileSurfaces({ layer: 'global', semantic: false, silent: true }, { compile, compileProjects })).toBe(expected);
    expect(compileProjects).toHaveBeenCalledOnce();
    expect(compileProjects).toHaveBeenCalledWith({ silent: true });
  });

  it('suppresses stdout and fanout banners automatically when --json is active in process.argv', async () => {
    process.env.AGENT_DIR = path.join(root, '.agent');
    process.env.TR_COMPILE_PROJECTS = '1';
    const prevArgv = process.argv;
    process.argv = [...prevArgv, '--json'];
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const compile = vi.fn().mockResolvedValue({ skipped: false });
      const compileProjects = vi.fn().mockResolvedValue(0);
      expect(await autoCompileSurfaces({ layer: 'global', semantic: false, silent: false }, { compile, compileProjects })).toBe(true);
      expect(logSpy).not.toHaveBeenCalled();
      expect(errSpy).not.toHaveBeenCalled();
      expect(compileProjects).toHaveBeenCalledWith({ silent: true });
    } finally {
      process.argv = prevArgv;
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  it('automatically deduplicates duplicate rules on compile, short-circuits when unchanged, and stays silent under --json (PF-RULES-AUTO-01)', async () => {
    process.env.AGENT_DIR = path.join(root, '.agent');
    const vaultDir = path.join(root, '.agent', 'skills', 'total-recall', 'memory-vault');
    fs.writeFileSync(
      path.join(vaultDir, 'invariants', 'invariants-0123abcd.md'),
      [
        '---',
        'type: memory',
        'slug: invariants-0123abcd',
        'category: invariants',
        'title: Duplicate copy',
        'project: auto-compile-fixture',
        'status: active',
        'confidence: 0.9',
        'importance: 4',
        'modality: must',
        'subject: system',
        'predicate: remembers_fact',
        'object: brain',
        'created: 2026-12-15T00:00:00.000Z',
        'updated: 2026-12-15T00:00:00.000Z',
        'last_accessed: 2026-12-15T00:00:00.000Z',
        'source:',
        '  type: manual',
        '  session_id: test',
        '  evidence_count: 1',
        'decay:',
        '  half_life_days: 365',
        '  access_count: 1',
        'schema_version: 2',
        '---',
        'Always do the thing, without exception.',
        '',
      ].join('\n'),
    );

    const prevArgv = process.argv;
    process.argv = [...prevArgv, '--json'];
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const compile = vi.fn().mockResolvedValue({ skipped: false });
      expect(await autoCompileSurfaces({ layer: 'global', semantic: false, silent: false }, { compile })).toBe(true);
      expect(logSpy).not.toHaveBeenCalled();

      const dupContent = fs.readFileSync(path.join(vaultDir, 'invariants', 'invariants-0123abcd.md'), 'utf8');
      expect(dupContent).toContain('status: archived');
      expect(dupContent).toContain('superseded_by: rule-a');

      const statePath = path.join(root, '.agent', 'skills', 'total-recall', 'memory-derived', 'rule-dedupe-fleet-state.json');
      expect(fs.existsSync(statePath)).toBe(true);
    } finally {
      process.argv = prevArgv;
      logSpy.mockRestore();
    }
  });

});
