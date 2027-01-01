/**
 * Cross-Brain Rule Fleet Audit & Deterministic Deduplication (PF-RULES-TOOLS-01)
 *
 * Scans the global brain and every enabled registered project brain for:
 *  - Capsule token load (against target budget, default 7,000 tokens)
 *  - Legacy brand-name debt (active rules still using pre-rebrand product/CLI identifiers)
 *  - Deterministic duplicates (exact normalized, legacy-brand alias rewrites,
 *    x_context_concise.directive equivalents, and project copies shadowing global rules)
 *  - Near-duplicate suspects exported as a `present rules sort` TSV plan for operator review
 *
 * Safety contract:
 *  - Preview-only by default (`apply: false`).
 *  - When `apply: true`, takes a point-in-time `createSnapshot('pre-rules-dedupe', vaultDir)`
 *    of every vault scheduled for mutation BEFORE writing any node, and aborts fail-closed if
 *    any snapshot fails.
 *  - Never deletes files: superseded duplicates transition to `status: 'archived'` with
 *    `superseded_by: <keeperSlug>` via validated SSSS writes (`writeNodeValidatedAsync`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { loadNodes } from './vault.mjs';
import { invalidate as invalidateVaultCache } from './vault-cache.mjs';
import * as brainRegistry from './brain-registry.mjs';
import {
  RULE_CATEGORIES,
  curatedRules,
  selectRules,
  renderRule,
  estimateTokens,
  ruleAppliesToRepo,
  ruleRoutes,
} from './context-policy.mjs';
import { mergeGlobalRuleNodes } from './surface.mjs';
import { effectiveGlobalNodes } from './scoped-rule-fleet.mjs';
import {
  conciseDirectiveOf,
  containment,
  isLiveActiveRule,
  jaccard,
  normalizeRuleText,
  tokenize,
} from './duplicate-guard.mjs';
import { createSnapshot } from './snapshot.mjs';
import { writeNodeValidatedAsync } from './validated-write.mjs';
import { mergedKeeper, readStoredNode } from './rule-sort.mjs';

const LEGACY_BRAND_RE = /\btotal[\s_-]*recall\b|\bvibebrain[\s_-]*remote\b|\btr-preflight\b/i;
const META_PROHIBITION_RE = /\bnever\s+use\s+the\s+legacy\s+names\b/i;
const GENERATED_SLUG_RE = /^(?:lesson-rule|invariants|anti-patterns|preferences|rules)-[0-9a-f]{6,}$/i;

export function hasLegacyBrandDebt(node) {
  const combined = `${node?.title || ''}\n${node?.body || ''}`;
  if (META_PROHIBITION_RE.test(combined)) return false;
  return LEGACY_BRAND_RE.test(combined);
}

function actionTagsOf(node) {
  return (Array.isArray(node?.tags) ? node.tags : [])
    .filter((t) => typeof t === 'string' && t.startsWith('context:'))
    .sort();
}

function sameScopeWithinBrain(a, b) {
  const projA = a.project || null;
  const projB = b.project || null;
  if (projA !== projB) return false;
  const routesA = JSON.stringify(ruleRoutes(a).sort());
  const routesB = JSON.stringify(ruleRoutes(b).sort());
  if (routesA !== routesB) return false;
  return JSON.stringify(actionTagsOf(a)) === JSON.stringify(actionTagsOf(b));
}

function globalCoversProjectRule(globalRule, projectRule, repoName) {
  if (!ruleAppliesToRepo(globalRule, repoName)) return false;
  const gRoutes = ruleRoutes(globalRule).sort();
  const pRoutes = ruleRoutes(projectRule).sort();
  if (gRoutes.length > 0 && JSON.stringify(gRoutes) !== JSON.stringify(pRoutes)) return false;
  const gActs = actionTagsOf(globalRule).filter((t) => t.startsWith('context:action:'));
  const pActs = actionTagsOf(projectRule).filter((t) => t.startsWith('context:action:'));
  if (gActs.length > 0 && pActs.some((act) => !gActs.includes(act))) return false;
  return true;
}

function ruleRankTuple(node) {
  const isProtected = node.immutable === true || node.priority === 'absolute' ? 1 : 0;
  const cleanBrand = hasLegacyBrandDebt(node) ? 0 : 1;
  const semanticSlug = GENERATED_SLUG_RE.test(node.slug || '') ? 0 : 1;
  const hasConcise = conciseDirectiveOf(node) ? 1 : 0;
  const createdMs = Number.isFinite(Date.parse(node.created || ''))
    ? Date.parse(node.created)
    : Number.MAX_SAFE_INTEGER;
  return [isProtected, cleanBrand, semanticSlug, hasConcise, -createdMs];
}

export function chooseKeeperRule(a, b) {
  const rankA = ruleRankTuple(a);
  const rankB = ruleRankTuple(b);
  for (let i = 0; i < rankA.length; i++) {
    if (rankA[i] > rankB[i]) return { keeper: a, retired: b };
    if (rankB[i] > rankA[i]) return { keeper: b, retired: a };
  }
  return String(a.slug).localeCompare(String(b.slug)) <= 0
    ? { keeper: a, retired: b }
    : { keeper: b, retired: a };
}

function normalizedVariants(node) {
  const body = normalizeRuleText(node?.body || '');
  const concise = normalizeRuleText(conciseDirectiveOf(node) || '');
  return [body, concise].filter((s) => s.length > 10);
}

function exactOrConciseMatch(a, b) {
  const varsA = normalizedVariants(a);
  const varsB = normalizedVariants(b);
  for (const va of varsA) {
    for (const vb of varsB) {
      if (va === vb) return true;
    }
  }
  return false;
}

function lexicalSimilarity(a, b) {
  const setsA = [
    tokenize(`${a.title || ''} ${a.body || ''}`),
    ...(conciseDirectiveOf(a) ? [tokenize(conciseDirectiveOf(a))] : []),
  ].filter((s) => s.size > 0);
  const setsB = [
    tokenize(`${b.title || ''} ${b.body || ''}`),
    ...(conciseDirectiveOf(b) ? [tokenize(conciseDirectiveOf(b))] : []),
  ].filter((s) => s.size > 0);

  let bestJaccard = 0;
  let bestContain = 0;
  for (const sa of setsA) {
    for (const sb of setsB) {
      bestJaccard = Math.max(bestJaccard, jaccard(sa, sb));
      if (sa.size >= 4 && sb.size >= 4) {
        bestContain = Math.max(bestContain, Math.min(containment(sa, sb), containment(sb, sa)));
      }
    }
  }
  return { jaccard: bestJaccard, containment: bestContain };
}

function measureBrainCapsuleTokens({ brain, ownNodes, effectiveGlobal, actions = ['read', 'edit', 'test'] }) {
  const globalScope = brain.kind === 'global';
  const projectRoot = brain.root || brain.brainDir;
  const repo = globalScope ? '' : path.basename(projectRoot).toLowerCase();
  const combined = globalScope
    ? effectiveGlobal.map((n) => ({ ...n, _layer: 'global' }))
    : mergeGlobalRuleNodes(ownNodes, effectiveGlobal).filter(
        (n) => !RULE_CATEGORIES.has(n.category) || ruleAppliesToRepo(n, repo),
      );
  const live = combined.filter(
    (n) => !RULE_CATEGORIES.has(n.category) || isLiveActiveRule(n),
  );
  const selected = selectRules(curatedRules(live), { actions, projectRoot, globalScope });
  const rendered = selected.map((n) => renderRule(n)).join('\n\n---\n\n');
  return {
    capsuleRules: selected.length,
    capsuleTokens: rendered ? estimateTokens(rendered) : 0,
  };
}

/**
 * Computes fleet-wide rule metrics, deterministic duplicate merges, and near-duplicate suspects.
 */
