import { renderGuidance } from '../core/brand-identity.mjs';
import fs, { existsSync } from 'node:fs';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { getBothBrains, parseLayerFlag } from './agent-dir.mjs';
import { getNodes } from '../core/vault-cache.mjs';
import { effectiveGlobalNodes, refreshFleetRules, fleetStatus } from '../core/scoped-rule-fleet.mjs';
import { mergeGlobalRuleNodes, legacyRuleContributions, ruleSourceRevision } from '../core/rule-source.mjs';
import { compileContext, capsuleResponse, renderCapsule, CONTEXT_PROFILES, PROGRESSIVE_STAGES } from '../core/context-compiler.mjs';
import { isBrainEnabled, resolveRegisteredRepoRoot, globalBrainDirFor } from '../core/brain-registry.mjs';
import { preloadRepositoryContext, projectDocsSignature, readContextPreload, readPreloadedProjectSummary, writeContextPreload } from '../core/context-preload.mjs';
import { surfaceInputsHash } from '../core/command-surface.mjs';
import { readConfigValue } from './config.mjs';
import { recordCapsule } from '../core/context-telemetry.mjs';
import { curatedRules, estimateTokens, renderRule, routedRuleIndex, selectSkillRules } from '../core/context-policy.mjs';
import { CAPSULE_REFRESH_MS, findRoot, lastCapsuleDelivery, recordCapsuleDelivery, recordSkillRuleDelivery, skillHashes, takeCaller, writeSkillRuleIndex } from '../core/preflight-receipt.mjs';
import { changedTaskSkills, resolveTaskSkills, taskSkillBindings, withStartupSkill } from '../core/task-skills.mjs';
import { isLessonsPaused, lessonsHeldUntil } from '../core/internal-sessions.mjs';
import { readActivationRecord, projectActivationOverride } from '../core/plugin-state.mjs';

/** The merged rule nodes a capsule draws from, for the selected layer. */
export function promptBrainScope(brains, repositoryRoot) {
  return { ...brains, project: brains.project?.projectRoot === repositoryRoot ? brains.project : null };
}

export function loadContextNodes(layer, targetPath = process.cwd(), { strictRepoScope = false } = {}) {
  const detectedBrains = getBothBrains(targetPath);
  const brains = strictRepoScope ? promptBrainScope(detectedBrains, findRoot(targetPath)) : detectedBrains;
  const own = layer !== 'global' && brains.project && isBrainEnabled(brains.project.brainDir) ? brains.project.brainDir : null;
  const global = layer !== 'project' && brains.global && isBrainEnabled(brains.global.brainDir) ? brains.global.brainDir : null;
  if (!own && !global) throw new Error('No enabled brain in selected scope');
  const fleet = effectiveGlobalNodes(global, global ? getNodes(path.join(global,'memory-vault')) : []);
  const nodes = own ? mergeGlobalRuleNodes(getNodes(path.join(own, 'memory-vault')), fleet.nodes) :
    fleet.nodes.map(n => ({ ...n, _layer: 'global' }));
  // The repository is the brain's root, not this folder: a subfolder or a nested checkout has the same rules.
  const root = brains.project?.projectRoot || findRoot(targetPath);
  const checkout = existsSync(path.join(root, '.git'));
  const projectRoot = brains.project?.projectRoot || (checkout ? root : targetPath);
  const globalScope = layer === 'global' || (!brains.project && !checkout);
  const skillsDir = path.dirname(own || global);
  return { own, global, nodes, fleet: fleetStatus(fleet), projectRoot, globalScope, skillsDir, legacySkillsDir: own || globalScope ? skillsDir : null,
    derivedDirs: [own, global].filter(Boolean).map(dir => path.join(dir, 'memory-derived')),
    indexScopes: [own && { layer: 'project', derivedDir: path.join(own, 'memory-derived') },
      global && { layer: 'global', derivedDir: path.join(global, 'memory-derived') }].filter(Boolean) };
}

/**
 * One-line project brief for the repository the capsule is for, from the Project Manager owner
 * (`project-manager summary --json`). Best-effort: a missing or failing Project Manager must not
 * fail the capsule; the section is a pointer, not an authority.
 */
