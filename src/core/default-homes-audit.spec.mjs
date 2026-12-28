import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PLUGIN_IDS } from './default-plugins.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCAFFOLD_PLUGINS = path.join(ROOT, 'scaffold', '.agent', 'skills', 'total-recall', 'plugins');

function resolveDefaultPluginDir(id) {
  const scaffoldDir = path.join(SCAFFOLD_PLUGINS, id);
  if (fs.existsSync(path.join(scaffoldDir, 'plugin.json'))) return scaffoldDir;
  if (id === 'skill-manager') {
    const pkgDir = path.join(ROOT, 'node_modules', 'tr-plugin-skill-manager');
    if (fs.existsSync(path.join(pkgDir, 'plugin.json'))) return pkgDir;
  }
  return null;
}

function walkUiFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkUiFiles(full, out);
    else if (entry.isFile() && /\.(?:m?js|html|css)$/i.test(entry.name)) out.push(full);
  }
  return out;
}

describe('19 Bundled Default Plugin Homes & Auth Credential Boundary Audit (PR-LAUNCH-03)', () => {
  it('resolves all 19 DEFAULT_PLUGIN_IDS with valid manifests, Home modules, DESIGN.md, and zero credential-entry forms outside Auth', () => {
    expect(DEFAULT_PLUGIN_IDS).toHaveLength(19);
    const summary = [];

    // Tracked invariants-63143eaf remediation debt in bundled defaults (PR-LAUNCH-03):
    // - wifi@0.1.8 ui/home.js: fixed in tr-plugin-wifi owner checkout (pending versioned 0.1.9 sync)
    // - operator-alerts@1.1.21 ui/push.js: Web Push pairing sub-panel (Home ui/home.js itself is clean)
    const TRACKED_CREDENTIAL_EXCEPTIONS = new Set([
      'operator-alerts:ui/push.js',
      'wifi:ui/home.js',
    ]);

    const violations = [];
    for (const id of DEFAULT_PLUGIN_IDS) {
      const dir = resolveDefaultPluginDir(id);
      if (!dir) { violations.push(`${id}: missing directory`); continue; }

      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8'));
      const ui = manifest.ui || {};
      const homeId = ui.home;
      const elements = Array.isArray(ui.elements) ? ui.elements : [];
      const homeEl = elements.find((e) => e.id === homeId);
      const homeModulePath = homeEl?.module ? path.join(dir, homeEl.module) : null;
      const designFile = path.join(dir, ui.design_tokens || 'DESIGN.md');

      if (!homeId) violations.push(`${id}: missing ui.home`);
      if (!homeEl || !homeModulePath || !fs.existsSync(homeModulePath)) violations.push(`${id}: missing Home module ${homeEl?.module}`);
      if (!fs.existsSync(designFile)) violations.push(`${id}: missing DESIGN.md`);

      const uiFiles = walkUiFiles(path.join(dir, 'ui'));
      let passwordInputs = 0;
      const unexpectedFiles = [];
      for (const file of uiFiles) {
        const src = fs.readFileSync(file, 'utf8');
        const matches = src.match(/<input[^>]*type\s*=\s*["']?password/gi) || [];
        if (matches.length) {
          passwordInputs += matches.length;
          const rel = path.relative(dir, file);
          if (id !== 'auth' && !TRACKED_CREDENTIAL_EXCEPTIONS.has(`${id}:${rel}`)) {
            unexpectedFiles.push(rel);
          }
        }
      }
      if (unexpectedFiles.length > 0) {
        violations.push(`${id}: unexpected password input(s) outside Auth in ${unexpectedFiles.join(', ')}`);
      }

      summary.push({
        id,
        version: manifest.version,
        home: homeEl?.module || null,
        uiFiles: uiFiles.length,
        passwordInputs,
      });
    }

    expect(summary).toHaveLength(19);
    expect(violations).toEqual([]);
  });
});