export function planRuleFleetDedupe({
  globalBrainDir,
  activeProject = null,
  brainFilter = null,
  allBrains = true,
  includeDisabled = false,
  includeImmutable = false,
  budget = 7000,
  now = new Date().toISOString(),
} = {}) {
  const resolvedGlobalBrainDir = globalBrainDir
    || (typeof brainRegistry.globalBrainDirFor === 'function' ? brainRegistry.globalBrainDirFor() : null);
  const nowMs = Date.parse(now) || Date.now();
  const allListed = typeof brainRegistry.listLocalBrains === 'function'
    ? brainRegistry.listLocalBrains({ globalBrainDir: resolvedGlobalBrainDir, activeProject })
    : [
        ...(resolvedGlobalBrainDir ? [{ name: 'global', kind: 'global', brainDir: resolvedGlobalBrainDir, root: null, enabled: true, active: !activeProject, exists: fs.existsSync(resolvedGlobalBrainDir) }] : []),
        ...(activeProject?.brainDir ? [{ name: path.basename(activeProject.projectRoot || activeProject.brainDir), kind: 'project', brainDir: activeProject.brainDir, root: activeProject.projectRoot || null, enabled: true, active: true, exists: fs.existsSync(activeProject.brainDir) }] : []),
      ];
  const globalEntry = allListed.find((b) => b.kind === 'global');
  const globalVaultDir = globalEntry ? path.join(globalEntry.brainDir, 'memory-vault') : null;
  const rawGlobalNodes = globalVaultDir && fs.existsSync(globalVaultDir) ? loadNodes(globalVaultDir) : [];
  const effectiveGlobal = globalEntry
    ? effectiveGlobalNodes(globalEntry.brainDir, rawGlobalNodes).nodes
    : rawGlobalNodes;
  const activeGlobalRules = effectiveGlobal.filter((n) => isLiveActiveRule(n, nowMs));
  const activeGlobalBySlug = new Map(activeGlobalRules.map((n) => [n.slug, n]));
  const inactiveGlobalBySlug = new Map(
    effectiveGlobal
      .filter((n) => RULE_CATEGORIES.has(n.category) && !isLiveActiveRule(n, nowMs))
      .map((n) => [n.slug, n]),
  );

  let targetBrains = allListed.filter((b) => b.exists && fs.existsSync(path.join(b.brainDir, 'memory-vault')));
  if (!includeDisabled) targetBrains = targetBrains.filter((b) => b.enabled);
  if (brainFilter) {
    const wanted = String(brainFilter).trim().toLowerCase();
    targetBrains = targetBrains.filter(
      (b) => b.name.toLowerCase() === wanted || path.resolve(b.brainDir) === path.resolve(brainFilter) || (b.root && path.resolve(b.root) === path.resolve(brainFilter)),
    );
  } else if (!allBrains) {
    targetBrains = targetBrains.filter((b) => b.active || b.kind === 'global');
  }

  const brainReports = [];
  const deterministicMerges = [];
  const protectedDuplicates = [];
  const nearDuplicateSuspects = [];

  for (const brain of targetBrains) {
    const vaultDir = path.join(brain.brainDir, 'memory-vault');
    const ownNodes = brain.kind === 'global' ? rawGlobalNodes : loadNodes(vaultDir);
    const activeRules = ownNodes.filter((n) => isLiveActiveRule(n, nowMs));
    const archivedRules = ownNodes.filter(
      (n) => RULE_CATEGORIES.has(n.category) && !isLiveActiveRule(n, nowMs),
    );
    const legacyBrandRules = activeRules.filter(hasLegacyBrandDebt);
    const conciseRules = activeRules.filter((n) => Boolean(conciseDirectiveOf(n)));
    const { capsuleRules, capsuleTokens } = measureBrainCapsuleTokens({
      brain,
      ownNodes,
      effectiveGlobal,
    });

    const retiredSlugs = new Set();
    const brainMerges = [];
    const brainProtected = [];
    const brainSuspects = [];
    const repoName = brain.kind === 'project'
      ? path.basename(brain.root || brain.name).toLowerCase()
      : '';

    // Pass 1 (project brains only): retire project copies that duplicate, shadow, or outlive global policy
    if (brain.kind === 'project') {
      for (const pRule of activeRules) {
        const sameSlugGlobal = activeGlobalBySlug.get(pRule.slug);
        const archivedSameSlugGlobal = !sameSlugGlobal ? inactiveGlobalBySlug.get(pRule.slug) : null;
        let matchedGlobal = null;
        let reason = null;

        if (sameSlugGlobal && globalCoversProjectRule(sameSlugGlobal, pRule, repoName) && (exactOrConciseMatch(pRule, sameSlugGlobal) || pRule.source?.type === 'scaffold')) {
          matchedGlobal = sameSlugGlobal;
          reason = exactOrConciseMatch(pRule, sameSlugGlobal) ? 'same-slug-global-twin' : 'scaffold-shadowed-by-global';
        } else if (
          pRule.slug === 'always-websearch-gap' &&
          activeGlobalBySlug.has('verify-external-behavior-against-official-docs') &&
          globalCoversProjectRule(activeGlobalBySlug.get('verify-external-behavior-against-official-docs'), pRule, repoName)
        ) {
          matchedGlobal = activeGlobalBySlug.get('verify-external-behavior-against-official-docs');
          reason = 'retired-scaffold-seed-superseded-by-global';
        } else if (archivedSameSlugGlobal && exactOrConciseMatch(pRule, archivedSameSlugGlobal)) {
          const isProtected = pRule.immutable === true || pRule.priority === 'absolute';
          if (isProtected && !includeImmutable && pRule.source?.type !== 'scaffold') {
            const item = {
              brain: brain.name,
              vaultDir,
              retiredSlug: pRule.slug,
              keeperSlug: archivedSameSlugGlobal.superseded_by || null,
              keeperLayer: archivedSameSlugGlobal.superseded_by ? 'global' : 'archive',
              reason: 'archived-in-global',
            };
            brainProtected.push(item);
            protectedDuplicates.push(item);
            continue;
          }
          retiredSlugs.add(pRule.slug);
          const mergeItem = {
            brain: brain.name,
            brainKind: brain.kind,
            vaultDir,
            retiredSlug: pRule.slug,
            keeperSlug: archivedSameSlugGlobal.superseded_by || null,
            keeperLayer: archivedSameSlugGlobal.superseded_by ? 'global' : 'archive',
            reason: 'archived-in-global',
            estimatedSavedTokens: estimateTokens(renderRule(pRule)),
          };
          brainMerges.push(mergeItem);
          deterministicMerges.push(mergeItem);
          continue;
        } else {
          for (const gRule of activeGlobalRules) {
            if (!globalCoversProjectRule(gRule, pRule, repoName)) continue;
            if (exactOrConciseMatch(pRule, gRule)) {
              matchedGlobal = gRule;
              reason = 'exact-or-concise-global-duplicate';
              break;
            }
          }
        }

        if (matchedGlobal) {
          const isProtected = pRule.immutable === true || pRule.priority === 'absolute';
          const globalAlsoProtected = matchedGlobal.immutable === true || matchedGlobal.priority === 'absolute';
          if (isProtected && !includeImmutable && pRule.source?.type !== 'scaffold' && !(globalAlsoProtected && pRule.slug === matchedGlobal.slug)) {
            const item = {
              brain: brain.name,
              vaultDir,
              retiredSlug: pRule.slug,
              keeperSlug: matchedGlobal.slug,
              keeperLayer: 'global',
              reason,
            };
            brainProtected.push(item);
            protectedDuplicates.push(item);
            continue;
          }
          retiredSlugs.add(pRule.slug);
          const mergeItem = {
            brain: brain.name,
            brainKind: brain.kind,
            vaultDir,
            retiredSlug: pRule.slug,
            keeperSlug: matchedGlobal.slug,
            keeperLayer: 'global',
            reason,
            estimatedSavedTokens: estimateTokens(renderRule(pRule)),
          };
          brainMerges.push(mergeItem);
          deterministicMerges.push(mergeItem);
        }
      }
    }

    // Pass 2: intra-brain exact, brand-normalized, and concise-directive duplicates
    const remaining = activeRules.filter((r) => !retiredSlugs.has(r.slug));
    for (let i = 0; i < remaining.length; i++) {
      const ruleA = remaining[i];
      if (retiredSlugs.has(ruleA.slug)) continue;
      for (let j = i + 1; j < remaining.length; j++) {
        const ruleB = remaining[j];
        if (retiredSlugs.has(ruleB.slug)) continue;

        const isExact = exactOrConciseMatch(ruleA, ruleB);
        const sameScope = sameScopeWithinBrain(ruleA, ruleB);

        if (isExact && sameScope) {
          const { keeper, retired } = chooseKeeperRule(ruleA, ruleB);
          const isRetiredProtected = retired.immutable === true || retired.priority === 'absolute';
          if (isRetiredProtected && !includeImmutable) {
            const item = {
              brain: brain.name,
              vaultDir,
              retiredSlug: retired.slug,
              keeperSlug: keeper.slug,
              keeperLayer: brain.kind,
              reason: 'protected-exact-duplicate',
            };
            brainProtected.push(item);
            protectedDuplicates.push(item);
            continue;
          }
          retiredSlugs.add(retired.slug);
          const mergeItem = {
            brain: brain.name,
            brainKind: brain.kind,
            vaultDir,
            retiredSlug: retired.slug,
            keeperSlug: keeper.slug,
            keeperLayer: 'here',
            reason: hasLegacyBrandDebt(retired) && !hasLegacyBrandDebt(keeper)
              ? 'legacy-brand-duplicate'
              : 'normalized-or-concise-duplicate',
            estimatedSavedTokens: estimateTokens(renderRule(retired)),
          };
          brainMerges.push(mergeItem);
          deterministicMerges.push(mergeItem);
          if (retired.slug === ruleA.slug) break;
          continue;
        }

        // Near-duplicate suspect detection for operator TSV plan
        const sim = lexicalSimilarity(ruleA, ruleB);
        if (isExact || sim.jaccard >= 0.58 || sim.containment >= 0.78) {
          const { keeper, retired } = chooseKeeperRule(ruleA, ruleB);
          const suspect = {
            brain: brain.name,
            retiredSlug: retired.slug,
            keeperSlug: keeper.slug,
            jaccard: Math.round(sim.jaccard * 1000) / 1000,
            containment: Math.round(sim.containment * 1000) / 1000,
            sameScope,
            retiredExcerpt: String(retired.body || '').replace(/\s+/g, ' ').slice(0, 120),
            keeperExcerpt: String(keeper.body || '').replace(/\s+/g, ' ').slice(0, 120),
          };
          brainSuspects.push(suspect);
          nearDuplicateSuspects.push(suspect);
        }
      }
    }

    brainReports.push({
      name: brain.name,
      kind: brain.kind,
      brainDir: brain.brainDir,
      root: brain.root,
      enabled: brain.enabled,
      activeRules: activeRules.length,
      archivedRules: archivedRules.length,
      conciseVerifiedRules: conciseRules.length,
      legacyBrandRules: legacyBrandRules.length,
      legacyBrandSlugs: legacyBrandRules.map((n) => n.slug),
      capsuleRules,
      capsuleTokens,
      overBudget: capsuleTokens > budget,
      deterministicDuplicates: brainMerges.length,
      protectedDuplicates: brainProtected.length,
      nearDuplicateSuspects: brainSuspects.length,
    });
  }

  const overBudgetBrains = brainReports.filter((b) => b.overBudget);
  return {
    ok: true,
    generatedAt: now,
    budget,
    totals: {
      brainsScanned: brainReports.length,
      overBudgetBrains: overBudgetBrains.length,
      totalActiveRules: brainReports.reduce((s, b) => s + b.activeRules, 0),
      totalArchivedRules: brainReports.reduce((s, b) => s + b.archivedRules, 0),
      totalLegacyBrandRules: brainReports.reduce((s, b) => s + b.legacyBrandRules, 0),
      deterministicDuplicates: deterministicMerges.length,
      protectedDuplicates: protectedDuplicates.length,
      nearDuplicateSuspects: nearDuplicateSuspects.length,
      estimatedSavedTokens: deterministicMerges.reduce((s, m) => s + m.estimatedSavedTokens, 0),
    },
    brains: brainReports,
    deterministicMerges,
    protectedDuplicates,
    nearDuplicateSuspects,
  };
}

