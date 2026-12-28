import { describe, it, expect, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  discoverModelAPlugins,
  loadOfficialCatalog,
  parsePinnedGithubSource,
  searchCommunityPlugins,
  signOfficialCatalog,
  verifyOfficialCatalog,
} from './official-catalog.mjs';
import { DEFAULT_PLUGIN_IDS } from './default-plugins.mjs';

describe('Model A signed official catalog & community discovery (PR-STORE-01)', () => {
  it('loads and verifies the bundled official-catalog.json completely offline with Ed25519', () => {
    const res = loadOfficialCatalog();
    expect(res.ok, res.error).toBe(true);
    expect(res.verified).toBe(true);
    expect(res.plugins.length).toBe(DEFAULT_PLUGIN_IDS.length);
    for (const id of DEFAULT_PLUGIN_IDS) {
      const entry = res.plugins.find((p) => p.id === id);
      expect(entry, id).toBeTruthy();
      expect(entry.verified).toBe(true);
      expect(entry.source).toBe('official');
      expect(entry).not.toHaveProperty('stars');
      expect(entry).not.toHaveProperty('rating');
      expect(entry).not.toHaveProperty('downloads');
    }
  });

  it('rejects a tampered or unsigned official catalog fail-closed', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const signed = signOfficialCatalog({
      schema: 1,
      publisher: 'iiiii',
      updatedAt: '2026-12-28T00:00:00.000Z',
      plugins: [{ id: 'demo', name: 'Demo', version: '1.0.0', description: 'Safe' }],
    }, privateKey);

    expect(verifyOfficialCatalog(signed, { publicKey })).toEqual({ valid: true, error: null });

    const tampered = {
      ...signed,
      plugins: [{ id: 'demo', name: 'Demo', version: '1.0.0', description: 'Injected!' }],
    };
    expect(verifyOfficialCatalog(tampered, { publicKey }).valid).toBe(false);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-cat-tamper-'));
    try {
      const f = path.join(tmp, 'official-catalog.json');
      fs.writeFileSync(f, JSON.stringify(tampered), 'utf8');
      const loaded = loadOfficialCatalog({ catalogPath: f, publicKey });
      expect(loaded.ok).toBe(false);
      expect(loaded.verified).toBe(false);
      expect(loaded.plugins).toEqual([]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('queries GitHub topic:present-plugin directly and strips all social-proof counters', async () => {
    const fetchImpl = vi.fn(async (url) => {
      expect(String(url)).toContain('topic%3Apresent-plugin');
      return Response.json({
        items: [
          {
            name: 'tr-plugin-notes',
            full_name: 'alice/tr-plugin-notes',
            description: 'Community notes plugin',
            html_url: 'https://github.com/alice/tr-plugin-notes',
            default_branch: 'main',
            updated_at: '2026-12-27T00:00:00Z',
            topics: ['present-plugin', 'notes'],
            stargazers_count: 9999,
            forks_count: 123,
            watchers_count: 456,
            score: 100.0,
          },
        ],
      });
    });

    const res = await searchCommunityPlugins({ query: 'notes', fetchImpl });
    expect(res.ok).toBe(true);
    expect(res.offline).toBe(false);
    expect(res.plugins).toHaveLength(1);
    const [p] = res.plugins;
    expect(p).toMatchObject({
      id: 'notes',
      fullName: 'alice/tr-plugin-notes',
      source: 'community',
      verified: false,
    });
    expect(p).not.toHaveProperty('stargazers_count');
    expect(p).not.toHaveProperty('forks_count');
    expect(p).not.toHaveProperty('watchers_count');
    expect(p).not.toHaveProperty('score');
  });

  it('degrades cleanly offline without blocking verified official catalog discovery', async () => {
    const fetchImpl = vi.fn(async () => { throw new Error('ENETUNREACH'); });
    const res = await discoverModelAPlugins({ query: 'auth', fetchImpl });
    expect(res.officialVerified).toBe(true);
    expect(res.official.some((p) => p.id === 'auth')).toBe(true);
    expect(res.community).toEqual([]);
    expect(res.communityOffline).toBe(true);
  });

  it('enforces exact 40-char commit SHA pinning for github: community sources', () => {
    const sha = 'a'.repeat(40);
    expect(parsePinnedGithubSource(`github:alice/tr-plugin-notes@${sha}`)).toEqual({
      ok: true,
      owner: 'alice',
      repo: 'tr-plugin-notes',
      commit: sha,
      url: 'https://github.com/alice/tr-plugin-notes.git',
      ref: `github:alice/tr-plugin-notes@${sha}`,
    });
    expect(parsePinnedGithubSource('github:alice/tr-plugin-notes')).toMatchObject({
      ok: false,
      error: expect.stringMatching(/40-character commit SHA/i),
    });
    expect(parsePinnedGithubSource('github:alice/tr-plugin-notes@short')).toMatchObject({
      ok: false,
    });
    expect(parsePinnedGithubSource('peer:host/demo')).toBeNull();
  });
});
