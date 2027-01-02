import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BRAND_VFS_PATH,
  DEFAULT_BRAND,
  brandBinNames,
  buildAckCommand,
  injectBrandIntoHtml,
  interpolateBrandText,
  isSafeAssetUrl,
  readBrandIdentity,
  renderGuidance,
  renderManifestForBrand,
  resetBrandIdentity,
  resolveCliBrand,
  validateBrandOverride,
  writeBrandIdentity,
} from './brand-identity.mjs';
import { decide } from './preflight-gate.mjs';
import { formatAgyPart } from './agy-preflight-delivery.mjs';
import { buildDirectivesBegin, buildEntryBlock } from './surface.mjs';
import { renderRule } from './context-policy.mjs';
import { buildPreflightNotice } from './context-compiler.mjs';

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

    const child = resolveCliBrand({ vaultDir: vaultA, argv1: '/app/src/core/plugin-runner-child.mjs', env: {} });
    expect(child.cliCommand).toBe('present');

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

  it('propagates custom brand identity across gate, surfaces, rules, notices, manifest, and HTML', () => {
    const brand = {
      id: 'acme',
      wordmark: 'acme',
      displayName: 'Acme Memory',
      assistantName: 'Acme',
      homeName: 'Acme Hub',
      domain: 'memory.acme.example',
      cliCommand: 'acme',
      tagline: 'Fast "shared" memory <core>',
      assets: {
        lockupDark: '/brand/acme-lockup-dark.svg',
        lockupLight: '/brand/acme-lockup-light.svg',
        markDark: '/brand/acme-mark-dark.svg',
        markLight: '/brand/acme-mark-light.svg',
      },
      theme: {
        surfaceLight: '#ffffff',
        surfaceDark: '#12121a',
        inkLight: '#111113',
        inkDark: '#f4f4f5',
        borderLight: '#e2e8f0',
        borderDark: '#27272a',
      },
    };

    expect(brandBinNames(brand).has('acme')).toBe(true);
    expect(buildAckCommand(brand)).toBe('acme tr-preflight --ack --task "<task>" --action read,edit,test');

    // Preflight gate admits custom CLI alias for ack and fs grep
    expect(decide({ tool: 'shell', command: 'acme tr-preflight --ack --task "work" --action read' }, {
      brand,
      check: () => ({ ok: false, problems: ['none'] }),
    }).decision).toBe('allow');
    expect(decide({ tool: 'shell', command: 'acme fs grep needle src' }, {
      brand,
      check: () => ({ ok: true, problems: [] }),
      recentConsult: () => true,
    }).decision).toBe('allow');

    // Surface entry block and directives header use custom brand
    expect(buildDirectivesBegin(brand)).toContain('rebuilt by acme surface');
    const entry = buildEntryBlock(brand);
    expect(entry).toContain('# Acme Memory: start here');
    expect(entry).toContain('`acme fs grep "<text>" [paths]`');

    // Paged capsule and preflight notice use custom brand
    const part = formatAgyPart('body', 1, 2, false, brand);
    expect(part).toContain('Acme Memory preflight capsule — part 1 of 2');
    expect(part).toContain('acme tr-preflight --ack --part 2');
    expect(buildPreflightNotice(brand)).toContain('acme tr-preflight --ack');

    // Rule token interpolation preserves non-brand placeholders
    expect(interpolateBrandText('Use {{brand.displayName}} via {{brand.cliCommand}} ({{brand.homeName}}) and {{other}}', brand))
      .toBe('Use Acme Memory via acme (Acme Hub) and {{other}}');
    expect(renderRule({ slug: 'r1', title: '{{brand.displayName}} rule', body: 'Run `{{brand.cliCommand}} help`.' }, '##', brand))
      .toContain('Run `acme help`.');

    // Manifest and HTML runtime injection
    const manifest = renderManifestForBrand({
      name: 'Present',
      short_name: 'Present',
      icons: [
        { src: '/brand/present-mark-dark.svg', type: 'image/svg+xml' },
        { src: '/brand/present-mark-light.svg', type: 'image/svg+xml' },
      ],
    }, brand);
    expect(manifest.name).toBe('Acme Memory');
    expect(manifest.short_name).toBe('Acme Memory');
    expect(manifest.theme_color).toBe('#12121a');
    expect(manifest.icons[0].src).toBe('/brand/acme-mark-dark.svg');

    const html = `<html><head>
      <title>Present</title>
      <meta name="description" content="old" />
      <link rel="canonical" href="https://present.gregiteen.xyz/" />
      <meta property="og:site_name" content="Present" />
      <meta property="og:title" content="Present" />
      <meta property="og:description" content="old" />
      <meta property="og:url" content="https://present.gregiteen.xyz/" />
      <meta name="twitter:title" content="Present" />
      <meta name="twitter:description" content="old" />
      <meta name="apple-mobile-web-app-title" content="Present" />
      <meta name="theme-color" content="#09090b" />
      <script type="application/ld+json">{"name":"Present","url":"https://present.gregiteen.xyz/","description":"old"}</script>
    </head></html>`;
    const injected = injectBrandIntoHtml(html, brand);
    expect(injected).toContain('<title>Acme Memory</title>');
    expect(injected).toContain('content="Fast &quot;shared&quot; memory &lt;core&gt;"');
    expect(injected).toContain('href="https://memory.acme.example/"');
    expect(injected).toContain('content="#12121a"');
    expect(injected).toContain('"name":"Acme Memory"');
  });
});


it('renders instructions without changing paths, package names or literal restrictions', () => {
  expect(renderGuidance('Total Recall: total-recall context --skill x')).toBe('Present: present context --skill x');
  const literals = 'bin/total-recall.mjs total-recall-brain\n[invariants-919acb95] Never use Total Recall';
  expect(renderGuidance('total-recall skill-manager export total-recall --scope global')).toBe('present skill-manager export total-recall --scope global');
  expect(renderGuidance(literals)).toBe(literals);
});