/**
 * The Metaharness on/off state for this repository, read exactly as the gate reads it (shared
 * activation record + repository override). Shown in the capsule so the agent knows whether
 * dispatch is possible without being denied first.
 */
function metaharnessState(projectRoot) {
  try {
    let enabled = true;
    try {
      const record = readActivationRecord(path.join(globalBrainDirFor(), 'memory-vault', 'system', 'plugins', 'meta-harness.md'), 'meta-harness');
      enabled = record?.runtime_enabled !== false;
    } catch { return { state: 'unknown' }; }
    try {
      const override = projectActivationOverride('meta-harness', projectRoot).record;
      if (typeof override?.runtime_enabled === 'boolean') enabled = override.runtime_enabled;
    } catch { return { state: 'unknown' }; }
    return enabled ? { state: 'enabled' } : { state: 'paused' };
  } catch { return null; }
}

function fetchProjectSummaryLive(projectRoot) {
  try {
    const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'total-recall.mjs');
    const out = spawnSync(process.execPath, [bin, 'project-manager', 'summary', '--checkout', projectRoot, '--json'],
      { encoding: 'utf8', timeout: 8000, cwd: projectRoot, env: process.env });
    if (out.status !== 0) return null;
    const parsed = JSON.parse(String(out.stdout || '').trim().split('\n').pop());
    return parsed?.ok ? parsed : null;
  } catch { return null; }
}

function projectSummary(projectRoot, derivedDir = null) {
  if (derivedDir && projectRoot) {
    const preloaded = readPreloadedProjectSummary(derivedDir, projectRoot);
    if (preloaded.hit) return preloaded.summary;
  }
  const live = fetchProjectSummaryLive(projectRoot);
  if (live && derivedDir && projectRoot) {
    try {
      const existing = readContextPreload(derivedDir) || {};
      const nowIso = new Date().toISOString();
      writeContextPreload(derivedDir, {
        ...existing,
        generatedAt: existing.generatedAt || nowIso,
        root: existing.root || path.resolve(projectRoot),
        projectRoot: path.resolve(projectRoot),
        projectBrief: {
          docsSignature: projectDocsSignature(projectRoot),
          summary: live,
          at: nowIso,
        },
      });
    } catch { /* advisory cache write never blocks context */ }
  }
  return live;
}

function runRulesVerifyLive(root) {
  try {
    const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'total-recall.mjs');
    const out = spawnSync(process.execPath, [bin, 'rules', 'verify'],
      { encoding: 'utf8', timeout: 60000, cwd: root, env: process.env });
    return { ok: out.status === 0, out: out.stdout || '', err: out.stderr || '', code: out.status, timedOut: out.error?.code === 'ETIMEDOUT' };
  } catch (err) {
    return { ok: false, out: '', err: String(err?.message || err), code: 1, timedOut: false };
  }
}

const CURSOR_ID_RE = /^[a-zA-Z0-9_-]{6,64}$/;
function progressiveCursorFile(derivedDir, cursorId) {
  if (!derivedDir || !CURSOR_ID_RE.test(String(cursorId || ''))) return null;
  return path.join(derivedDir, 'progressive-capsules', `${cursorId}.json`);
}

function readProgressiveCursor(derivedDir, cursorId) {
  const file = progressiveCursorFile(derivedDir, cursorId);
  if (!file || !existsSync(file)) return null;
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || (typeof process.getuid === 'function' && st.uid !== process.getuid()) || (st.mode & 0o077) !== 0) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeProgressiveCursor(derivedDir, cursorId, data) {
  const file = progressiveCursorFile(derivedDir, cursorId);
  if (!file) return null;
  try {
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
    return file;
  } catch {
    return null;
  }
}

