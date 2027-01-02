/**
 * Runtime SSSS-backed brand identity override and validation (PR-LAUNCH-02).
 *
 * Allows workspaces and white-label deployments to override Present's default
 * branding via a validated SSSS memory document (`preferences/brand-identity.md`)
 * without rebuilding the frontend bundle, while isolating overrides per brain
 * and failing safe to canonical Present defaults on missing or corrupted state.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findVfsDocumentByPath } from './vfs-documents.mjs';
import { writeNodeValidatedAsync } from './validated-write.mjs';

export const BRAND_VFS_PATH = 'preferences/brand-identity.md';
export const BRAND_SLUG = 'brand-identity';

export const DEFAULT_BRAND = Object.freeze({
  id: 'present',
  wordmark: 'present',
  displayName: 'Present',
  assistantName: 'Present',
  homeName: 'Present Home',
  domain: 'present.gregiteen.xyz',
  cliCommand: 'present',
  tagline: 'Always in the present — current project decisions, portable SSSS memory, and compiled CLI actions across every coding tool and device.',
  assets: Object.freeze({
    lockupDark: '/brand/present-lockup-dark.svg',
    lockupLight: '/brand/present-lockup-light.svg',
    markDark: '/brand/present-mark-dark.svg',
    markLight: '/brand/present-mark-light.svg',
  }),
  theme: Object.freeze({
    surfaceLight: '#ffffff',
    surfaceDark: '#09090b',
    inkLight: '#111113',
    inkDark: '#f4f4f5',
    borderLight: '#e2e8f0',
    borderDark: '#27272a',
  }),
});

const TOP_KEYS = new Set(['id', 'wordmark', 'displayName', 'assistantName', 'homeName', 'domain', 'cliCommand', 'tagline', 'assets', 'theme']);
const ASSET_KEYS = new Set(['lockupDark', 'lockupLight', 'markDark', 'markLight']);
const THEME_KEYS = new Set(['surfaceLight', 'surfaceDark', 'inkLight', 'inkDark', 'borderLight', 'borderDark']);

const ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const HEX_COLOR_RE = /^#[0-9a-f]{3,8}$/i;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function isSafeAssetUrl(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 512) return false;
  if (/[\r\n\0]/.test(trimmed)) return false;
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || trimmed.includes('..')) return false;
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Validate and normalize an incoming brand override payload.
 * Rejects unknown keys, unsafe asset URLs, invalid domains/colors, and oversized strings.
 */
export function validateBrandOverride(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { valid: false, errors: ['Brand override must be a JSON object'], clean: null };
  }
  const clean = {};

  for (const key of Object.keys(input)) {
    if (!TOP_KEYS.has(key)) {
      errors.push(`Unknown brand field: ${key}`);
      continue;
    }
    const val = input[key];
    if (val === undefined) continue;

    if (key === 'id' || key === 'cliCommand') {
      if (typeof val !== 'string' || !ID_RE.test(val.trim())) {
        errors.push(`${key} must match /^[a-z][a-z0-9-]{0,31}$/`);
      } else {
        clean[key] = val.trim();
      }
    } else if (key === 'wordmark' || key === 'displayName' || key === 'assistantName' || key === 'homeName') {
      if (typeof val !== 'string' || !val.trim() || val.trim().length > 64) {
        errors.push(`${key} must be a non-empty string up to 64 characters`);
      } else {
        clean[key] = val.trim();
      }
    } else if (key === 'tagline') {
      if (typeof val !== 'string' || val.trim().length > 240) {
        errors.push('tagline must be a string up to 240 characters');
      } else {
        clean[key] = val.trim();
      }
    } else if (key === 'domain') {
      if (typeof val !== 'string') {
        errors.push('domain must be a string');
      } else {
        const trimmed = val.trim().toLowerCase();
        if (trimmed && !DOMAIN_RE.test(trimmed)) {
          errors.push('domain must be empty or a valid hostname');
        } else {
          clean.domain = trimmed;
        }
      }
    } else if (key === 'assets') {
      if (!isPlainObject(val)) {
        errors.push('assets must be an object');
      } else {
        const cleanAssets = {};
        for (const [ak, av] of Object.entries(val)) {
          if (!ASSET_KEYS.has(ak)) {
            errors.push(`Unknown brand asset key: ${ak}`);
          } else if (!isSafeAssetUrl(av)) {
            errors.push(`assets.${ak} must be a relative /path or https:// URL`);
          } else {
            cleanAssets[ak] = av.trim();
          }
        }
        if (Object.keys(cleanAssets).length) clean.assets = cleanAssets;
      }
    } else if (key === 'theme') {
      if (!isPlainObject(val)) {
        errors.push('theme must be an object');
      } else {
        const cleanTheme = {};
        for (const [tk, tv] of Object.entries(val)) {
          if (!THEME_KEYS.has(tk)) {
            errors.push(`Unknown brand theme key: ${tk}`);
          } else if (typeof tv !== 'string' || !HEX_COLOR_RE.test(tv.trim())) {
            errors.push(`theme.${tk} must be a hex color (#rgb or #rrggbb)`);
          } else {
            cleanTheme[tk] = tv.trim();
          }
        }
        if (Object.keys(cleanTheme).length) clean.theme = cleanTheme;
      }
    }
  }

  return { valid: errors.length === 0, errors, clean: errors.length === 0 ? clean : null };
}

