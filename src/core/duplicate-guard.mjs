/**
 * Hermes-Grade Fail-Closed Duplicate Memory Guard (PF-RULES-GUARD-01)
 *
 * Implements pre-write semantic collision checking across active rules in both
 * project and global vaults, normalizing legacy brand aliases to Present and
 * comparing full bodies, verified concise directives, and vector embeddings.
 *
 * Invariant:
 * If an active rule or invariant with high token similarity, concise-directive equivalence,
 * brand-normalized equality, or vector semantic proximity already exists, the write
 * MUST FAIL CLOSED with ZERO disk bytes written.
 */

import fs from 'node:fs';
import path from 'node:path';
import { getNodes } from './vault-cache.mjs';
import { loadEmbeddingsIndex, cosineSimilarity } from './embeddings.mjs';
import { logger } from './logger.mjs';

const RULE_CATEGORIES = new Set(['invariants', 'anti-patterns', 'preferences', 'rules']);

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has', 'he',
  'in', 'is', 'it', 'its', 'of', 'on', 'that', 'the', 'to', 'was', 'were',
  'will', 'with', 'before', 'after', 'using', 'used', 'use', 'any', 'all',
  'should', 'must', 'each', 'this', 'these', 'those', 'such', 'than', 'then',
]);

/**
 * Normalize legacy pre-rebrand product and CLI identifiers to canonical Present terms
 * so reworded duplicates across the rebrand boundary collide deterministically.
 */
export function normalizeBrandAliases(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/\btr-plugin-vibebrain-remote\b/gi, 'present-plugin-present-home')
    .replace(/\bvibebrain[\s_-]*remote\b/gi, 'Present Home')
    .replace(/\btotal[\s_-]*recall[\s_-]*brain\b/gi, 'Present')
    .replace(/\btotal[\s_-]*recall\b/gi, 'present')
    .replace(/\btr-preflight\b/gi, 'preflight')
    .replace(/\bprsnt\b/gi, 'present')
    .replace(/\bnpx\s+present\b/gi, 'present');
}

/**
 * Canonical normalized text form for deterministic rule equality and containment checks.
 */