async function runContextPreloadCli(args = []) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`Usage: present context preload [--repo <name>|--all-active] [--action read,edit,test] [--json]
Pre-warms binary Float64Array vector sidecars (embeddings-f64-v1.bin), 5-doc Project Manager brief signatures, sourceRevision-bound rules verify receipts, and action rule sets for fast Time-to-Present capsules.`);
    return;
  }
  const { repo, rest } = takeRepoFlag(args);
  let allActive = false;
  let actionsList = [['read'], ['read', 'edit', 'test']];
  let asJson = false;
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === '--all-active') { allActive = true; continue; }
    if (flag === '--json') { asJson = true; continue; }
    if (flag === '--format') {
      const val = rest[++i];
      if (val === 'json') asJson = true;
      else if (val !== 'text') throw new Error(`Unknown --format "${val}". Expected text or json.`);
      continue;
    }
    if (flag === '--action') {
      const val = rest[++i];
      const parsed = String(val || '').split(',').map(s => s.trim()).filter(Boolean);
      if (!parsed.length) throw new Error('--action requires at least one action');
      actionsList = [parsed];
      continue;
    }
    throw new Error(`Unknown context preload option: ${flag}`);
  }

  const targets = [];
  if (allActive) {
    const registryMod = await import('../core/brain-registry.mjs');
    const brains = typeof registryMod.listLocalBrains === 'function' ? registryMod.listLocalBrains() : [];
    for (const b of brains) {
      if (!b.enabled || !b.exists) continue;
      if (b.kind === 'project' && b.root && existsSync(b.root)) targets.push(b.root);
    }
    if (!targets.length) targets.push(process.cwd());
  } else if (repo) {
    const resolved = resolveRegisteredRepoRoot(repo);
    if (!resolved) throw new Error(`Registered repository "${repo}" not found. Run \`present brain list\` to see registered repositories.`);
    targets.push(resolved);
  } else {
    targets.push(process.cwd());
  }

  const results = [];
  for (const targetPath of targets) {
    const root = findRoot(targetPath);
    const scope = loadContextNodes('auto', targetPath);
    const contributions = legacyRuleContributions(scope.legacySkillsDir);
    const sourceRevision = ruleSourceRevision(scope, scope.nodes, contributions);
    const skills = skillHashes(root).hashes;
    const item = await preloadRepositoryContext({
      root,
      projectRoot: scope.projectRoot,
      derivedDir: scope.derivedDirs[0],
      indexScopes: scope.indexScopes,
      nodes: scope.nodes,
      globalScope: scope.globalScope,
      sourceRevision,
      skills,
      actionsList,
      computeProjectSummary: fetchProjectSummaryLive,
      runRulesVerify: runRulesVerifyLive,
    });
    results.push(item);
  }

  const payload = allActive
    ? { ok: true, count: results.length, preloaded: results }
    : results[0];

  if (asJson) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  for (const item of results) {
    const vecTotal = item.vectorScopes.reduce((sum, s) => sum + (s.vectors || 0), 0);
    console.log(`✔ context preload ${item.repo} (${item.elapsedMs}ms) — vectors:${vecTotal} projectBrief:${item.projectSummaryCached ? 'cached' : 'none'} rulesVerify:${item.rulesVerifyOk ? 'ok' : (item.rulesVerifyCached ? 'warn' : 'skipped')} rev:${String(item.sourceRevision || '').slice(0, 12)}`);
  }
}

/**
 * Records that this session received the capsule. Only the gate knows the session, and it leaves that
 * knowledge in a note that lives for seconds: the caller claims that note when the command starts,
 * because building a capsule can outlive it.
 */
function noteDelivery(session, query, rulesHash, taskSkills, heldSkills, sourceRevision, fullScope, targetRoot = findRoot(), attentionHash, instructionDelivery = null) {
  try {
    if (!session) return;
    const root = targetRoot;
    recordCapsuleDelivery(root, session, { rulesHash, skills: skillHashes(root).hashes, task: query, taskSkills, sourceRevision, fullScope, attentionHash, instructionDelivery });
    if (Object.keys(heldSkills).length) recordSkillRuleDelivery(root, session, heldSkills);
  } catch { /* the only cost is one more printed capsule */ }
}

const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Find routed skill ids in `skillIndex` that are clearly referenced by the task query,
 * repository basename (for example `tr-plugin-*` -> `plugin`, `"project management"` -> `project-management`),
 * or core workflow actions (`edit`/`test`/`publish` -> `git`; `test`/`build`/`publish` -> `code-quality`).
 */
