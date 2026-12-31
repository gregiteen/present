/**
 * A read-only, authenticated Present rule projection, not a replicated memory vault.
 * Only explicitly classified fleet rules are exported; the configured global
 * brain connection is the sole authority. The cache is derived and local-only.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const FLEET_TAG = 'context:present-global';
export const MACHINE_TAG = 'context:machine';
const RULES = new Set(['invariants', 'preferences', 'anti-patterns']);
const FIELDS = ['slug','category','title','body','status','priority','importance','immutable','modality','tags','routes_to_skills','expires_at','superseded_by','applies_when','x_applies_when'];
const API = '/api/rules/present-global';
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_RULES = 2000;
const STALE_MS = 5 * 60 * 1000;
const SHA = /^[a-f0-9]{64}$/;
const SLUG = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/;
const hash = x => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const cachePath = brainDir => path.join(brainDir, 'memory-derived', 'present-global-rules.json');

export function isFleetRule(node) {
  const tags = node?.tags;
  return RULES.has(node?.category) && Array.isArray(tags) && tags.includes(FLEET_TAG)
    && !tags.includes(MACHINE_TAG) && !tags.some(t=>t==='private'||t==='context:private'||t==='visibility:private') && !node.project
    && !node.applies_when?.nodes?.length && !node.x_applies_when?.nodes?.length;
}
export function authoritySetting(brainDir) {
  if (!brainDir) return {mode:'local',origin:null};
  let config;
  try { config=JSON.parse(fs.readFileSync(path.join(brainDir,'config','brain.json'),'utf8')); }
  catch(error){return {mode:error.code==='ENOENT'?'local':'invalid',origin:null};}
  if(!config || typeof config!=='object' || Array.isArray(config))return {mode:'invalid',origin:null};
  if (!config.url) return {mode:'local',origin:null};
  try {
    const u=new URL(config.url);
    if (!['http:','https:'].includes(u.protocol)||u.username||u.password||!['','/'].includes(u.pathname)||u.search||u.hash)return {mode:'invalid',origin:null};
    if (['127.0.0.1','localhost','[::1]'].includes(u.hostname))return {mode:'local',origin:null};
    // Plain HTTP is permitted only on the encrypted Tailscale CGNAT mesh.
    if(u.protocol==='http:'&&!/^100\.(?:6[4-9]|[78]\d|9\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(u.hostname))return {mode:'invalid',origin:null};
    return {mode:'remote',origin:u.origin};
  }catch{return {mode:'invalid',origin:null};}
}
export const authorityOrigin=brainDir=>authoritySetting(brainDir).origin;

function project(node) {
  const out = {};
  for (const key of FIELDS) if (node[key] !== undefined) out[key] = node[key];
  out.body = String(node.body ?? node.content ?? '');
  // Only portable applicability metadata, not arbitrary personal tags.
  out.tags = node.tags.filter(t=>typeof t==='string' && (t===FLEET_TAG || t==='context:universal' || t==='context:shared' || /^context:(?:action:[a-z]+|read|edit|test)$/.test(t)));
  for(const key of ['applies_when','x_applies_when']) if(out[key]) out[key]=Object.fromEntries(['harnesses','environments','plugins_active','plugins_any'].filter(k=>Array.isArray(out[key][k])).map(k=>[k,out[key][k]]));
  return out;
}
function assertNode(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node) || Object.keys(node).some(key=>!FIELDS.includes(key))
      || !SLUG.test(node.slug || '') || !isFleetRule(node)
      || !['active','archived','deprecated','superseded','draft','candidate'].includes(node.status)
      || typeof node.body !== 'string' || !node.body.trim() || node.body.length > 100_000
      || typeof node.title !== 'string' || node.title.length > 1000
      || node.tags.some(tag=>typeof tag !== 'string' || tag.length > 200)
      || (node.routes_to_skills !== undefined && (!Array.isArray(node.routes_to_skills) || node.routes_to_skills.some(id=>typeof id!=='string'))))
    throw Error('Invalid Present-global rule projection');
}
export function buildFleetSnapshot(nodes) {
  const rules = nodes.filter(isFleetRule).map(project).sort((a,b)=>a.slug.localeCompare(b.slug,'en'));
  const snapshot = { schemaVersion:1, scope:'present-global', revision:hash(rules), rules };
  validateFleetSnapshot(snapshot);
  return snapshot;
}
export function validateFleetSnapshot(snapshot) {
  if (!snapshot || Object.keys(snapshot).sort().join(',')!=='revision,rules,schemaVersion,scope' || snapshot.schemaVersion!==1 || snapshot.scope!=='present-global'
      || !SHA.test(snapshot.revision || '') || !Array.isArray(snapshot.rules) || snapshot.rules.length>MAX_RULES
      || Buffer.byteLength(JSON.stringify(snapshot))>MAX_BYTES || hash(snapshot.rules)!==snapshot.revision)
    throw Error('Invalid Present-global snapshot');
  const seen=new Set();
  for (const node of snapshot.rules) { assertNode(node); if(seen.has(node.slug))throw Error('Duplicate Present-global rule slug'); seen.add(node.slug); }
  return snapshot;
}

export function readFleetCache(brainDir,{now=Date.now()}={}) {
  const setting=authoritySetting(brainDir),origin=setting.origin;
  if (!origin) return {state:setting.mode==='local'?'not-configured':'unavailable',snapshot:null};
  try {
    const p=cachePath(brainDir), st=fs.lstatSync(p);
    if (!st.isFile() || st.size>MAX_BYTES+4096 || (st.mode&0o077)!==0 || (typeof process.getuid==='function' && st.uid!==process.getuid())) throw Error('Unsafe cache');
    const value=JSON.parse(fs.readFileSync(p,'utf8'));
    if (value.origin!==origin || !Number.isFinite(value.observedAt) || value.observedAt>now+1000) throw Error('Cache authority changed');
    const snapshot=validateFleetSnapshot(value.snapshot);
    return {state:now-value.observedAt>STALE_MS?'stale':'current',snapshot,observedAt:value.observedAt,revision:snapshot.revision};
  } catch { return {state:'unavailable',snapshot:null}; }
}
function writeCache(brainDir,value) {
  const p=cachePath(brainDir), dir=path.dirname(p);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  if (!fs.lstatSync(dir).isDirectory() || fs.lstatSync(dir).isSymbolicLink()) throw Error('Unsafe derived directory');
  const tmp=p+'.'+crypto.randomUUID()+'.tmp';
  try { fs.writeFileSync(tmp,JSON.stringify(value),{mode:0o600,flag:'wx'}); fs.renameSync(tmp,p); }
  finally { fs.rmSync(tmp,{force:true}); }
}
/** No credentials in cache, reports or diagnostics; no redirects, fallback hosts or uploads. */
export async function refreshFleetRules(brainDir,{fetchImpl=fetch,resolveToken,now=Date.now,force=false}={}) {
  const current=readFleetCache(brainDir,{now:now()});
  const origin=authorityOrigin(brainDir);
  if (!origin || (!force && current.state==='current')) return current;
  try {
    const resolver=resolveToken || (await import('./connection-token.mjs')).resolveConnectionToken;
    const {token}=await resolver({url:origin,legacyBrainJson:[path.join(brainDir,'config','brain.json')]});
    if (!token) throw Error('No existing authority credential');
    const res=await fetchImpl(new URL(API,origin),{headers:{Authorization:'Bearer '+token,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(5000)});
    if(!res.ok) throw Error('Authority unavailable');
    const reader=res.body.getReader(); const chunks=[]; let size=0;
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>MAX_BYTES){await reader.cancel();throw Error('Oversized policy snapshot');}chunks.push(Buffer.from(value));}
    const snapshot=validateFleetSnapshot(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    // A parse/read fault or partial response may not silently remove a
    // previously known restriction. The authority archives it explicitly.
    const ids=new Set(snapshot.rules.map(n=>n.slug));
    if(current.snapshot?.rules.some(n=>n.status==='active'&&!ids.has(n.slug))) throw Error('Missing active policy without retirement');
    writeCache(brainDir,{origin,observedAt:now(),snapshot});
    return readFleetCache(brainDir,{now:now()});
  }catch{ return {...current,state:current.snapshot?'stale':'unavailable',refreshFailed:true}; }
}
export function effectiveGlobalNodes(brainDir,nodes,{now=Date.now()}={}) {
  const cache=readFleetCache(brainDir,{now});
  if (!cache.snapshot) return {nodes:cache.state==='not-configured'?nodes.map(n=>isFleetRule(n)?{...n,_fleetAuthority:true}:n):nodes,cache,conflicts:[]};
  const shared=new Map(cache.snapshot.rules.map(n=>[n.slug,n]));
  // Never merge memories or write remote rules into a local vault. Retain local
  // data on disk. A remote rule is authoritative for its explicit global ID.
  const conflicts=nodes.filter(n=>RULES.has(n.category)&&(shared.has(n.slug)&&!isFleetRule(n)||isFleetRule(n)&&!shared.has(n.slug))).map(n=>n.slug).sort();
  // An unmatched pre-existing classified local rule is not silently erased
  // on first sync. Flag it for explicit authority migration.
  const local=nodes.filter(n=>!(RULES.has(n.category)&&shared.has(n.slug)));
  const fleet=cache.snapshot.rules.map(n=>({...n,_fleetAuthority:true,_fleetRevision:cache.revision}));
  return {nodes:[...local,...fleet],cache,conflicts};
}
export function fleetStatus(result) {
  const cache=result?.cache || result;
  return {state:cache?.state||'unavailable',revision:cache?.revision||null,observedAt:cache?.observedAt||null,ruleCount:cache?.snapshot?.rules.length||0,conflicts:result?.conflicts||[],refreshFailed:cache?.refreshFailed===true};
}