export function normalizeRuleText(text) {
  if (!text || typeof text !== 'string') return '';
  return normalizeBrandAliases(text)
    .toLowerCase()
    .replace(/[’‘`"]/g, "'")
    .replace(/\bnpx\s+present\b/g, 'present')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?]+$/, '');
}

export function conciseDirectiveOf(node) {
  const dir = node?.x_context_concise?.directive;
  return typeof dir === 'string' && dir.trim() ? dir.trim() : null;
}

export function isLiveActiveRule(node, nowMs = Date.now()) {
  if (!node || node.status !== 'active' || !RULE_CATEGORIES.has(node.category)) return false;
  if (node.superseded_by) return false;
  if (node.expires_at && Date.parse(node.expires_at) <= nowMs) return false;
  return true;
}

/**
 * Normalize and stem a token to its canonical semantic root.
 */
export function stemToken(word) {
  let w = word.toLowerCase();
  w = w.replace(/[^a-z0-9_-]/g, '');
  if (w.length <= 2) return w;

  if (w === 'docs' || w === 'documentation') return 'doc';
  if (w === 'apis' || w === 'api') return 'api';
  if (w === 'models' || w === 'model') return 'model';
  if (w === 'names' || w === 'strings' || w === 'string') return 'name';
  if (w === 'repositories' || w === 'repos' || w === 'repository') return 'repo';
  if (w.startsWith('search')) return 'search';
  if (w.startsWith('hardcod')) return 'hardcode';
  if (w.startsWith('pretrain')) return 'pretrain';
  if (w.startsWith('reli') || w.startsWith('rely')) return 'rely';
  if (w.startsWith('specif')) return 'spec';
  if (w.startsWith('push')) return 'push';
  if (w.startsWith('commit')) return 'commit';
  if (w.startsWith('verif')) return 'verify';
  if (w.startsWith('check')) return 'check';

  if (w.endsWith('ing') && w.length > 5) return w.slice(0, -3);
  if (w.endsWith('es') && w.length > 4) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss') && w.length > 3) return w.slice(0, -1);
  if (w.endsWith('ed') && w.length > 4) return w.slice(0, -2);
  if (w.endsWith('ly') && w.length > 4) return w.slice(0, -2);

  return w;
}

/**
 * Tokenize text into stemmed, brand-normalized, stopword-filtered semantic tokens.
 */
export function tokenize(text) {
  if (!text || typeof text !== 'string') return new Set();
  const rawWords = normalizeBrandAliases(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));

  const stems = new Set();
  for (const word of rawWords) {
    const s = stemToken(word);
    if (s && !STOPWORDS.has(s)) {
      stems.add(s);
    }
  }
  return stems;
}

/**
 * Compute Jaccard similarity between two token sets.
 */
export function jaccard(setA, setB) {
  if (setA.size === 0 && setB.size === 0) return 1;
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Compute containment ratio (how much of candidate's core tokens exist in target).
 */
export function containment(candidateSet, targetSet) {
  if (candidateSet.size === 0) return 0;
  let matches = 0;
  for (const token of candidateSet) {
    if (targetSet.has(token)) matches++;
  }
  return matches / candidateSet.size;
}

/**
 * Find the location of an existing slug in compiled instruction surfaces.
 */
export function findSurfaceLocation(existingSlug, projectRoot = process.cwd()) {
  const homeDir = process.env.HOME || '';
  const candidates = [
    path.join(projectRoot, 'AGENTS.md'),
    path.join(projectRoot, 'INSTRUCTIONS.md'),
    path.join(projectRoot, 'CLAUDE.md'),
    path.join(projectRoot, '.cursorrules'),
    path.join(homeDir, '.agent', 'INSTRUCTIONS.md'),
    path.join(homeDir, '.agent', 'AGENTS.md'),
  ];

  for (const candidatePath of candidates) {
    if (fs.existsSync(candidatePath)) {
      try {
        const content = fs.readFileSync(candidatePath, 'utf8');
        const lines = content.split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].includes(existingSlug)) {
            return {
              file: path.basename(candidatePath),
              path: candidatePath,
              line: i + 1,
              snippet: lines[i].trim().slice(0, 100),
            };
          }
        }
      } catch {
        // Ignore read errors
      }
    }
  }
  return null;
}

/**
 * Record a rule violation incident into the persistent incidents log.
 */
export function logIncident(incident, derivedDir) {
  try {
    fs.mkdirSync(derivedDir, { recursive: true });
    const logPath = path.join(derivedDir, 'incidents.jsonl');
    fs.appendFileSync(logPath, JSON.stringify(incident) + '\n', 'utf8');
  } catch (err) {
    logger.warn('duplicate-guard', `Failed to record incident to ${derivedDir}: ${err.message}`);
  }
}

function loadSafeEmbeddings(dir) {
  if (!dir || !fs.existsSync(path.join(dir, 'embeddings.db'))) return null;
  try {
    return loadEmbeddingsIndex(dir);
  } catch {
    return null;
  }
}

/**
 * Check if a candidate rule/invariant node is a duplicate of an existing active node.
 */
export function checkDuplicateRule(candidate, options = {}) {
  const {
    vaultDir,
    derivedDir,
    globalVaultDir,
    projectRoot = process.cwd(),
    jaccardThreshold = 0.45,
    containmentThreshold = 0.60,
    cosineThreshold = 0.82,
    exactOnly = false,
    candidateVector = null,
    ignore = () => false,
  } = options;

  if (!candidate || !RULE_CATEGORIES.has(candidate.category)) {
    return { isDuplicate: false };
  }

  const nowMs = Date.now();
  const vaultNodes = vaultDir && fs.existsSync(vaultDir)
    ? getNodes(vaultDir).filter((n) => isLiveActiveRule(n, nowMs) && n.slug !== candidate.slug)
    : [];

  let allNodes = [...vaultNodes];
  if (globalVaultDir && vaultDir !== globalVaultDir && fs.existsSync(globalVaultDir)) {
    try {
      const globalNodes = getNodes(globalVaultDir)
        .filter((n) => isLiveActiveRule(n, nowMs) && n.slug !== candidate.slug)
        .map((n) => ({ ...n, _layer: n._layer || 'global' }));
      allNodes = [...allNodes, ...globalNodes];
    } catch {
      // Ignore global load errors
    }
  }

  if (allNodes.length === 0) {
    return { isDuplicate: false };
  }

  const candidateBody = (candidate.body || '').trim();
  const candidateConcise = conciseDirectiveOf(candidate);
  const candidateNorms = [normalizeRuleText(candidateBody), normalizeRuleText(candidateConcise)].filter(
    (s) => s.length > 10,
  );
  const candidateTokenSets = [
    tokenize(`${candidate.title || ''} ${candidateBody} ${candidate.subject || ''} ${candidate.predicate || ''} ${candidate.object || ''}`),
    ...(candidateConcise ? [tokenize(candidateConcise)] : []),
  ].filter((s) => s.size > 0);

  const localEmbeddings = loadSafeEmbeddings(derivedDir);
  const globalDerivedDir = globalVaultDir ? path.join(path.dirname(globalVaultDir), 'memory-derived') : null;
  const globalEmbeddings = globalDerivedDir && globalDerivedDir !== derivedDir
    ? loadSafeEmbeddings(globalDerivedDir)
    : null;

  const resolvedCandidateVec = candidateVector
    || localEmbeddings?.[candidate.slug]?.embedding
    || globalEmbeddings?.[candidate.slug]?.embedding
    || null;

  for (const existing of allNodes) {
    if (ignore(existing)) continue;
    const existingBody = (existing.body || '').trim();
    const existingConcise = conciseDirectiveOf(existing);
    const existingNorms = [normalizeRuleText(existingBody), normalizeRuleText(existingConcise)].filter(
      (s) => s.length > 10,
    );

    // 1. Exact or brand-normalized body / concise-directive match
    for (const cNorm of candidateNorms) {
      for (const eNorm of existingNorms) {
        if (cNorm === eNorm || (!exactOnly && (eNorm.includes(cNorm) || cNorm.includes(eNorm)))) {
          const surfaceLoc = findSurfaceLocation(existing.slug, projectRoot);
          return {
            isDuplicate: true,
            matchedNode: existing,
            similarity: 1.0,
            matchKind: cNorm === eNorm ? 'normalized-exact' : 'normalized-substring',
            surfaceLoc,
          };
        }
      }
    }
    if (exactOnly) continue;

    // 2. Token Jaccard similarity & Containment (across full rule text and verified concise directives)
    const existingTokenSets = [
      tokenize(`${existing.title || ''} ${existingBody} ${existing.subject || ''} ${existing.predicate || ''} ${existing.object || ''}`),
      ...(existingConcise ? [tokenize(existingConcise)] : []),
    ].filter((s) => s.size > 0);

    let bestTokenSim = 0;
    let bestContainSim = 0;
    for (const cSet of candidateTokenSets) {
      for (const eSet of existingTokenSets) {
        bestTokenSim = Math.max(bestTokenSim, jaccard(cSet, eSet));
        if (cSet.size >= 4) {
          bestContainSim = Math.max(bestContainSim, containment(cSet, eSet));
        }
      }
    }

    if (bestTokenSim >= jaccardThreshold || bestContainSim >= containmentThreshold) {
      const surfaceLoc = findSurfaceLocation(existing.slug, projectRoot);
      const effectiveSim = Math.max(bestTokenSim, bestContainSim);
      return {
        isDuplicate: true,
        matchedNode: existing,
        similarity: Math.round(effectiveSim * 1000) / 1000,
        matchKind: 'lexical-overlap',
        surfaceLoc,
      };
    }

    // 3. Vector Embedding similarity (local or global index)
    const existingVec = localEmbeddings?.[existing.slug]?.embedding
      || globalEmbeddings?.[existing.slug]?.embedding
      || null;
    if (resolvedCandidateVec && existingVec) {
      try {
        const vecSim = cosineSimilarity(resolvedCandidateVec, existingVec);
        if (vecSim >= cosineThreshold) {
          const surfaceLoc = findSurfaceLocation(existing.slug, projectRoot);
          return {
            isDuplicate: true,
            matchedNode: existing,
            similarity: Math.round(vecSim * 1000) / 1000,
            matchKind: 'vector-cosine',
            surfaceLoc,
          };
        }
      } catch {
        // Fall back to lexical match
      }
    }
  }

  return { isDuplicate: false };
}

/**
 * Enforces that a candidate rule is not a duplicate.
 * Throws an Error and logs an incident if a collision occurs.
 */
export function assertNoDuplicateRule(candidate, options = {}) {
  const check = checkDuplicateRule(candidate, options);
  if (!check.isDuplicate) return;

  const { matchedNode, similarity, surfaceLoc } = check;
  const surfaceStr = surfaceLoc ? `${surfaceLoc.file} at Line ${surfaceLoc.line}` : 'Active Invariant Pool';

  const incident = {
    timestamp: new Date().toISOString(),
    session_id: process.env.TR_SESSION_ID || 'unknown',
    event: 'rule_write_rejected',
    reason: 'An attempt was made to write a rule that already exists in active memory.',
    attempted: {
      category: candidate.category,
      title: candidate.title,
      body: candidate.body,
      priority: candidate.priority || 'normal',
    },
    existing: {
      slug: matchedNode.slug,
      title: matchedNode.title,
      body: matchedNode.body,
      priority: matchedNode.priority || 'normal',
      category: matchedNode.category,
    },
    similarity,
    surface_location: surfaceStr,
  };

  if (options.derivedDir) {
    logIncident(incident, options.derivedDir);
  }

  const message = [
    '',
    '================================================================================',
    '🚨 VIOLATION INCIDENT DETECTED: DUPLICATE RULE REJECTED',
    '--------------------------------------------------------------------------------',
    `Attempted Rule: "${candidate.body}"`,
    `Existing Rule:  [${matchedNode.slug}] "${matchedNode.body}"`,
    `Similarity:     ${Math.round(similarity * 100)}%`,
    `Surface Status: Active (${surfaceStr})`,
    '',
    'ROOT-CAUSE ANALYSIS:',
    'The agent attempted to write a rule that ALREADY exists in the active instruction',
    'surface. This indicates the agent failed to follow an invariant that was already',
    'active in its context.',
    '',
    'Refusing to write duplicate node. Zero disk bytes written.',
    "Fix the agent's behavior at the source.",
    '================================================================================',
    '',
  ].join('\n');

  console.error(message);

  const error = new Error(`Rule already exists: [${matchedNode.slug}] "${matchedNode.body}" (${Math.round(similarity * 100)}% match)`);
  error.code = 'ERR_DUPLICATE_RULE';
  error.incident = incident;
  error.matchedNode = matchedNode;
  throw error;
}