export function mergeBrand(override) {
  if (!isPlainObject(override)) {
    return {
      ...DEFAULT_BRAND,
      assets: { ...DEFAULT_BRAND.assets },
      theme: { ...DEFAULT_BRAND.theme },
    };
  }
  const displayName = override.displayName || DEFAULT_BRAND.displayName;
  return {
    ...DEFAULT_BRAND,
    ...override,
    assistantName: override.assistantName || displayName,
    homeName: override.homeName || `${displayName} Home`,
    assets: { ...DEFAULT_BRAND.assets, ...(isPlainObject(override.assets) ? override.assets : {}) },
    theme: { ...DEFAULT_BRAND.theme, ...(isPlainObject(override.theme) ? override.theme : {}) },
  };
}

/**
 * Read the effective brand identity for a single brain vault.
 * Falls back cleanly to DEFAULT_BRAND if no override exists, the override is archived,
 * or the SSSS document is malformed/invalid.
 */
export function readBrandIdentity(vaultDir) {
  let doc = null;
  try {
    doc = vaultDir ? findVfsDocumentByPath(BRAND_VFS_PATH, vaultDir) : null;
  } catch {
    return { brand: mergeBrand(null), override: false, fallback: true, reason: 'unreadable-brand-document' };
  }

  if (!doc || doc.status === 'archived' || doc.status === 'superseded') {
    return { brand: mergeBrand(null), override: false, fallback: false };
  }

  const rawOverride = doc.x_brand;
  if (!isPlainObject(rawOverride) || Object.keys(rawOverride).length === 0) {
    return {
      brand: mergeBrand(null),
      override: false,
      fallback: rawOverride !== null && rawOverride !== undefined,
      ...(rawOverride !== null && rawOverride !== undefined ? { reason: 'invalid-brand-override' } : {}),
    };
  }

  const check = validateBrandOverride(rawOverride);
  if (!check.valid) {
    return { brand: mergeBrand(null), override: false, fallback: true, reason: check.errors[0] };
  }

  return {
    brand: mergeBrand(check.clean),
    override: true,
    fallback: false,
    updatedAt: doc.updated || doc.timestamp || null,
    vfsPath: BRAND_VFS_PATH,
  };
}

/**
 * Persist a scoped brand override into the target brain vault through the SSSS Core Contract.
 */