/** One addressed mutation, no retries or local rule writes. Authority runs the owner review/CAS. */
export async function writeFleetRule(brainDir,{slug,expectedRevision,body},{fetchImpl=fetch,resolveToken,now=Date.now}={}) {
  if(!SLUG.test(slug||'') || !SHA.test(expectedRevision||'') || typeof body!=='string' || !body.trim() || body.length>100000) throw Error('Invalid scoped rule edit');
  const origin=authorityOrigin(brainDir);
  if(!origin) throw Error('No remote Present authority; use the canonical local owner CLI');
  const resolver=resolveToken || (await import('./connection-token.mjs')).resolveConnectionToken;
  const {token}=await resolver({url:origin,legacyBrainJson:[path.join(brainDir,'config','brain.json')]});
  if(!token) throw Error('No existing authority credential; no local rule changed');
  let res;
  try { res=await fetchImpl(new URL(API+'/'+encodeURIComponent(slug),origin),{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({expectedRevision,body}),redirect:'error',signal:AbortSignal.timeout(60000)}); }
  catch{ throw Error('Authority request not confirmed; refresh and inspect before another edit. No local rule changed.'); }
  if(!res.ok) throw Error('Authority rejected or did not confirm edit (HTTP '+res.status+'); refresh and inspect before another edit');
  // A fresh independent authority read verifies the canonical result. Never
  // retry the mutation based on a transport or cache failure.
  const result=await refreshFleetRules(brainDir,{fetchImpl,resolveToken,now,force:true});
  if(result.state!=='current' || result.refreshFailed || !result.snapshot?.rules.some(n=>n.slug===slug&&n.body===body)) throw Error('Authority edit response received, but canonical readback is unconfirmed; refresh before retrying');
  return fleetStatus(result);
}

/** A thin client never mutates a classified authority rule in its local vault. */
export function rejectLocalFleetMutation(brainDir,slug,tags=[]) {
  if(authoritySetting(brainDir).mode==='local') return;
  const cached=readFleetCache(brainDir);
  if(tags.includes(FLEET_TAG)||cached.snapshot?.rules.some(n=>n.slug===slug)) throw Error('Present-global rule belongs to the configured authority. Use present rules fleet edit with a current revision, or the canonical Cloud owner for creation/retirement. No local rule changed.');
}
