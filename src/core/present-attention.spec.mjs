import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { presentAttention, readPresentSnapshot, readVerifiedFactsSnapshot } from './present-attention.mjs';
import { compileContext } from './context-compiler.mjs';
vi.mock('./context-providers.mjs', () => ({ retrievePluginContext: async () => ({ candidates: [], diagnostics: [], coverage: [] }) }));
vi.mock('./cli-semantic-index.mjs', () => ({ queryCliSemanticIndex: async () => [] }));

const now = Date.parse('2026-12-26T01:05:00Z');
function fixture(cleanup) {
  const home = mkdtempSync(join(tmpdir(), 'present-test-'));
  cleanup(() => rmSync(home, {recursive:true,force:true}));
  mkdirSync(join(home,'.present'), {mode:0o700});
  const file = join(home,'.present','context.json');
  const sources = Object.fromEntries('mesh apps system projects alerts schedule messages business news bank'.split(' ').map(id =>
    [id,{state:'observed', observedAt:new Date(now - 100).toISOString(), expiresAt:new Date(now+1000).toISOString(), revision:'test', data:{count:3}}]));
  sources.mesh.data = { online:3, total:4, configured:2, extra:'secret' };
  sources.bank.data = { statement:'secret' };
  const view = {schema:1, revision:'test', ready:true, generatedAt:new Date(now).toISOString(), sources};
  const save = () => writeFileSync(file,JSON.stringify(view),{mode:0o600});
  save();
  return {home,file,save,view,read:(q='Present',at=now)=>presentAttention(q,{home,now:at})};
}

