import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  preloadRepositoryContext,
  readContextPreload,
  readPreloadedProjectSummary,
  readPreloadedRulesVerify,
  invalidateContextPreload,
  projectDocsSignature,
} from './context-preload.mjs';
import { saveEmbeddingToIndex } from './embeddings.mjs';

describe('context-preload (PR-SPEED-02)', () => {
  it('preloads binary vector sidecars, 5-doc project summary, and revision-bound rules verify, and invalidates on edits', async ({ onTestFinished }) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-preload-spec-'));
    onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));

    const derivedDir = path.join(root, '.agent', 'skills', 'total-recall', 'memory-derived');
    const docsDir = path.join(root, 'docs', 'projects', 'in-progress', 'SAMPLE_PLAN');
    fs.mkdirSync(derivedDir, { recursive: true });
    fs.mkdirSync(docsDir, { recursive: true });
    const trackerPath = path.join(docsDir, 'SAMPLE_PLAN_PROJECT_TRACKER.md');
    fs.writeFileSync(trackerPath, '# Sample Plan — Tracker\n- [ ] **SP-01** Initial task\n');

    saveEmbeddingToIndex(derivedDir, 'node-alpha', new Array(768).fill(0.25));

    const fakeNodes = [
      { slug: 'rule-one', category: 'invariants', status: 'active', body: 'Always preserve data.' },
      { slug: 'edit-rule', category: 'invariants', status: 'active', tags: ['context:action:edit'], body: 'Verify before commit.' },
    ];
    const now = Date.parse('2026-12-28T10:00:00Z');
    const summaryStub = {
      ok: true,
      repo: path.basename(root),
      project: 'SAMPLE_PLAN',
      state: 'ready',
      docsFolder: docsDir,
      tasks: { next: '**SP-01** Initial task' },
    };

    const result = await preloadRepositoryContext({
      root,
      projectRoot: root,
      derivedDir,
      indexScopes: [{ layer: 'project', derivedDir }],
      nodes: fakeNodes,
      sourceRevision: 'rev-1',
      skills: { 'SKILL.md': 'hash-a' },
      computeProjectSummary: async () => summaryStub,
      runRulesVerify: async () => ({ ok: true, out: '✔ rules verify clean', err: '', code: 0, timedOut: false }),
      now,
    });

    expect(result.ok).toBe(true);
    expect(result.vectorScopes[0].vectors).toBe(1);
    expect(fs.existsSync(path.join(derivedDir, 'embeddings-f64-v1.bin'))).toBe(true);
    expect(fs.statSync(result.preloadFile).mode & 0o077).toBe(0);
    expect(result.actionSets['read'].ruleCount).toBe(1);
    expect(result.actionSets['read,edit,test'].ruleCount).toBe(2);

    const record = readContextPreload(derivedDir);
    expect(record?.sourceRevision).toBe('rev-1');

    // Hit when 5-doc signature matches
    const cachedSummary = readPreloadedProjectSummary(derivedDir, root, { now: now + 5000 });
    expect(cachedSummary).toEqual({ hit: true, summary: summaryStub });

    // Edit tracker doc -> signature changes -> immediate miss
    const beforeSig = projectDocsSignature(root);
    fs.writeFileSync(trackerPath, '# Sample Plan — Tracker\n- [x] **SP-01** Completed task plus extra text\n');
    expect(projectDocsSignature(root)).not.toBe(beforeSig);
    expect(readPreloadedProjectSummary(derivedDir, root, { now: now + 5000 }).hit).toBe(false);

    // Rules verify hit only when expectedSourceRevision, live revisionFn, and skills match
    const rvHit = readPreloadedRulesVerify(derivedDir, root, {
      expectedSourceRevision: 'rev-1',
      skills: { 'SKILL.md': 'hash-a' },
      now: now + 5000,
      revisionFn: () => 'rev-1',
    });
    expect(rvHit).toBeNull(); // runRulesVerify checked currentRuleRevision(root), so store explicit record to test revisionFn
    const preloadJson = JSON.parse(fs.readFileSync(result.preloadFile, 'utf8'));
    preloadJson.rulesVerify = {
      ok: true,
      out: '✔ rules verify clean',
      err: '',
      code: 0,
      sourceRevision: 'rev-1',
      at: new Date(now).toISOString(),
    };
    fs.writeFileSync(result.preloadFile, JSON.stringify(preloadJson), { mode: 0o600 });

    const rvValid = readPreloadedRulesVerify(derivedDir, root, {
      expectedSourceRevision: 'rev-1',
      skills: { 'SKILL.md': 'hash-a' },
      now: now + 5000,
      revisionFn: () => 'rev-1',
    });
    expect(rvValid).toMatchObject({ ok: true, preloaded: true, out: '✔ rules verify clean' });

    // Revision drift invalidates preloaded rules verify
    expect(readPreloadedRulesVerify(derivedDir, root, {
      expectedSourceRevision: 'rev-1',
      skills: { 'SKILL.md': 'hash-a' },
      now: now + 5000,
      revisionFn: () => 'rev-2',
    })).toBeNull();

    // Skill hash drift invalidates preloaded rules verify
    expect(readPreloadedRulesVerify(derivedDir, root, {
      expectedSourceRevision: 'rev-1',
      skills: { 'SKILL.md': 'hash-b' },
      now: now + 5000,
      revisionFn: () => 'rev-1',
    })).toBeNull();

    invalidateContextPreload(derivedDir);
    expect(readContextPreload(derivedDir)).toBeNull();
  });
});