/**
 * Formats deterministic merges and near-duplicate suspects into a `present rules sort` TSV plan.
 */
export function formatFleetSortPlanTsv(plan, { targetBrain = null } = {}) {
  const lines = [
    `# Present Rule Dedupe & Sort Plan — generated ${plan.generatedAt}`,
    `# Apply per brain with: present rules sort <plan.tsv> --brain <name> --apply`,
    '# Deterministic duplicates are active lines; near-duplicate suspects are commented for human review.',
    '',
  ];
  const merges = targetBrain
    ? plan.deterministicMerges.filter((m) => m.brain.toLowerCase() === targetBrain.toLowerCase())
    : plan.deterministicMerges;
  const suspects = targetBrain
    ? plan.nearDuplicateSuspects.filter((s) => s.brain.toLowerCase() === targetBrain.toLowerCase())
    : plan.nearDuplicateSuspects;

  const byBrain = new Map();
  for (const m of merges) {
    if (!byBrain.has(m.brain)) byBrain.set(m.brain, { merges: [], suspects: [] });
    byBrain.get(m.brain).merges.push(m);
  }
  for (const s of suspects) {
    if (!byBrain.has(s.brain)) byBrain.set(s.brain, { merges: [], suspects: [] });
    byBrain.get(s.brain).suspects.push(s);
  }

  for (const [brainName, group] of byBrain.entries()) {
    lines.push(`# === Brain: ${brainName} ===`);
    for (const m of group.merges) {
      const dest = m.keeperLayer === 'global' ? `merge:global:${m.keeperSlug}` : `merge:${m.keeperSlug}`;
      lines.push(`${m.retiredSlug}\t${dest}\t[${brainName}] ${m.reason}`);
    }
    for (const s of group.suspects) {
      lines.push(
        `# SUSPECT (${brainName} · jaccard=${s.jaccard} contain=${s.containment}${s.sameScope ? '' : ' · scope-differs'}):\t${s.retiredSlug}\tmerge:${s.keeperSlug}\t"${s.retiredExcerpt}" -> "${s.keeperExcerpt}"`,
      );
    }
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/**
 * Executes deterministic deduplication across planned vaults after taking mandatory pre-apply snapshots.
 */
export async function applyRuleFleetDedupe(plan, {
  now = new Date().toISOString(),
  snapshotFn = createSnapshot,
} = {}) {
  if (!plan?.deterministicMerges?.length) {
    return { ok: true, applied: false, snapshots: [], retiredCount: 0, updatedKeepers: 0, errors: [] };
  }

  const byVault = new Map();
  for (const m of plan.deterministicMerges) {
    if (!byVault.has(m.vaultDir)) byVault.set(m.vaultDir, []);
    byVault.get(m.vaultDir).push(m);
  }

  // 1. Mandatory fail-closed point-in-time snapshot of every vault before any write
  const snapshots = [];
  for (const [vaultDir, merges] of byVault.entries()) {
    const snap = snapshotFn(`pre-rules-dedupe-${merges[0].brain}`, vaultDir);
    if (!snap.success) {
      return {
        ok: false,
        applied: false,
        snapshots,
        retiredCount: 0,
        updatedKeepers: 0,
        errors: [`Snapshot failed for ${vaultDir}: ${snap.error || 'unknown snapshot error'}`],
      };
    }
    snapshots.push({ brain: merges[0].brain, vaultDir, snapshotId: snap.snapshot_id, path: snap.path });
  }

  // 2. Apply validated SSSS writes (update same-vault keepers first, then archive retired rules)
  const errors = [];
  let retiredCount = 0;
  let updatedKeepers = 0;

  for (const [vaultDir, merges] of byVault.entries()) {
    const keeperAbsorptions = new Map();
    for (const m of merges) {
      if (m.keeperLayer === 'here') {
        keeperAbsorptions.set(m.keeperSlug, [...(keeperAbsorptions.get(m.keeperSlug) || []), m.retiredSlug]);
      }
    }

    for (const [keeperSlug, absorbedSlugs] of keeperAbsorptions.entries()) {
      const storedKeeper = readStoredNode(keeperSlug, vaultDir);
      if (!storedKeeper || storedKeeper.status !== 'active') continue;
      if (storedKeeper.immutable === true || storedKeeper.priority === 'absolute') continue;
      const updated = mergedKeeper(storedKeeper, absorbedSlugs, null, now);
      if (!updated) continue;
      const res = await writeNodeValidatedAsync(updated, vaultDir, { allowLong: true });
      if (!res.success) {
        errors.push(`${merges[0].brain}/${keeperSlug}: ${(res.validation?.errors || ['keeper write failed']).join('; ')}`);
      } else {
        updatedKeepers++;
      }
    }

    for (const m of merges) {
      const stored = readStoredNode(m.retiredSlug, vaultDir);
      if (!stored || stored.status !== 'active' || stored.superseded_by) continue;
      const retiredNode = {
        ...stored,
        status: 'archived',
        superseded_by: m.keeperSlug,
        updated: now,
        x_sorted_at: now,
        x_deduped_reason: m.reason,
        ...(m.keeperLayer === 'global' ? { x_superseded_layer: 'global' } : {}),
      };
      const res = await writeNodeValidatedAsync(retiredNode, vaultDir, { allowLong: true });
      if (!res.success) {
        errors.push(`${m.brain}/${m.retiredSlug}: ${(res.validation?.errors || ['retire write failed']).join('; ')}`);
      } else {
        retiredCount++;
      }
    }

    invalidateVaultCache(vaultDir);
  }

  return {
    ok: errors.length === 0,
    applied: retiredCount > 0,
    snapshots,
    retiredCount,
    updatedKeepers,
    errors,
  };
}
