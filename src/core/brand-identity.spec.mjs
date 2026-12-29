import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BRAND_VFS_PATH,
  DEFAULT_BRAND,
  isSafeAssetUrl,
  readBrandIdentity,
  resetBrandIdentity,
  resolveCliBrand,
  validateBrandOverride,
  writeBrandIdentity,
} from './brand-identity.mjs';

describe('Runtime SSSS brand identity override (PR-LAUNCH-02)', () => {
  let tmpRoot;
  let vaultA;
  let vaultB;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-brand-identity-'));
    vaultA = path.join(tmpRoot, 'brain-a', 'memory-vault');
    vaultB = path.join(tmpRoot, 'brain-b', 'memory-vault');
    fs.mkdirSync(vaultA, { recursive: true });
    fs.mkdirSync(vaultB, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('returns canonical Present defaults when no brand override document exists', () => {
    const res = readBrandIdentity(vaultA);
    expect(res.override).toBe(false);
    expect(res.fallback).toBe(false);
    expect(res.brand).toEqual(DEFAULT_BRAND);
  });

  it('persists a validated SSSS brand override and isolates it to the target brain', async () => {
    const saved = await writeBrandIdentity(vaultA, {
      displayName: 'Acme Memory',
      wordmark: 'acme',
      domain: 'memory.acme.example',
      cliCommand: 'acme',
      assets: { lockupDark: 'https://cdn.acme.example/lockup.svg' },
      theme: { surfaceDark: '#101014' },
    });

    expect(saved.override).toBe(true);
    expect(saved.fallback).toBe(false);
    expect(saved.brand.displayName).toBe('Acme Memory');
    expect(saved.brand.domain).toBe('memory.acme.example');
    expect(saved.brand.cliCommand).toBe('acme');
    expect(saved.brand.assets.lockupDark).toBe('https://cdn.acme.example/lockup.svg');
    expect(saved.brand.assets.markDark).toBe(DEFAULT_BRAND.assets.markDark);
    expect(saved.brand.theme.surfaceDark).toBe('#101014');

    // Stored as canonical SSSS markdown document inside vaultA only
    expect(fs.existsSync(path.join(vaultA, BRAND_VFS_PATH))).toBe(true);
    expect(fs.existsSync(path.join(vaultB, BRAND_VFS_PATH))).toBe(false);

    // Brain B remains completely isolated with default branding
    const isolated = readBrandIdentity(vaultB);
    expect(isolated.override).toBe(false);
    expect(isolated.brand).toEqual(DEFAULT_BRAND);
  });

  it('resets a brand override cleanly via SSSS archive write and restores defaults', async () => {
    await writeBrandIdentity(vaultA, { displayName: 'Tenant One', wordmark: 'tenant1' });
    expect(readBrandIdentity(vaultA).brand.displayName).toBe('Tenant One');

    const cleared = await resetBrandIdentity(vaultA);
    expect(cleared.reset).toBe(true);
    expect(cleared.override).toBe(false);
    expect(cleared.brand).toEqual(DEFAULT_BRAND);

    const after = readBrandIdentity(vaultA);
    expect(after.override).toBe(false);
    expect(after.fallback).toBe(false);
    expect(after.brand).toEqual(DEFAULT_BRAND);
  });

  it('recovers cleanly to defaults when the SSSS brand document is malformed or contains unsafe fields', () => {
    const file = path.join(vaultA, BRAND_VFS_PATH);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '---\ntype: memory\nstatus: active\nx_brand:\n  assets:\n    lockupDark: "javascript:alert(1)"\n---\ncorrupt\n', 'utf8');

    const recovered = readBrandIdentity(vaultA);
    expect(recovered.override).toBe(false);
    expect(recovered.fallback).toBe(true);
    expect(recovered.reason).toContain('assets.lockupDark');
    expect(recovered.brand).toEqual(DEFAULT_BRAND);
  });

  it('rejects unknown fields, unsafe asset URLs, invalid domains, and non-hex colors', () => {
    expect(isSafeAssetUrl('/brand/custom.svg')).toBe(true);
    expect(isSafeAssetUrl('https://example.com/logo.svg')).toBe(true);
    expect(isSafeAssetUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeAssetUrl('data:image/svg+xml,<svg/>')).toBe(false);
    expect(isSafeAssetUrl('//evil.example/logo.svg')).toBe(false);
    expect(isSafeAssetUrl('/brand/../secret')).toBe(false);
    expect(isSafeAssetUrl('http://insecure.example/logo.svg')).toBe(false);

    const bad = validateBrandOverride({
      unknownField: 'nope',
      cliCommand: 'BAD CMD!',
      domain: 'https://not-a-bare-host',
      assets: { lockupLight: 'javascript:void(0)' },
      theme: { surfaceLight: 'rgb(0,0,0)' },
    });
    expect(bad.valid).toBe(false);
    expect(bad.errors.length).toBeGreaterThanOrEqual(5);
  });

  it('resolves custom assistantName and cliCommand across SSSS overrides, invoked binary aliases, and env', async () => {
    const base = resolveCliBrand({ vaultDir: vaultA, argv1: '/usr/local/bin/present', env: {} });
    expect(base.displayName).toBe('Present');
    expect(base.assistantName).toBe('Present');
    expect(base.cliCommand).toBe('present');

    const alias = resolveCliBrand({ vaultDir: vaultA, argv1: '/usr/local/bin/prsnt', env: {} });
    expect(alias.cliCommand).toBe('prsnt');

    await writeBrandIdentity(vaultA, {
      displayName: 'Nova Workspace',
      assistantName: 'Nova',
      cliCommand: 'nova',
    });
    const custom = resolveCliBrand({ vaultDir: vaultA, argv1: '/usr/local/bin/present', env: {} });
    expect(custom.override).toBe(true);
    expect(custom.displayName).toBe('Nova Workspace');
    expect(custom.assistantName).toBe('Nova');
    expect(custom.cliCommand).toBe('nova');

    const envOverride = resolveCliBrand({ vaultDir: vaultA, argv1: '/usr/local/bin/present', env: { PRESENT_CLI_NAME: 'atlas' } });
    expect(envOverride.cliCommand).toBe('atlas');
  });
});
