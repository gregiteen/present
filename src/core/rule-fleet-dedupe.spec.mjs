import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyRuleFleetDedupe,
  chooseKeeperRule,
  computeRuleVaultDigest,
  formatFleetSortPlanTsv,
  hasLegacyBrandDebt,
  maintainRuleDedupe,
  planRuleFleetDedupe,
} from './rule-fleet-dedupe.mjs';
import { readStoredNode } from './rule-sort.mjs';

function writeRuleFile(vaultDir, category, slug, frontmatterLines, body) {
  const dir = path.join(vaultDir, category);
  fs.mkdirSync(dir, { recursive: true });
  const content = [
    '---',
    'type: memory',
    `slug: ${slug}`,
    `category: ${category}`,
    `title: ${slug}`,
    'status: active',
    'confidence: 1',
    'importance: 4',
    'modality: must',
    'created: 2026-12-01T00:00:00.000Z',
    'updated: 2026-12-01T00:00:00.000Z',
    'last_accessed: 2026-12-01T00:00:00.000Z',
    'source:',
    '  type: manual',
    '  session_id: test',
    '  evidence_count: 1',
    'decay:',
    '  half_life_days: 365',
    '  access_count: 1',
    'schema_version: 2',
    ...frontmatterLines,
    '---',
    '',
    body,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(dir, `${slug}.md`), content, 'utf8');
}

