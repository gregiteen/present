/**
 * Model A Plugin Discovery & Signed Official Catalog (PR-STORE-01).
 *
 * - Official catalog (`official-catalog.json`) is bundled locally and verified offline
 *   with an Ed25519 signature. Tampered or unsigned catalogs fail closed.
 * - Community discovery queries GitHub REST (`topic:present-plugin`) directly from the
 *   client and strips all social-proof counters (stars, forks, watchers, scores).
 * - External unavailability degrades cleanly and never blocks local or bundled use.
 * - Community GitHub installs require an exact 40-character commit SHA pin.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_OFFICIAL_CATALOG_PATH = path.join(__dirname, 'official-catalog.json');

/** Ed25519 SPKI public key (PEM) for verifying official-catalog.json offline. */
export const OFFICIAL_CATALOG_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAZeqoX/O8LX+Y3zH32MjBf69maCoV4i3rmS0nxFE41nU=
-----END PUBLIC KEY-----`;

const GITHUB_PIN_RE = /^github:([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})@([0-9a-f]{40})$/i;
const GITHUB_UNPINNED_RE = /^github:([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/i;

/** Deterministic canonical JSON payload (excludes the `signature` field). */
export function canonicalCatalogPayload(doc) {
  if (!doc || typeof doc !== 'object') return '';
  const { signature: _sig, ...body } = doc;
  return JSON.stringify(sortDeep(body));
}

function sortDeep(value) {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).sort()) out[k] = sortDeep(value[k]);
    return out;
  }
  return value;
}

export function signOfficialCatalog(doc, privateKeyPem) {
  const payload = Buffer.from(canonicalCatalogPayload(doc), 'utf8');
  const sig = crypto.sign(null, payload, privateKeyPem);
  return {
    ...doc,
    signature: {
      algorithm: 'ed25519',
      value: sig.toString('base64'),
    },
  };
}

export function verifyOfficialCatalog(doc, { publicKey = OFFICIAL_CATALOG_PUBLIC_KEY } = {}) {
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.plugins)) {
    return { valid: false, error: 'Malformed official catalog document' };
  }
  if (!doc.signature || doc.signature.algorithm !== 'ed25519' || typeof doc.signature.value !== 'string' || !doc.signature.value) {
    return { valid: false, error: 'Missing or unsupported Ed25519 catalog signature' };
  }
  try {
    const payload = Buffer.from(canonicalCatalogPayload(doc), 'utf8');
    const sigBuf = Buffer.from(doc.signature.value, 'base64');
    const ok = crypto.verify(null, payload, publicKey, sigBuf);
    return ok ? { valid: true, error: null } : { valid: false, error: 'Invalid Ed25519 catalog signature' };
  } catch (err) {
    return { valid: false, error: `Catalog signature verification failed: ${err.message}` };
  }
}

/**
 * Load and verify the local signed Official Catalog (100% offline).
 */
export function loadOfficialCatalog({
  catalogPath = DEFAULT_OFFICIAL_CATALOG_PATH,
  publicKey = OFFICIAL_CATALOG_PUBLIC_KEY,
} = {}) {
  let raw;
  try {
    raw = fs.readFileSync(catalogPath, 'utf8');
  } catch (err) {
    return { ok: false, verified: false, plugins: [], error: `Official catalog unreadable: ${err.message}` };
  }
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    return { ok: false, verified: false, plugins: [], error: `Official catalog JSON invalid: ${err.message}` };
  }
  const check = verifyOfficialCatalog(doc, { publicKey });
  if (!check.valid) {
    return { ok: false, verified: false, plugins: [], error: check.error };
  }
  const plugins = doc.plugins.map((entry) => ({
    id: String(entry.id),
    name: String(entry.name || entry.id),
    version: String(entry.version || '0.0.0'),
    description: String(entry.description || ''),
    tier: String(entry.tier || 'core'),
    bundled: Boolean(entry.bundled),
    repo: entry.repo ? String(entry.repo) : null,
    commit: entry.commit ? String(entry.commit) : null,
    use_cases: Array.isArray(entry.use_cases) ? entry.use_cases.map(String) : [],
    source: 'official',
    verified: true,
  }));
  return {
    ok: true,
    verified: true,
    publisher: doc.publisher || 'iiiii',
    updatedAt: doc.updatedAt || null,
    plugins,
    error: null,
  };
}

/**
 * Parse a Model A commit-pinned GitHub plugin source (`github:<owner>/<repo>@<40-hex-sha>`).
 * Explicitly refuses unpinned `github:<owner>/<repo>` references.
 */
export function parsePinnedGithubSource(source) {
  if (typeof source !== 'string' || !source.startsWith('github:')) return null;
  const trimmed = source.trim();
  const pinned = GITHUB_PIN_RE.exec(trimmed);
  if (pinned) {
    const [, owner, repo, commit] = pinned;
    return {
      ok: true,
      owner,
      repo,
      commit: commit.toLowerCase(),
      url: `https://github.com/${owner}/${repo}.git`,
      ref: `github:${owner}/${repo}@${commit.toLowerCase()}`,
    };
  }
  if (GITHUB_UNPINNED_RE.test(trimmed)) {
    return {
      ok: false,
      error: 'Community GitHub plugin installs must pin an exact 40-character commit SHA: github:<owner>/<repo>@<sha>',
    };
  }
  return {
    ok: false,
    error: 'Invalid github plugin reference. Expected: github:<owner>/<repo>@<40-character-hex-sha>',
  };
}