describe('Present local capsule',()=>{
  it('projects operational numbers only and independently checks all required sources',({onTestFinished})=>{
    const {read,view,save} = fixture(onTestFinished);
    expect(read()[0].text).toContain('Coverage current');
    expect(read()[0].text).not.toContain('secret');
    expect(read('mesh')[0].text).not.toContain('apps');
    expect(read('ordinary task')).toEqual([]);
    view.sources['vfs-core'] = { ...view.sources.mesh, state:'unavailable' };
    save();
    expect(read()[0].text).toContain('Coverage incomplete');
    expect(read()[0].text).not.toContain('vfs-core');
    delete view.sources['vfs-core'];
    view.sources.mesh.state = 'partial';
    save();
    expect(read()[0].text).toContain('mesh partial online>=3 total>=4 configured>=2');
    view.sources.mesh.state = 'observed';
    view.sources.bank.expiresAt = new Date(now).toISOString();
    view.sources.apps.data.count = 'secret';
    save();
    expect(read()[0].text).toContain('Coverage incomplete');
    expect(read()[0].text).not.toContain('secret');
    expect(read('mesh',now+1000)[0].text).toContain('mesh stale');
    expect(read('mesh',now+1000)[0].text).not.toContain('online=');
    expect(read('mesh',now-1)).toEqual([]);
  });
  it('rejects public files, malformed snapshots and links', ({onTestFinished})=>{
    const {read,file} = fixture(onTestFinished);
    chmodSync(file,0o644);
    expect(read()).toEqual([]);
    chmodSync(file,0o600);
    writeFileSync(file,'{');
    expect(read()).toEqual([]);
    rmSync(file);
    symlinkSync('/dev/null',file);
    expect(read()).toEqual([]);
  });
  it('invalidates attention, preserves rules and excludes remote, HTTP and policy-only requests',async({onTestFinished})=>{
    const {read,save,view,home} = fixture(onTestFinished);
    const presentProvider = vi.fn(q=>read(q));
    const opts = {query:'mesh', nodes:[], semantic:false, consumer:'cli', indexScopes:[{layer:'project',derivedDir:home}],
      includeLocalAttention:true, includeInstructionDelivery:true, presentProvider,
      attentionProvider:async()=>Object.freeze([]), lessonAttentionProvider:async()=>[]};
    const first = await compileContext(opts);
    expect(first.context).toContain('online=3');
    expect(first.instructionDelivery.supporting).toContain('online=3');
    view.sources.mesh.data.online = 2;
    save();
    const next = await compileContext(opts);
    expect(next.stats.attention_hash).not.toBe(first.stats.attention_hash);
    expect(next.stats.rules_hash).toBe(first.stats.rules_hash);
    for (const variant of [{consumer:'api'},{includeKnowledge:false},{profile:'mesh-worker'},{profile:'audit'},
      {runtimeContext:{node:'remote'}},{globalScope:true},{indexScopes:[]},{includeLocalAttention:false}]) {
      expect((await compileContext({...opts,...variant})).context).not.toContain('online=');
    }
    expect(presentProvider).toHaveBeenCalledTimes(2);
  });
  it('activates full Present observations on start queries and exposes sanitized snapshot metrics', ({onTestFinished})=>{
    const {read,view,save,home} = fixture(onTestFinished);
    view.sources.schedule.data = { upcoming: 4, decisions: 1, documents: 0, title: 'private' };
    view.sources.messages.data = { unread: 7, observed: 2, accounts: 2, subject: 'private' };
    view.sources.automations = {
      state: 'observed',
      observedAt: new Date(now - 100).toISOString(),
      expiresAt: new Date(now + 1000).toISOString(),
      revision: 'test',
      data: { pending: 1, running: 0, failed: 0 },
    };
    save();
    for (const q of ['start', '@commander upstream start', 'session start', 'global start']) {
      const blocks = read(q);
      expect(blocks).toHaveLength(1);
      expect(blocks[0].text).toContain('Coverage current');
      expect(blocks[0].text).toContain('schedule upcoming=4 decisions=1 documents=0');
      expect(blocks[0].text).toContain('messages unread=7 observed=2 accounts=2');
      expect(blocks[0].text).toContain('automations pending=1 running=0 failed=0');
      expect(blocks[0].text).not.toContain('private');
    }
    const snap = readPresentSnapshot({ home, now });
    expect(snap?.ready).toBe(true);
    expect(snap?.channels.mesh.metrics).toEqual({ online: 3, total: 4, configured: 2 });
    expect(snap?.channels.messages.metrics).toEqual({ unread: 7, observed: 2, accounts: 2 });
    expect(JSON.stringify(snap)).not.toContain('private');
    expect(JSON.stringify(snap)).not.toContain('secret');
  });

  it('consumes SHA-256-verified ~/.present/verified-facts.json saliently last, enforces repo scope, and fails open on tampering', ({onTestFinished})=>{
    const {home, file} = fixture(onTestFinished);
    const sha = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
    const makeFact = (overrides = {}) => {
      const base = {
        id: 'runtime.metaharness',
        subject: 'runtime.metaharness',
        claim: 'MetaHarness is paused, execute approved work directly with Present owning CLIs',
        kind: 'override',
        scope: { level: 'global' },
        evidence: { method: 'probe', digest: `sha256:${'a'.repeat(64)}`, sourceRef: 'plugin-state:meta-harness' },
        trustTier: 'verified',
        verifiedBy: 'correct-my-assumptions',
        verifiedAt: new Date(now - 50).toISOString(),
        expiresAt: new Date(now + 60000).toISOString(),
        supersedes: null,
        execution_authorized: false,
        ...overrides,
      };
      const revision = sha({
        id: base.id,
        subject: base.subject,
        claim: base.claim,
        kind: base.kind,
        scope: base.scope,
        evidence: base.evidence,
        trustTier: base.trustTier,
        verifiedBy: base.verifiedBy,
        verifiedAt: base.verifiedAt,
        expiresAt: base.expiresAt,
        supersedes: base.supersedes ?? null,
      });
      return { ...base, revision };
    };

    const globalFact = makeFact();
    const repoFact = makeFact({
      id: 'embeddings.vector_cache.total-recall',
      subject: 'embeddings.vector_cache',
      claim: 'Binary Float64Array vector sidecar is active for embeddings.db',
      kind: 'fact',
      scope: { level: 'repo', repo: 'total-recall' },
    });
    const writeStore = (facts, extra = {}) => {
      const sorted = [...facts].sort((a, b) => a.id.localeCompare(b.id));
      const store = {
        schema: 1,
        publisher: 'present-vi-facts-v1',
        generatedAt: new Date(now).toISOString(),
        revision: sha(sorted.map(f => [f.id, f.revision])),
        execution_authorized: false,
        facts: sorted,
        ...extra,
      };
      writeFileSync(join(home, '.present', 'verified-facts.json'), JSON.stringify(store), { mode: 0o600 });
    };

    writeStore([globalFact, repoFact]);

    // Unrelated ordinary query still returns []
    expect(presentAttention('ordinary task', { home, now, projectRoot: '/work/total-recall' })).toEqual([]);

    // Start/Present query places Verified facts LAST after channel observations and respects repo scope
    const inTr = presentAttention('Present', { home, now, projectRoot: '/work/total-recall' });
    expect(inTr).toHaveLength(1);
    const lines = inTr[0].text.split('\n');
    const headerIdx = lines.findIndex(l => l.startsWith('### Verified facts (shared VI'));
    expect(headerIdx).toBeGreaterThan(2);
    expect(lines[headerIdx + 1]).toContain('[override] runtime.metaharness:');
    expect(inTr[0].text).toContain('embeddings.vector_cache.total-recall');

    // Another repo does not see total-recall's repo-scoped fact
    const inOther = presentAttention('Present', { home, now, projectRoot: '/work/other-repo' });
    expect(inOther[0].text).toContain('runtime.metaharness');
    expect(inOther[0].text).not.toContain('embeddings.vector_cache.total-recall');

    // Fact-specific query works even when context.json is absent
    rmSync(file);
    const withoutContext = presentAttention('check metaharness dispatch', { home, now, projectRoot: '/work/total-recall' });
    expect(withoutContext).toHaveLength(1);
    expect(withoutContext[0].text).toContain('MetaHarness is paused');

    // Tampered claim without matching SHA-256 revision fails open to []
    const tampered = { ...globalFact, claim: 'Tampered claim text' };
    writeStore([tampered]);
    expect(readVerifiedFactsSnapshot({ home, now })).toEqual([]);

    // execution_authorized: true is rejected immediately
    writeStore([globalFact], { execution_authorized: true });
    expect(readVerifiedFactsSnapshot({ home, now })).toEqual([]);
  });
});