export async function writeBrandIdentity(vaultDir, patch, { actor = 'api' } = {}) {
  const check = validateBrandOverride(patch);
  if (!check.valid) {
    throw Object.assign(new Error(check.errors.join('; ')), { status: 400, errors: check.errors });
  }
  if (!check.clean || Object.keys(check.clean).length === 0) {
    throw Object.assign(new Error('At least one brand override field is required'), { status: 400, errors: ['At least one brand override field is required'] });
  }

  const existing = readBrandIdentity(vaultDir);
  const priorDoc = findVfsDocumentByPath(BRAND_VFS_PATH, vaultDir);
  const priorBrand = (existing.override && isPlainObject(priorDoc?.x_brand)) ? priorDoc.x_brand : {};
  const mergedOverride = {
    ...priorBrand,
    ...check.clean,
    ...(priorBrand.assets || check.clean.assets ? { assets: { ...(priorBrand.assets || {}), ...(check.clean.assets || {}) } } : {}),
    ...(priorBrand.theme || check.clean.theme ? { theme: { ...(priorBrand.theme || {}), ...(check.clean.theme || {}) } } : {}),
  };

  const now = new Date().toISOString();
  const displayName = mergedOverride.displayName || DEFAULT_BRAND.displayName;
  const result = await writeNodeValidatedAsync({
    type: 'memory',
    schema_version: 2,
    category: 'preferences',
    slug: BRAND_SLUG,
    title: `Brand identity override (${displayName})`,
    description: `Workspace runtime brand identity override for ${displayName}`,
    status: 'active',
    modality: 'preference',
    importance: 5,
    confidence: 1.0,
    subject: 'workspace',
    predicate: 'brand_as',
    object: displayName,
    sentiment_polarity: 'preference',
    sentiment_target: 'brand',
    created: priorDoc?.created || now,
    updated: now,
    last_accessed: now,
    timestamp: now,
    tags: ['brand', 'white-label', 'runtime-override'],
    source: { type: 'user', session_id: String(actor || 'api'), evidence_count: 1 },
    decay: { half_life_days: 3650, floor: 1.0, access_count: 0 },
    x_brand: mergedOverride,
    body: `Runtime white-label brand identity override for **${displayName}**.\n`,
  }, vaultDir, { path: BRAND_VFS_PATH });

  if (!result.success) {
    const msg = (result.validation?.errors || [result.error || 'SSSS validation failed']).join('; ');
    throw Object.assign(new Error(`Brand override write rejected: ${msg}`), { status: 400 });
  }

  return readBrandIdentity(vaultDir);
}

/**
 * Reset a brain's brand override to canonical defaults via an SSSS-validated archive write.
 */
export async function resetBrandIdentity(vaultDir, { actor = 'api' } = {}) {
  const existing = findVfsDocumentByPath(BRAND_VFS_PATH, vaultDir);
  if (existing && existing.status !== 'archived') {
    const now = new Date().toISOString();
    const result = await writeNodeValidatedAsync({
      type: 'memory',
      schema_version: 2,
      category: 'preferences',
      slug: BRAND_SLUG,
      title: 'Brand identity override (reset to default)',
      description: 'Workspace runtime brand identity reset to canonical Present defaults',
      status: 'archived',
      modality: 'descriptive',
      importance: 1,
      confidence: 1.0,
      subject: 'workspace',
      predicate: 'brand_as',
      object: DEFAULT_BRAND.displayName,
      sentiment_polarity: 'descriptive',
      sentiment_target: 'brand',
      created: existing.created || now,
      updated: now,
      last_accessed: now,
      timestamp: now,
      tags: ['brand', 'white-label', 'reset'],
      source: { type: 'user', session_id: String(actor || 'api'), evidence_count: 1 },
      decay: { half_life_days: 3650, floor: 1.0, access_count: 0 },
      x_brand: null,
      body: 'Brand override cleared; workspace uses default Present branding.\n',
    }, vaultDir, { path: BRAND_VFS_PATH });
    if (!result.success) {
      const msg = (result.validation?.errors || [result.error || 'SSSS validation failed']).join('; ');
      throw Object.assign(new Error(`Brand reset rejected: ${msg}`), { status: 500 });
    }
  }
  return { brand: mergeBrand(null), override: false, fallback: false, reset: true };
}

