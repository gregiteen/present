/**
 * Revision-bound Context Preloader (`PR-SPEED-02`).
 *
 * Pre-warms derived projections (`embeddings-f64-v1.bin`), 5-doc Project Manager
 * brief signatures, `sourceRevision`-bound `rules verify` status, and action-scoped
 * rule sets into `<derivedDir>/context-preload-v1.json` (`0o600`).
 *
 * Never drops, selects out, or trims required rules (`R-31`). Any change to rule
 * sources, skill hashes, or project documents immediately invalidates the affected
 * cached field.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { curatedRules, selectRules, selectSkillRules, conciseSourceHash } from './context-policy.mjs';
import { currentRuleRevision } from './rule-source.mjs';
import { warmEmbeddingsVectorCache } from './embeddings.mjs';

export const PRELOAD_FILENAME = 'context-preload-v1.json';
export const PRELOAD_SCHEMA = 1;
export const DEFAULT_PRELOAD_MAX_AGE_MS = 30 * 60 * 1000;

function ownedPrivate(st) {
  return typeof process.getuid !== 'function' || (st.uid === process.getuid() && (st.mode & 0o077) === 0);
}

export function preloadFilePath(derivedDir) {
  return derivedDir ? path.join(derivedDir, PRELOAD_FILENAME) : null;
}

/**
 * Compute a fast SHA-256 signature over active Project Manager Markdown documents
 * (`docs/projects/{in-progress,planned,blocked}/<PROJECT>/*.md`). Editing any
 * project document changes its mtime/size and invalidates the cached brief.
 */
