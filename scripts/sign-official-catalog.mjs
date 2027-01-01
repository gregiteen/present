#!/usr/bin/env node
/**
 * Generate and sign `src/core/official-catalog.json` with a real Ed25519 signature
 * from the verified 20 bundled default plugins (`DEFAULT_PLUGIN_IDS`).
 * Never writes any private key to disk.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PLUGIN_IDS } from '../src/core/default-plugins.mjs';
import { signOfficialCatalog, verifyOfficialCatalog } from '../src/core/official-catalog.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCAFFOLD_PLUGINS = path.join(ROOT, 'scaffold', '.agent', 'skills', 'total-recall', 'plugins');
const CATALOG_PATH = path.join(ROOT, 'src', 'core', 'official-catalog.json');
const MODULE_PATH = path.join(ROOT, 'src', 'core', 'official-catalog.mjs');

const plugins = [];
for (const id of DEFAULT_PLUGIN_IDS) {
  let manifest = null;
  const scaffoldManifest = path.join(SCAFFOLD_PLUGINS, id, 'plugin.json');
  if (fs.existsSync(scaffoldManifest)) {
    manifest = JSON.parse(fs.readFileSync(scaffoldManifest, 'utf8'));
  } else if (id === 'skill-manager') {
    const pkgManifest = path.join(ROOT, 'node_modules', 'tr-plugin-skill-manager', 'plugin.json');
    if (fs.existsSync(pkgManifest)) manifest = JSON.parse(fs.readFileSync(pkgManifest, 'utf8'));
  }
  plugins.push({
    id,
    name: manifest?.name || id,
    version: manifest?.version || '0.0.0',
    description: manifest?.description || '',
    tier: 'core',
    bundled: true,
    repo: id === "system-curator" ? "https://github.com/gregiteen/tr-plugin-system-curator" : `https://github.com/gregiteen/present-plugin-${id}`,
    commit: null,
    use_cases: Array.isArray(manifest?.use_cases) ? manifest.use_cases : [],
  });
}

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const unsigned = {
  schema: 1,
  publisher: 'iiiii',
  updatedAt: new Date().toISOString(),
  plugins,
};

const signed = signOfficialCatalog(unsigned, privateKey);
const check = verifyOfficialCatalog(signed, { publicKey });
if (!check.valid) throw new Error(`Self-verification failed: ${check.error}`);

fs.writeFileSync(CATALOG_PATH, JSON.stringify(signed, null, 2) + '\n', 'utf8');

const modSrc = fs.readFileSync(MODULE_PATH, 'utf8');
const nextMod = modSrc.replace(
  /export const OFFICIAL_CATALOG_PUBLIC_KEY = `[\s\S]*?`;/,
  `export const OFFICIAL_CATALOG_PUBLIC_KEY = \`${publicKey.trim()}\`;`,
);
if (nextMod === modSrc) throw new Error('Failed to update OFFICIAL_CATALOG_PUBLIC_KEY in official-catalog.mjs');
fs.writeFileSync(MODULE_PATH, nextMod, 'utf8');

console.log(`Signed ${plugins.length} official catalog entries -> ${path.relative(ROOT, CATALOG_PATH)}`);