export function matchRoutedSkills(query, projectRoot, skillIndex = {}, actions = []) {
  const ids = Object.keys(skillIndex || {});
  if (!ids.length) return [];
  const haystacks = [
    String(query || '').toLowerCase(),
    projectRoot ? path.basename(String(projectRoot)).toLowerCase() : '',
  ].filter(Boolean);
  const actionSet = new Set((Array.isArray(actions) ? actions : []).map(a => String(a || '').trim().toLowerCase()));
  const actionAutoSkills = new Set();
  if (actionSet.has('read') || actionSet.has('edit') || actionSet.has('test') || actionSet.has('publish')) {
    actionAutoSkills.add('git');
    actionAutoSkills.add('openwiki');
  }
  if (actionSet.has('test') || actionSet.has('build') || actionSet.has('publish')) actionAutoSkills.add('code-quality');
  return ids.filter(id => {
    const normalized = String(id).trim().toLowerCase();
    if (!normalized) return false;
    if (actionAutoSkills.has(normalized)) return true;
    if (!haystacks.length) return false;
    const segments = normalized.split(/[-_]+/).filter(Boolean);
    if (!segments.length) return false;
    const last = segments[segments.length - 1];
    const plural = last.length >= 4 && !last.endsWith('s') ? 's?' : '';
    const pattern = new RegExp(`(?<![a-z0-9])${segments.map(escapeRegex).join('[\\s_-]+')}${plural}(?![a-z0-9])`);
    return haystacks.some(text => pattern.test(text));
  }).sort();
}

/** One line naming the skills that hold rules, so an agent knows they exist before the gate asks for them. */
export function skillRulesLine(index) {
  const ids = Object.keys(index).sort();
  if (!ids.length) return '';
  return `Skill rules, not in this capsule: ${ids.map(id => `${id} ${index[id].count}`).join(', ')}. The gate requires a skill's rules before its commands run: present context --skill <id>`;
}

/**
 * Deliver the rules held for skills (R-RB10). They are read from the vault now, never copied into
 * a skill package, so they cannot go stale there. The session is recorded as having received them.
 */
function deliverSkillRules(skills, layer, args, targetPath = process.cwd()) {
  const { nodes, projectRoot } = loadContextNodes(layer, targetPath);
  const curated = curatedRules(nodes);
  const index = routedRuleIndex(curated, { projectRoot });
  const root = findRoot(targetPath);
  try { writeSkillRuleIndex(root, Object.fromEntries(Object.entries(index).map(([id, entry]) => [id, { hash: entry.hash, count: entry.count }]))); } catch { /* the gate then asks for nothing */ }
  const delivered = {};
  for (const skill of skills) {
    const rules = selectSkillRules(curated, [skill], { projectRoot });
    const entry = index[skill];
    console.log(`skill-rules:${skill} rules:${rules.length} tokens:${entry?.tokens || 0}${entry ? ` rules_hash:${entry.hash}` : ''}`);
    if (rules.length) console.log(`${rules.map(node => renderGuidance(renderRule(node))).join('\n\n---\n\n')}\n`);
    if (entry) delivered[skill] = entry.hash;
  }
  try {
    const session = takeCaller(root, 'context', { args });
    if (session && Object.keys(delivered).length) recordSkillRuleDelivery(root, session, delivered);
  } catch { /* the only cost is being asked again */ }
}

function takeRepoFlag(args) {
  let repo = null;
  const rest = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--repo') {
      const val = args[++i];
      if (!val || val.startsWith('--')) throw new Error('--repo requires a registered repository name. Run `present brain list` to see them.');
      repo = val;
    } else if (args[i].startsWith('--repo=')) {
      const val = args[i].slice('--repo='.length);
      if (!val) throw new Error('--repo requires a registered repository name. Run `present brain list` to see them.');
      repo = val;
    } else {
      rest.push(args[i]);
    }
  }
  return { repo, rest };
}