/**
 * Direct client-side GitHub `topic:present-plugin` repository discovery.
 * Strips all social-proof counters (stars, forks, watchers, score) per preferences-8b00a499.
 * Degrades cleanly offline without throwing.
 */
export async function searchCommunityPlugins({
  query = '',
  useCase = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 8000,
  perPage = 20,
} = {}) {
  const parts = ['topic:present-plugin'];
  if (query && String(query).trim()) parts.push(String(query).trim());
  if (useCase && String(useCase).trim()) parts.push(String(useCase).trim());
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(parts.join(' '))}&per_page=${Math.min(50, Math.max(1, Number(perPage) || 20))}`;

  try {
    const res = await fetchImpl(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Present-CLI',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return { ok: false, offline: true, plugins: [], error: `GitHub community discovery unavailable (HTTP ${res.status})` };
    }
    const data = await res.json();
    const items = Array.isArray(data?.items) ? data.items : [];
    const plugins = items.map((repo) => {
      const fullName = String(repo.full_name || '');
      const rawName = String(repo.name || '');
      const derivedId = rawName.replace(/^tr-plugin-/, '').replace(/^present-plugin-/, '');
      // Intentionally omit stargazers_count, forks_count, watchers_count, score (no social proof).
      return {
        id: derivedId || rawName,
        name: rawName,
        description: String(repo.description || ''),
        repo: String(repo.html_url || (fullName ? `https://github.com/${fullName}` : '')),
        fullName,
        defaultBranch: String(repo.default_branch || 'main'),
        updatedAt: repo.updated_at || null,
        topics: Array.isArray(repo.topics) ? repo.topics.map(String) : [],
        source: 'community',
        verified: false,
      };
    });
    return { ok: true, offline: false, plugins, error: null };
  } catch (err) {
    return { ok: false, offline: true, plugins: [], error: `GitHub community discovery offline: ${err.message}` };
  }
}

function matchesFilter(entry, query, useCase) {
  if (useCase && !(entry.use_cases || entry.topics || []).includes(useCase)) return false;
  if (!query) return true;
  const haystacks = [entry.id, entry.name, entry.description, ...(entry.use_cases || []), ...(entry.topics || [])]
    .map((v) => String(v || '').toLowerCase());
  const words = String(query).toLowerCase().trim().split(/\s+/).filter(Boolean);
  return words.every((word) => haystacks.some((h) => h.includes(word)));
}

/**
 * Model A discovery: keeps signed Official Catalog strictly separate from unverified
 * direct GitHub community search, and works cleanly offline.
 */
export async function discoverModelAPlugins({
  query = '',
  useCase = null,
  includeCommunity = true,
  catalogPath = DEFAULT_OFFICIAL_CATALOG_PATH,
  publicKey = OFFICIAL_CATALOG_PUBLIC_KEY,
  fetchImpl = globalThis.fetch,
} = {}) {
  const officialRes = loadOfficialCatalog({ catalogPath, publicKey });
  const official = officialRes.ok
    ? officialRes.plugins.filter((p) => matchesFilter(p, query, useCase))
    : [];

  let community = [];
  let communityOffline = !includeCommunity;
  let communityError = null;
  if (includeCommunity) {
    const comm = await searchCommunityPlugins({ query, useCase, fetchImpl });
    community = comm.plugins;
    communityOffline = comm.offline;
    communityError = comm.error;
  }

  return {
    officialVerified: officialRes.verified,
    officialError: officialRes.error,
    official,
    community,
    communityOffline,
    communityError,
  };
}
