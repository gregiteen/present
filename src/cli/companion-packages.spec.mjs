import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { COMPANION_BRAIN_PACKAGES, discoverBrainConsumers } from '../core/brain-updates.mjs';
import { readSourcePackage, consumerState } from './release.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const EXPECTED_BINS = [
  'present',
  'prsnt',
  'present-cli',
  'total-recall',
  'total-recall-memory',
  'total-recall-server-release',
];

describe('companion brain packages', () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

  it('tracks present-cli and @gregiteen/present with synchronized version and exact brain pin', () => {
    expect(COMPANION_BRAIN_PACKAGES).toEqual(['present-cli', '@gregiteen/present']);

    for (const pkgName of COMPANION_BRAIN_PACKAGES) {
      const found = readSourcePackage(ROOT, pkgName);
      expect(found, `${pkgName} should resolve via readSourcePackage`).not.toBeNull();
      expect(found.pkgJson.version).toBe(rootPkg.version);
      expect(found.pkgJson.dependencies?.['total-recall-brain']).toBe(rootPkg.version);
      expect(found.pkgJson.exports?.['.']).toBe('./index.mjs');
      expect(found.pkgJson.exports?.['./memory']).toBe('./memory.mjs');

      for (const binName of EXPECTED_BINS) {
        const rel = found.pkgJson.bin?.[binName];
        expect(rel, `${pkgName} bin.${binName}`).toBeTruthy();
        expect(fs.existsSync(path.join(found.dir, rel))).toBe(true);
      }
      expect(fs.existsSync(path.join(found.dir, 'index.mjs'))).toBe(true);
      expect(fs.existsSync(path.join(found.dir, 'memory.mjs'))).toBe(true);
    }

    const scoped = readSourcePackage(ROOT, '@gregiteen/present');
    expect(scoped.pkgJson.publishConfig?.access).toBe('public');
  });

  it('excludes companion package source directories from consumer discovery and verification', () => {
    const consumers = discoverBrainConsumers([ROOT]);
    const names = consumers.map((c) => c.pkg?.name);
    for (const pkgName of COMPANION_BRAIN_PACKAGES) {
      expect(names).not.toContain(pkgName);
      const found = readSourcePackage(ROOT, pkgName);
      const state = consumerState(found.dir, 'total-recall-brain', rootPkg.version);
      expect(state.declared).toBeNull();
      expect(state.reason).toBe('companion-source');
    }
  });
});