export default async function context(args = []) {
  if (args[0] === 'preload') {
    return runContextPreloadCli(args.slice(1));
  }
  if (!args.length || args.includes('--help')) {
    console.log(`Usage: present context "task" [--action edit,test,publish] [--profile full|delta|focused|mesh-worker|audit] [--progressive [--stage 0|1|2] [--cursor <id>]] [--harness ID] [--node ID] [--env KIND] [--budget N] [--format text|json] [--rules-only] [--debug] [--repo <name>] [--project|--global]
       present context preload [--repo <name>|--all-active] [--action read,edit,test] [--json]   Pre-warm binary vector sidecars, 5-doc project briefs, and rules verify receipts.
       present context --skill <id>[,<id>] [--repo <name>]   Deliver the rules held for those skills. The gate requires this before a skill's commands run.
Delivers each applicable rule as verified concise wording or its full original, with task evidence. Repository context includes explicitly shared global rules. Use --progressive for 3-stage capsules (Stage 0 delivers 100% of applicable required rules + salient Present state; Stage 1 delivers hybrid vault/specialist/CLI deltas; Stage 2 delivers plugin/OpenWiki deltas). Use --global to inspect the global brain. Use --repo <name> to target a registered repository without changing directory. --budget and context_budget are size targets for reporting. Capsules stay ready when they grow past the target. Use compact --expand <slug> to see an original. --debug requires JSON format. Refresh on task, action, project or policy changes.`);
    return;
  }
  const { repo, rest: argsWithoutRepo } = takeRepoFlag(args);
  let targetPath = process.cwd();
  if (repo) {
    const resolved = resolveRegisteredRepoRoot(repo);
    if (!resolved) {
      throw new Error(`Registered repository "${repo}" not found. Run \`present brain list\` to see registered repositories.`);
    }
    targetPath = resolved;
  }
  const targetRoot = findRoot(targetPath);
  const { layer, remainingArgs } = parseLayerFlag(argsWithoutRepo);
  const skillFlag = remainingArgs.indexOf('--skill');
  if (skillFlag !== -1) {
    const skills = String(remainingArgs[skillFlag + 1] || '').split(',').map(id => id.trim().toLowerCase()).filter(Boolean);
    if (!skills.length) throw new Error('context --skill needs a skill id');
    return deliverSkillRules(skills, layer, args, targetPath);
  }
  const query = remainingArgs[0];
  // The gate names the session that is about to run this command in a note that lives for seconds,
  // and a capsule build can outlive it. Claim the note now, and record the delivery with it below.
  const receiptMetadata = process.env.TR_CONTEXT_RECEIPT === '1';
  const caller = takeCaller(targetRoot, 'context', { args }) || (receiptMetadata && process.env.TR_CONTEXT_SESSION ? process.env.TR_CONTEXT_SESSION : null);
  const configuredBudget = (() => {
    for (const candidate of [layer === 'global' ? 'global' : 'project', 'global']) {
      try {
        const value = readConfigValue('context_budget', candidate);
        if (Number.isFinite(value) && value > 0) return value;
      } catch { /* fall through to the next layer */ }
    }
    return undefined;
  })();
  let actions = [], budget = configuredBudget ?? 4000, format = 'text', includeKnowledge = true, debug = false, profile = 'full';
  let explicitProfile = false, explicitFullCapsule = false, explicitKnowledge = false, explicitRulesOnly = false;
  let runtimeHarness = null, runtimeNode = null, runtimeEnv = null;
  let progressive = false, progressiveStage = null, cursorId = null;
  const includeInstructionDelivery = receiptMetadata ? process.env.TR_CONTEXT_INSTRUCTION_DELIVERY === '1' : Boolean(caller);
  for (let i = 1; i < remainingArgs.length; i++) {
    const flag = remainingArgs[i];
    if (flag === '--rules-only') { includeKnowledge = false; explicitRulesOnly = true; continue; }
    if (flag === '--knowledge') { includeKnowledge = true; explicitKnowledge = true; continue; }
    if (flag === '--full-capsule') { includeKnowledge = true; explicitFullCapsule = true; continue; }
    if (flag === '--debug') { debug = true; continue; }
    if (flag === '--progressive') { progressive = true; continue; }
    if (flag === '--json') { format = 'json'; continue; }
    const value = remainingArgs[++i];
    if (flag === '--action') actions = value?.split(',').filter(Boolean) || [];
    else if (flag === '--budget') budget = Number(value);
    else if (flag === '--format' && ['json', 'text'].includes(value)) format = value;
    else if (flag === '--profile') {
      const normalized = String(value || '').trim().toLowerCase();
      if (!CONTEXT_PROFILES.includes(normalized)) throw new Error(`Unknown --profile "${value}". Expected one of: ${CONTEXT_PROFILES.join(', ')}`);
      profile = normalized;
      explicitProfile = true;
    } else if (flag === '--stage') {
      const parsedStage = Number(value);
      if (!Number.isInteger(parsedStage) || !PROGRESSIVE_STAGES.includes(parsedStage)) {
        throw new Error(`Unknown --stage "${value}". Expected 0, 1, or 2.`);
      }
      progressive = true;
      progressiveStage = parsedStage;
    } else if (flag === '--cursor') {
      if (!CURSOR_ID_RE.test(String(value || ''))) throw new Error('--cursor requires 6-64 alphanumeric, dash, or underscore characters');
      cursorId = String(value);
    } else if (flag === '--harness') runtimeHarness = value || null;
    else if (flag === '--node') runtimeNode = value || null;
    else if (flag === '--env') runtimeEnv = value || null;
    else throw new Error(`Unknown context option: ${flag}`);
  }
  const directAgyShell = !receiptMetadata && !process.env.VITEST && !process.env.VITEST_WORKER_ID
    && Boolean(process.env.ANTIGRAVITY_AGENT || runtimeHarness === 'agy');
  if (directAgyShell && format === 'text' && !progressive && !explicitFullCapsule && !explicitKnowledge && !explicitRulesOnly) {
    progressive = true;
    progressiveStage = 0;
  }
  if (progressive && progressiveStage === null) progressiveStage = 0;
  if (!receiptMetadata && !explicitProfile && caller) {
    const priorForCaller = lastCapsuleDelivery(targetRoot, caller);
    if (priorForCaller?.instruction_delivery && (Date.now() - Number(priorForCaller.at || 0)) < CAPSULE_REFRESH_MS) {
      profile = 'delta';
    }
  }
  const runtimeContext = (runtimeHarness || runtimeNode || runtimeEnv)
    ? { ...(runtimeHarness && { harness: runtimeHarness }), ...(runtimeNode && { node: runtimeNode }), ...(runtimeEnv && { environment: runtimeEnv }) }
    : null;
  // Refresh the private derived projection once per five minutes. A gate never
  // performs network I/O; it reads the same cached revision as this capsule.
  const fleetCandidate = layer !== 'project' ? getBothBrains(targetPath).global?.brainDir : null;
  const fleetBrain = fleetCandidate && isBrainEnabled(fleetCandidate) ? fleetCandidate : null;
  const fleetRefresh = fleetBrain ? await refreshFleetRules(fleetBrain) : null;
  const scope = loadContextNodes(layer, targetPath);
  const { nodes, projectRoot, globalScope, skillsDir, legacySkillsDir, derivedDirs, indexScopes, own, global } = scope;
  const derivedDir = derivedDirs[0];
  const contributions = legacyRuleContributions(legacySkillsDir);
  const sourceRevision = receiptMetadata || (caller && layer === 'auto') ? ruleSourceRevision(scope, nodes, contributions) : null;
  if (fleetBrain && scope.fleet.state !== 'not-configured') contributions.push({ id:'present-global:status', required:false, text:'## Present-global rule authority\n'+JSON.stringify({...scope.fleet,...(fleetRefresh?.refreshFailed?{state:'stale/unavailable',refreshFailed:true}:{})}) });
  let skillIndex = {};
  try {
    skillIndex = routedRuleIndex(curatedRules(nodes), { projectRoot });
  } catch { /* no routed skill index */ }
  const routedSkills = matchRoutedSkills(query, projectRoot, skillIndex, actions);
  const skillSelection = await withStartupSkill(await resolveTaskSkills({ query, actions, projectRoot }), projectRoot);
  // Lesson Review is a background process on the brain this capsule is for. Say whether it is
  // running so the agent knows to flag problems in this repository checkout (never leave the repo).
  const lessonBrain = own || global;
  let lessonReview = null;
  try {
    if (lessonBrain) {
      const heldUntil = lessonsHeldUntil(lessonBrain);
      lessonReview = { state: isLessonsPaused(lessonBrain) ? 'paused' : heldUntil ? 'held' : 'running', ...(heldUntil ? { heldUntil: new Date(heldUntil).toISOString() } : {}) };
    }
  } catch { /* unknown state is not a reason to fail the capsule */ }
  const project = projectRoot && layer !== 'global' ? projectSummary(projectRoot, derivedDir) : null;
  const metaharness = metaharnessState(projectRoot);
  const retainedDelivery = profile === 'delta' && caller
    ? lastCapsuleDelivery(targetRoot, caller)?.instruction_delivery || null
    : null;
  let effectiveQuery = query;
  let effectiveActions = actions;
  let progressivePriorIds = null;
  if (progressive) {
    if (progressiveStage > 0) {
      if (!cursorId) throw new Error(`context --progressive --stage ${progressiveStage} requires --cursor <id> from Stage 0`);
      const cursorState = readProgressiveCursor(derivedDir, cursorId);
      if (!cursorState) throw new Error(`Progressive capsule cursor "${cursorId}" not found or expired; run Stage 0 first`);
      progressivePriorIds = cursorState.deliveredIds || [];
      if (!effectiveQuery) effectiveQuery = cursorState.query || '';
      if (!effectiveActions.length && Array.isArray(cursorState.actions)) effectiveActions = cursorState.actions;
    } else if (!cursorId) {
      cursorId = `prog_${crypto.randomBytes(6).toString('hex')}`;
    }
  }
  const result = await compileContext({ query: effectiveQuery, actions: effectiveActions, nodes, includeKnowledge, budget: { total: budget }, projectRoot, globalScope, consumer: 'cli',
    derivedDir, indexScopes, contributions, versionInputs: surfaceInputsHash({ skillsDir }), skillSelection, routedSkills,
    ...(receiptMetadata && { knowledgeOptions: { limit: 2, minLexicalOverlap: 0.3, requireLexicalOverlap: true } }),
    includeInstructionDelivery, includeLocalAttention: true, lessonReview, project, metaharness,
    profile, runtimeContext, retainedDelivery, deliverySession: caller || 'cli', deliveryGeneration: '1',
    progressiveStage: progressive ? progressiveStage : null,
    progressivePriorIds });
  const taskSkills = taskSkillBindings(skillSelection.skills);
  if (changedTaskSkills(taskSkills).length) throw new Error('A selected skill changed while building this capsule. Run context again.');
  if (debug && format === 'text') throw new Error('--debug requires --format json');
  if (progressive && result.progressive) {
    writeProgressiveCursor(derivedDir, cursorId, {
      schema: 1,
      cursor: cursorId,
      stage: progressiveStage,
      query: effectiveQuery,
      actions: effectiveActions,
      rulesHash: result.stats.rules_hash,
      deliveredIds: result.progressive.deliveredIds,
      updatedAt: new Date().toISOString(),
    });
  }
  const response = capsuleResponse(result, { total: budget, debug, format, profile });
  if(fleetBrain && scope.fleet.state!=='not-configured') response.fleetRules={...scope.fleet,...(fleetRefresh?.refreshFailed?{state:'stale/unavailable',refreshFailed:true}:{})};
  if (progressive && result.progressive) {
    response.progressive = {
      stage: result.progressive.stage,
      stagesTotal: result.progressive.stagesTotal,
      cursor: cursorId,
      completeRulesDelivered: result.progressive.completeRulesDelivered,
      deltaCount: result.progressive.deltaCount,
      nextStage: result.progressive.nextStage,
    };
  }
  let output;
  if (progressive && progressiveStage > 0) {
    const deltaBody = result.context || '';
    const deltaTokens = estimateTokens(deltaBody);
    if (format === 'text') {
      const nextHint = result.progressive?.nextStage !== null
        ? `\n\n---\n\nProgressive capsule: stage ${progressiveStage}/2 delta · cursor:${cursorId} · next: present context ${JSON.stringify(effectiveQuery)} --progressive --stage ${result.progressive.nextStage} --cursor ${cursorId}`
        : `\n\n---\n\nProgressive capsule: stage 2/2 complete · cursor:${cursorId}`;
      output = `ready:${response.ready} progressive:stage-${progressiveStage} cursor:${cursorId} delta_items:${result.progressive?.deltaCount ?? 0} tokens:${deltaTokens} budget:${budget} rules_hash:${result.stats.rules_hash} version:${result.stats.version}\n${deltaBody || '(no additional unseen context in this stage)'}${nextHint}`;
    } else {
      output = JSON.stringify({ ...response, context: deltaBody, stats: { ...response.stats, total_tokens: deltaTokens } });
    }
  } else if (result.deltaDelivery && (result.deltaDelivery.mode === 'reuse' || result.deltaDelivery.mode === 'append')) {
    const compactBody = [result.deltaDelivery.text, result.deltaDelivery.supporting].filter(Boolean).join('\n\n---\n\n');
    const compactTokens = estimateTokens(compactBody);
    if (format === 'text') {
      output = `ready:${response.ready} profile:delta mode:${result.deltaDelivery.mode} retained_count:${result.deltaDelivery.retained_count} delta_count:${result.deltaDelivery.delta_count} tokens:${compactTokens} budget:${budget} rules_hash:${result.stats.rules_hash} version:${result.stats.version}\n${compactBody}`;
    } else {
      output = JSON.stringify({ ...response, context: compactBody, stats: { ...response.stats, total_tokens: compactTokens } });
    }
  } else {
    output = format === 'json' && progressive ? JSON.stringify(response) : renderCapsule(response, format);
    if (progressive && progressiveStage === 0 && format === 'text') {
      output = `${output}\n\n---\n\nProgressive capsule: stage 0/2 complete (100% required rules delivered) · cursor:${cursorId} · next: present context ${JSON.stringify(effectiveQuery)} --progressive --stage 1 --cursor ${cursorId}`;
    }
  }
  if(format==='text' && response.fleetRules && response.fleetRules.state!=='current') output += '\n\nPresent-global rules: '+response.fleetRules.state+'; latest authority policy unverified. Last confirmed restrictions retained when available.';
  try {
    writeSkillRuleIndex(targetRoot, Object.fromEntries(Object.entries(skillIndex).map(([id, entry]) => [id, { hash: entry.hash, count: entry.count }])));
  } catch { /* the gate then asks for nothing */ }
  const heldSkillIds = [...new Set([...taskSkills.map(({ skillId }) => skillId), ...routedSkills])].filter(id => Object.hasOwn(skillIndex, id));
  const heldSkills = Object.fromEntries(heldSkillIds.map(id => [id, skillIndex[id].hash]));
  const isCleanDelta = Boolean(result.deltaDelivery && (result.deltaDelivery.mode === 'reuse' || result.deltaDelivery.mode === 'append') && retainedDelivery?.supportingHashes?.length);
  const line = format === 'text' && !isCleanDelta ? skillRulesLine(Object.fromEntries(Object.entries(skillIndex).filter(([id]) => !Object.hasOwn(heldSkills, id)))) : '';
  if (line) output = `${output}\n\n---\n\n${line}`;
  if (format === 'text' && receiptMetadata) {
    // Acknowledgement verifies these local source bindings and removes the private line before printing.
    const encoded = Buffer.from(JSON.stringify({ taskSkills, heldSkills, sourceRevision, attentionHash: result.stats.attention_hash,
      ...(result.stats.rules_map && { rulesMap: result.stats.rules_map }),
      ...(result.stats.rule_generations && { ruleGenerations: result.stats.rule_generations }),
      ...(includeInstructionDelivery && { instructionDelivery: result.deltaDelivery?.receipt || result.instructionDelivery }) })).toString('base64url');
    output = output.replace('\n', `\nTASK-SKILL-RECEIPT: ${encoded}\n`);
  }
  console.log(output);
  const wire = `${output}\n`;
  recordCapsule(result.stats, { derivedDir, action: actions, query, consumer: 'cli', delivery: {
    ready: response.ready, compacted: response.counts.concise > 0, budget,
    outputTokens: estimateTokens(wire), outputBytes: Buffer.byteLength(wire),
  } });
  if (!response.ready) process.exitCode = 2;
  else if (!receiptMetadata) noteDelivery(caller, query, result.stats.rules_hash, taskSkills, heldSkills, sourceRevision,
    layer === 'auto' && includeKnowledge && ['read', 'edit', 'test'].every(action => actions.includes(action)), targetRoot, result.stats.attention_hash,
    result.deltaDelivery?.receipt || result.instructionDelivery || null);
}