function findVaultDirForCli(explicitVaultDir, cwd) {
  if (explicitVaultDir && fs.existsSync(explicitVaultDir)) return explicitVaultDir;
  let dir = cwd ? path.resolve(cwd) : process.cwd();
  for (let i = 0; i < 8; i++) {
    const candidate = path.join(dir, '.agent', 'skills', 'total-recall', 'memory-vault');
    if (fs.existsSync(path.join(candidate, BRAND_VFS_PATH))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const globalVault = path.join(os.homedir(), '.agent', 'skills', 'total-recall', 'memory-vault');
  if (fs.existsSync(path.join(globalVault, BRAND_VFS_PATH))) return globalVault;
  return null;
}

const IGNORED_INVOKED_NAMES = new Set([
  'total-recall', 'node', 'nodejs', 'vitest', 'forks', 'threads',
  'vmforks', 'vmthreads', 'child', 'worker', 'jest', 'mocha', 'runner', 'plugin-runner-child',
]);

/**
 * Resolve the active brand identity and CLI command name for any CLI surface.
 * Honors per-brain SSSS `preferences/brand-identity.md` overrides, explicit env
 * overrides (`PRESENT_CLI_NAME` / `TR_CLI_NAME`), and custom invoked binary
 * aliases (e.g. `prsnt`, `present`, or a user-named CLI), falling back cleanly
 * to canonical Present defaults.
 */
export function resolveCliBrand({ vaultDir, cwd, argv1 = process.argv[1], env = process.env } = {}) {
  const resolvedVault = findVaultDirForCli(vaultDir, cwd);
  const { brand, override } = readBrandIdentity(resolvedVault);
  const rawInvoked = path.basename(String(argv1 || '')).replace(/\.(m?js|cjs)$/i, '');
  const invokedCli = ID_RE.test(rawInvoked) ? rawInvoked : null;
  const envCli = String(env?.PRESENT_CLI_NAME || env?.TR_CLI_NAME || '').trim();
  const isIgnoredInvoked = !invokedCli || IGNORED_INVOKED_NAMES.has(invokedCli.toLowerCase());
  const cliCommand = ID_RE.test(envCli)
    ? envCli
    : (override && brand.cliCommand)
      ? brand.cliCommand
      : !isIgnoredInvoked
        ? invokedCli
        : brand.cliCommand;
  return {
    ...brand,
    cliCommand,
    invokedCli,
    override,
  };
}

export const PERMANENT_CLI_BIN_NAMES = Object.freeze(['total-recall', 'present', 'prsnt']);

/**
 * Set of accepted CLI binary names for gate admission and command parsing,
 * always retaining permanent fallback aliases alongside the configured cliCommand.
 */
export function brandBinNames(brand = DEFAULT_BRAND) {
  const names = new Set(PERMANENT_CLI_BIN_NAMES);
  const cli = String(brand?.cliCommand || '').trim();
  if (ID_RE.test(cli)) names.add(cli);
  return names;
}

/**
 * Return the token map used for `{{brand.<key>}}` interpolation across rules,
 * skills, surfaces, and CLI notices.
 */
export function brandTokens(brand = DEFAULT_BRAND) {
  const resolved = mergeBrand(brand);
  return {
    id: resolved.id,
    wordmark: resolved.wordmark,
    displayName: resolved.displayName,
    assistantName: resolved.assistantName,
    homeName: resolved.homeName,
    domain: resolved.domain,
    cliCommand: resolved.cliCommand,
    tagline: resolved.tagline,
  };
}

/**
 * Interpolate `{{brand.<key>}}` placeholders in prose/templates.
 * Unknown placeholders remain untouched so non-brand template syntax is preserved.
 */
export function interpolateBrandText(text, brand = DEFAULT_BRAND) {
  const input = String(text ?? '');
  if (!input.includes('{{brand.')) return input;
  const tokens = brandTokens(brand);
  return input.replace(/\{\{brand\.([a-zA-Z]+)\}\}/g, (match, key) => (
    Object.hasOwn(tokens, key) ? String(tokens[key]) : match
  ));
}

// Render instructional copy only. Machine IDs, paths, evidence, and the
// literal naming prohibition must retain their original spelling.
export function renderGuidance(text, brand = DEFAULT_BRAND) {
  const { cliCommand, displayName, homeName } = brandTokens(brand);
  return interpolateBrandText(text, brand).split('\n').map(line => {
    if (/\bnever use (?:the legacy names|Total Recall)\b/i.test(line)) return line;
    return line.replace(/\bTotal Recall\b/g, () => displayName)
      .replace(/\bVibeBrain Remote\b/g, () => homeName)
      .replace(/^## Skill: total-recall(?= )/, () => '## Skill: ' + displayName)
      .replace(/(?<![\w./:-]|export |--skill )total-recall(?= +[a-zA-Z-])/g, () => cliCommand);
  }).join('\n');
}

export function buildAckCommand(brand = DEFAULT_BRAND) {
  const cli = ID_RE.test(String(brand?.cliCommand || '').trim()) ? brand.cliCommand.trim() : DEFAULT_BRAND.cliCommand;
  return `${cli} tr-preflight --ack --task "<task>" --action read,edit,test`;
}

function escapeHtmlAttr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Build a runtime PWA manifest JSON object overlaid with the resolved BrandIdentity.
 */
export function renderManifestForBrand(baseManifest = {}, brand = DEFAULT_BRAND) {
  const resolved = mergeBrand(brand);
  const icons = Array.isArray(baseManifest.icons) ? baseManifest.icons.map((icon) => ({ ...icon })) : [];
  if (icons[0]?.type === 'image/svg+xml' && resolved.assets.markDark) {
    icons[0].src = resolved.assets.markDark;
  }
  if (icons[1]?.type === 'image/svg+xml' && resolved.assets.markLight) {
    icons[1].src = resolved.assets.markLight;
  }
  return {
    ...baseManifest,
    name: resolved.displayName,
    short_name: resolved.displayName,
    description: resolved.tagline,
    background_color: resolved.theme.surfaceDark || baseManifest.background_color || '#09090b',
    theme_color: resolved.theme.surfaceDark || baseManifest.theme_color || '#09090b',
    ...(icons.length ? { icons } : {}),
  };
}

/**
 * Inject resolved BrandIdentity into index.html metadata at request time
 * so white-label branding updates require zero frontend rebuilds.
 */
export function injectBrandIntoHtml(html, brand = DEFAULT_BRAND) {
  const resolved = mergeBrand(brand);
  const display = escapeHtmlAttr(resolved.displayName);
  const tagline = escapeHtmlAttr(resolved.tagline);
  const themeColor = escapeHtmlAttr(resolved.theme.surfaceDark || '#09090b');
  const url = resolved.domain ? `https://${escapeHtmlAttr(resolved.domain)}/` : '/';
  const titleText = resolved.displayName === DEFAULT_BRAND.displayName
    ? `${display} — Portable SSSS Memory &amp; CLI for AI Tools`
    : `${display}`;

  let out = String(html ?? '');
  out = out.replace(/<title>[^<]*<\/title>/i, `<title>${titleText}</title>`);
  out = out.replace(/(<meta\s+name="description"\s+content=")[^"]*(")/i, `$1${tagline}$2`);
  out = out.replace(/(<meta\s+property="og:site_name"\s+content=")[^"]*(")/i, `$1${display}$2`);
  out = out.replace(/(<meta\s+property="og:title"\s+content=")[^"]*(")/i, `$1${titleText}$2`);
  out = out.replace(/(<meta\s+property="og:description"\s+content=")[^"]*(")/i, `$1${tagline}$2`);
  out = out.replace(/(<meta\s+property="og:url"\s+content=")[^"]*(")/i, `$1${url}$2`);
  out = out.replace(/(<link\s+rel="canonical"\s+href=")[^"]*(")/i, `$1${url}$2`);
  out = out.replace(/(<meta\s+name="twitter:title"\s+content=")[^"]*(")/i, `$1${titleText}$2`);
  out = out.replace(/(<meta\s+name="twitter:description"\s+content=")[^"]*(")/i, `$1${tagline}$2`);
  out = out.replace(/(<meta\s+name="apple-mobile-web-app-title"\s+content=")[^"]*(")/i, `$1${display}$2`);
  out = out.replace(/(<meta\s+name="theme-color"\s+content=")[^"]*(")/i, `$1${themeColor}$2`);
  out = out.replace(/<script\s+type="application\/ld\+json">([\s\S]*?)<\/script>/i, (match, rawJson) => {
    try {
      const data = JSON.parse(rawJson);
      data.name = resolved.displayName;
      data.url = resolved.domain ? `https://${resolved.domain}/` : data.url;
      data.description = resolved.tagline;
      return `<script type="application/ld+json">\n      ${JSON.stringify(data)}\n    </script>`;
    } catch {
      return match;
    }
  });
  return out;
}