export function projectDocsSignature(projectRoot) {
  if (!projectRoot) return 'none';
  const base = path.join(path.resolve(projectRoot), 'docs', 'projects');
  const entries = [];
  for (const lane of ['in-progress', 'planned', 'blocked']) {
    const laneDir = path.join(base, lane);
    let projects = [];
    try {
      projects = fs.readdirSync(laneDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const proj of projects) {
      if (!proj.isDirectory()) continue;
      const projDir = path.join(laneDir, proj.name);
      let files = [];
      try {
        files = fs.readdirSync(projDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith('.md')) continue;
        try {
          const st = fs.statSync(path.join(projDir, file.name));
          entries.push([`${lane}/${proj.name}/${file.name}`, Math.trunc(st.size), Math.trunc(st.mtimeMs)]);
        } catch { /* ignore disappearing file */ }
      }
    }
  }
  entries.sort((a, b) => a[0].localeCompare(b[0]));
  return crypto.createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}

export function readContextPreload(derivedDir) {
  const file = preloadFilePath(derivedDir);
  if (!file) return null;
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const st = fs.fstatSync(fd);
    if (!st.isFile() || !ownedPrivate(st) || st.size < 2 || st.size > 1024 * 1024) return null;
    const buf = Buffer.alloc(st.size);
    if (fs.readSync(fd, buf, 0, st.size, 0) !== st.size) return null;
    const parsed = JSON.parse(buf.toString('utf8'));
    return parsed?.schema === PRELOAD_SCHEMA ? parsed : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

export function writeContextPreload(derivedDir, payload) {
  const file = preloadFilePath(derivedDir);
  if (!file) return null;
  fs.mkdirSync(derivedDir, { recursive: true });
  const tmp = `${file}.tmp.${process.pid}`;
  const record = {
    schema: PRELOAD_SCHEMA,
    ...payload,
  };
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
    return file;
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

export function invalidateContextPreload(derivedDir) {
  const file = preloadFilePath(derivedDir);
  if (!file) return;
  try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
}

/**
 * Return `{ hit: true, summary }` when a fresh 5-doc-matching project brief is preloaded,
 * or `{ hit: false, summary: null }` on miss/invalidation.
 */
export function readPreloadedProjectSummary(derivedDir, projectRoot, { maxAgeMs = DEFAULT_PRELOAD_MAX_AGE_MS, now = Date.now() } = {}) {
  if (!derivedDir || !projectRoot) return { hit: false, summary: null };
  const record = readContextPreload(derivedDir);
  if (!record || !record.projectBrief || record.projectRoot !== path.resolve(projectRoot)) {
    return { hit: false, summary: null };
  }
  const age = now - Date.parse(record.projectBrief.at || record.generatedAt || 0);
  if (!Number.isFinite(age) || age < 0 || age > maxAgeMs) return { hit: false, summary: null };
  if (record.projectBrief.docsSignature !== projectDocsSignature(projectRoot)) {
    return { hit: false, summary: null };
  }
  return { hit: true, summary: record.projectBrief.summary ?? null };
}

/**
 * Return a pre-verified `rules verify` result iff `sourceRevision` and live `currentRuleRevision(root)`
 * match the preloaded verification record within `maxAgeMs`.
 */
export function readPreloadedRulesVerify(derivedDir, root, {
  expectedSourceRevision = null,
  skills = null,
  maxAgeMs = DEFAULT_PRELOAD_MAX_AGE_MS,
  now = Date.now(),
  revisionFn = currentRuleRevision,
} = {}) {
  if (!derivedDir || !root) return null;
  const record = readContextPreload(derivedDir);
  const rv = record?.rulesVerify;
  if (!rv || typeof rv !== 'object' || !rv.sourceRevision) return null;
  const age = now - Date.parse(rv.at || record.generatedAt || 0);
  if (!Number.isFinite(age) || age < 0 || age > maxAgeMs) return null;
  if (expectedSourceRevision && rv.sourceRevision !== expectedSourceRevision) return null;
  const liveRev = revisionFn(root);
  if (!liveRev || rv.sourceRevision !== liveRev) return null;
  if (skills && record.skills && JSON.stringify(record.skills) !== JSON.stringify(skills)) return null;
  return {
    ok: Boolean(rv.ok),
    out: String(rv.out || ''),
    err: String(rv.err || ''),
    code: rv.code ?? (rv.ok ? 0 : 1),
    timedOut: false,
    preloaded: true,
  };
}

export function buildPreloadedActionSets(nodes = [], { projectRoot = process.cwd(), globalScope = false, actionsList = [['read'], ['read', 'edit', 'test']] } = {}) {
  const curated = curatedRules(nodes);
  const sets = {};
  for (const actions of actionsList) {
    const normalized = [...actions].map(a => String(a).trim().toLowerCase()).filter(Boolean);
    const key = normalized.join(',') || 'default';
    const general = selectRules(curated, { actions: normalized, projectRoot, globalScope });
    const autoSkills = [];
    if (normalized.some(a => ['edit', 'test', 'publish'].includes(a))) autoSkills.push('git');
    if (normalized.some(a => ['test', 'build', 'publish'].includes(a))) autoSkills.push('code-quality');
    const held = selectSkillRules(curated, ['total-recall', ...autoSkills], { projectRoot });
    const combined = [...general, ...held];
    const rulesHash = crypto.createHash('sha256')
      .update(JSON.stringify(combined.map(n => [`${n._layer || 'project'}:${n.slug}`, conciseSourceHash(n)]).sort()))
      .digest('hex')
      .slice(0, 16);
    sets[key] = {
      actions: normalized,
      ruleCount: combined.length,
      rulesHash,
    };
  }
  return sets;
}

/**
 * Pre-warm binary vector sidecars, 5-doc project summary, `rules verify`, and action rule sets
 * for one repository brain scope. Awaits all operations (`[anti-patterns-175554a0]`).
 */
export async function preloadRepositoryContext({
  root,
  projectRoot,
  derivedDir,
  indexScopes = [],
  nodes = [],
  globalScope = false,
  sourceRevision = null,
  skills = null,
  actionsList = [['read'], ['read', 'edit', 'test']],
  computeProjectSummary = null,
  runRulesVerify = null,
  now = Date.now(),
} = {}) {
  const started = Date.now();
  const resolvedRoot = path.resolve(root || projectRoot || process.cwd());
  const resolvedProjectRoot = path.resolve(projectRoot || resolvedRoot);
  const liveRevision = sourceRevision || currentRuleRevision(resolvedRoot);
  const vectorScopes = [];
  const scopesToWarm = indexScopes.length
    ? indexScopes
    : (derivedDir ? [{ layer: globalScope ? 'global' : 'project', derivedDir }] : []);

  for (const scope of scopesToWarm) {
    if (!scope?.derivedDir) continue;
    vectorScopes.push({
      layer: scope.layer,
      ...warmEmbeddingsVectorCache(scope.derivedDir),
    });
  }

  const docsSig = globalScope ? 'global' : projectDocsSignature(resolvedProjectRoot);
  let summary = null;
  if (!globalScope && typeof computeProjectSummary === 'function') {
    try {
      summary = await computeProjectSummary(resolvedProjectRoot);
    } catch {
      summary = null;
    }
  }

  let rulesVerify = null;
  if (typeof runRulesVerify === 'function' && liveRevision) {
    try {
      const res = await runRulesVerify(resolvedRoot);
      if (res && !res.timedOut) {
        const postRev = currentRuleRevision(resolvedRoot);
        if (postRev === liveRevision) {
          rulesVerify = {
            ok: Boolean(res.ok),
            out: String(res.out || ''),
            err: String(res.err || ''),
            code: res.code ?? (res.ok ? 0 : 1),
            sourceRevision: liveRevision,
            at: new Date(now).toISOString(),
          };
        }
      }
    } catch {
      rulesVerify = null;
    }
  }

  const actionSets = buildPreloadedActionSets(nodes, {
    projectRoot: resolvedProjectRoot,
    globalScope,
    actionsList,
  });

  const payload = {
    generatedAt: new Date(now).toISOString(),
    root: resolvedRoot,
    projectRoot: resolvedProjectRoot,
    globalScope: Boolean(globalScope),
    sourceRevision: liveRevision || null,
    skills: skills || null,
    vectorScopes,
    actionSets,
    projectBrief: globalScope ? null : {
      docsSignature: docsSig,
      summary,
      at: new Date(now).toISOString(),
    },
    rulesVerify,
  };

  const file = derivedDir ? writeContextPreload(derivedDir, payload) : null;
  return {
    ok: true,
    repo: path.basename(resolvedProjectRoot),
    root: resolvedRoot,
    projectRoot: resolvedProjectRoot,
    derivedDir: derivedDir || null,
    preloadFile: file,
    sourceRevision: liveRevision || null,
    vectorScopes,
    actionSets,
    projectSummaryCached: Boolean(summary?.ok),
    rulesVerifyCached: Boolean(rulesVerify),
    rulesVerifyOk: rulesVerify ? rulesVerify.ok : null,
    elapsedMs: Date.now() - started,
  };
}