describe('rule-fleet-dedupe (PF-RULES-TOOLS-01)', () => {
  let rootDir;
  let globalBrainDir;
  let globalVaultDir;
  let projAlphaRoot;
  let projAlphaBrain;
  let projAlphaVault;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'present-fleet-dedupe-'));
    globalBrainDir = path.join(rootDir, 'agent/skills/total-recall');
    globalVaultDir = path.join(globalBrainDir, 'memory-vault');
    projAlphaRoot = path.join(rootDir, 'repo-alpha');
    projAlphaBrain = path.join(projAlphaRoot, '.agent/skills/total-recall');
    projAlphaVault = path.join(projAlphaBrain, 'memory-vault');

    fs.mkdirSync(path.join(globalBrainDir, 'config'), { recursive: true });
    fs.mkdirSync(globalVaultDir, { recursive: true });
    fs.mkdirSync(projAlphaVault, { recursive: true });

    fs.writeFileSync(
      path.join(globalBrainDir, 'config/project-registry.json'),
      JSON.stringify([
        {
          name: 'repo-alpha',
          path: projAlphaRoot,
          brainDir: projAlphaBrain,
          project_id: '11111111-2222-4333-8444-555555555555',
        },
      ]),
      'utf8',
    );

    // Global canonical Present-branded rule + legacy Total Recall duplicate
    writeRuleFile(
      globalVaultDir,
      'invariants',
      'present-clean-home',
      ['tags: [context:universal]'],
      'Keep Present Home reserved strictly for alerts and requested artifacts via the present CLI.',
    );
    writeRuleFile(
      globalVaultDir,
      'invariants',
      'invariants-legacy01',
      ['tags: [context:universal]'],
      'Keep VibeBrain Remote reserved strictly for alerts and requested artifacts via the total-recall CLI.',
    );

    // Global rule with concise directive + project copy matching the concise directive
    writeRuleFile(
      globalVaultDir,
      'invariants',
      'ssss-sole-ssot',
      [
        'tags: [context:universal]',
        'x_context_concise:',
        '  directive: "Use SSSS VFS as sole SSOT and treat SQLite strictly as a disposable projection."',
      ],
      'Treat SSSS VFS documents and event envelopes as the sole Single Source of Truth across every repository.',
    );
    writeRuleFile(
      projAlphaVault,
      'invariants',
      'local-ssss-copy',
      [],
      'Use SSSS VFS as sole SSOT and treat SQLite strictly as a disposable projection.',
    );

    // Meta-prohibition rule mentioning legacy names should NOT be flagged as legacyBrandDebt
    writeRuleFile(
      globalVaultDir,
      'invariants',
      'invariants-919acb95',
      ['tags: [context:universal]'],
      "Never use the legacy names 'Total Recall' or 'VibeBrain Remote'; always use Present and Present Home.",
    );
  });

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it('prefers Present-branded semantic slugs over legacy-branded generated slugs', () => {
    const clean = { slug: 'present-clean-home', body: 'Use Present Home.', created: '2026-12-20T00:00:00Z' };
    const legacy = { slug: 'invariants-deadbeef', body: 'Use VibeBrain Remote.', created: '2026-11-01T00:00:00Z' };
    expect(hasLegacyBrandDebt(clean)).toBe(false);
    expect(hasLegacyBrandDebt(legacy)).toBe(true);
    const { keeper, retired } = chooseKeeperRule(legacy, clean);
    expect(keeper.slug).toBe('present-clean-home');
    expect(retired.slug).toBe('invariants-deadbeef');
  });

  it('plans fleet-wide deterministic duplicates, exports TSV, and retires duplicates fail-closed with snapshots', async () => {
    const plan = planRuleFleetDedupe({ globalBrainDir, allBrains: true, budget: 7000 });
    expect(plan.totals.brainsScanned).toBe(2);
    expect(plan.totals.deterministicDuplicates).toBe(2);
    expect(plan.totals.totalLegacyBrandRules).toBe(1);

    const globalMerge = plan.deterministicMerges.find((m) => m.brain === 'global');
    expect(globalMerge.retiredSlug).toBe('invariants-legacy01');
    expect(globalMerge.keeperSlug).toBe('present-clean-home');

    const projMerge = plan.deterministicMerges.find((m) => m.brain === 'repo-alpha');
    expect(projMerge.retiredSlug).toBe('local-ssss-copy');
    expect(projMerge.keeperSlug).toBe('ssss-sole-ssot');
    expect(projMerge.keeperLayer).toBe('global');

    const tsv = formatFleetSortPlanTsv(plan);
    expect(tsv).toContain('invariants-legacy01\tmerge:present-clean-home');
    expect(tsv).toContain('local-ssss-copy\tmerge:global:ssss-sole-ssot');

    // Fail-closed when snapshot fails: zero vault mutations
    const failedApply = await applyRuleFleetDedupe(plan, {
      snapshotFn: () => ({ success: false, error: 'disk full' }),
    });
    expect(failedApply.ok).toBe(false);
    expect(failedApply.retiredCount).toBe(0);
    expect(readStoredNode('invariants-legacy01', globalVaultDir).status).toBe('active');

    // Succeeds when snapshot succeeds, archiving retired rules with superseded_by
    const snapshotsTaken = [];
    const applied = await applyRuleFleetDedupe(plan, {
      snapshotFn: (reason, vDir) => {
        snapshotsTaken.push({ reason, vDir });
        return { success: true, snapshot_id: `snap-${snapshotsTaken.length}`, path: `/tmp/snap-${snapshotsTaken.length}.tar.gz` };
      },
    });
    expect(applied.ok).toBe(true);
    expect(applied.retiredCount).toBe(2);
    expect(snapshotsTaken.length).toBe(2);

    const retiredGlobal = readStoredNode('invariants-legacy01', globalVaultDir);
    expect(retiredGlobal.status).toBe('archived');
    expect(retiredGlobal.superseded_by).toBe('present-clean-home');

    const retiredProj = readStoredNode('local-ssss-copy', projAlphaVault);
    expect(retiredProj.status).toBe('archived');
    expect(retiredProj.superseded_by).toBe('ssss-sole-ssot');

    // Re-planning after apply yields 0 deterministic duplicates and 0 legacy-brand rules
    const afterPlan = planRuleFleetDedupe({ globalBrainDir, allBrains: true, budget: 7000 });
    expect(afterPlan.totals.deterministicDuplicates).toBe(0);
    expect(afterPlan.totals.totalLegacyBrandRules).toBe(0);
  });

  it('maintains automatic diff-gated dedupe and short-circuits with zero snapshots when rule digests are unchanged (PF-RULES-AUTO-01)', async () => {
    const snapshots = [];
    const snapshotFn = (reason, vDir) => {
      snapshots.push({ reason, vDir });
      return { success: true, snapshot_id: `auto-snap-${snapshots.length}`, path: `/tmp/auto-snap-${snapshots.length}.tar.gz` };
    };

    const digestBefore = computeRuleVaultDigest(globalBrainDir);
    const first = await maintainRuleDedupe({
      targetBrainDir: globalBrainDir,
      globalBrainDir,
      scope: 'fleet',
      snapshotFn,
    });
    expect(first.ok).toBe(true);
    expect(first.skipped).toBe(false);
    expect(first.applied).toBe(true);
    expect(first.retiredCount).toBe(2);
    expect(snapshots).toHaveLength(2);
    expect(computeRuleVaultDigest(globalBrainDir)).not.toBe(digestBefore);

    // Second run with unchanged rule files short-circuits immediately via rule-dedupe-fleet-state.json
    const second = await maintainRuleDedupe({
      targetBrainDir: globalBrainDir,
      globalBrainDir,
      scope: 'fleet',
      snapshotFn,
    });
    expect(second.ok).toBe(true);
    expect(second.skipped).toBe(true);
    expect(second.reason).toBe('rule-digest-unchanged');
    expect(second.applied).toBe(false);
    expect(snapshots).toHaveLength(2);

    // Introducing a new shadowing duplicate in repo-alpha wakes local maintenance only for repo-alpha
    writeRuleFile(
      projAlphaVault,
      'invariants',
      'invariants-deadbeef',
      [],
      'Keep VibeBrain Remote reserved strictly for alerts and requested artifacts via the total-recall CLI.',
    );

    const third = await maintainRuleDedupe({
      targetBrainDir: projAlphaBrain,
      globalBrainDir,
      scope: 'local',
      snapshotFn,
    });
    expect(third.ok).toBe(true);
    expect(third.skipped).toBe(false);
    expect(third.applied).toBe(true);
    expect(third.retiredCount).toBe(1);
    expect(snapshots).toHaveLength(3);
    expect(readStoredNode('invariants-deadbeef', projAlphaVault).status).toBe('archived');
    expect(readStoredNode('invariants-deadbeef', projAlphaVault).superseded_by).toBe('present-clean-home');

    // Immediate repeat on repo-alpha short-circuits again
    const fourth = await maintainRuleDedupe({
      targetBrainDir: projAlphaBrain,
      globalBrainDir,
      scope: 'local',
      snapshotFn,
    });
    expect(fourth.skipped).toBe(true);
    expect(fourth.reason).toBe('rule-digest-unchanged');
    expect(snapshots).toHaveLength(3);
  });
});
