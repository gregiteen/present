import {describe,it,expect,afterEach} from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {buildFleetSnapshot,validateFleetSnapshot,refreshFleetRules,effectiveGlobalNodes,readFleetCache,writeFleetRule,rejectLocalFleetMutation,FLEET_TAG,MACHINE_TAG} from './scoped-rule-fleet.mjs';
import {mergeGlobalRuleNodes} from './rule-source.mjs';
import {curatedRules,selectRules,ruleFingerprint} from './context-policy.mjs';
const roots=[];
const node=(slug,body,tags=[FLEET_TAG],extra={})=>({type:'memory',slug,title:slug,category:'invariants',body,status:'active',tags,...extra});
function brain(url='https://authority.example.test') {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-policy-test-'));roots.push(dir);
  fs.mkdirSync(path.join(dir,'config'));fs.writeFileSync(path.join(dir,'config','brain.json'),JSON.stringify({url}));
  return dir;
}
afterEach(()=>{for(const dir of roots.splice(0))fs.rmSync(dir,{recursive:true,force:true});});
const token=async()=>({token:'fixture-auth'});
const json=x=>new Response(JSON.stringify(x),{headers:{'content-type':'application/json'}});
describe('explicit Present-only policy projection and local overlays',()=>{
  it('exports only classified rules with minimal fields and deterministic ordering',()=>{
    const a=node('a','global policy',[FLEET_TAG,'private-tag-like-evidence'],{_filePath:'/fixture/private',source:{token:'never-export'},related:['private-memory']});
    const snapshot=buildFleetSnapshot([node('z','machine',[MACHINE_TAG]),node('x','private',[FLEET_TAG,'context:private']),node('r','repo',[FLEET_TAG],{project:'other'}),node('n','machine predicate',[FLEET_TAG],{applies_when:{nodes:['fixture']}}),a,node('f','fact',[FLEET_TAG],{category:'facts'})]);
    expect(snapshot.rules.map(n=>n.slug)).toEqual(['a']);expect(JSON.stringify(snapshot)).not.toContain('private');expect(JSON.stringify(snapshot)).not.toContain('token');
    expect(buildFleetSnapshot([a]).revision).toBe(snapshot.revision);
    expect(()=>validateFleetSnapshot({...snapshot,rules:[{...snapshot.rules[0],body:'tamper'}]})).toThrow();
    expect(()=>buildFleetSnapshot([a,a])).toThrow('Duplicate');
  });
  it('two independently configured clients receive a single canonical edit; no local vault writes',async()=>{
    const one=brain(),two=brain();let rules=[node('shared','old')],writes=0;
    const fetchImpl=async(url,options)=>{
      expect(url.origin).toBe('https://authority.example.test');expect(options.redirect).toBe('error');expect(options.headers.Authorization).toBe('Bearer fixture-auth');
      if(options.method==='PATCH'){const data=JSON.parse(options.body);if(data.expectedRevision!==buildFleetSnapshot(rules).revision)return new Response('',{status:409});writes++;rules=[node('shared',data.body)];return json({ok:true});}
      return json(buildFleetSnapshot(rules));
    };
    for(const b of [one,two])await refreshFleetRules(b,{fetchImpl,resolveToken:token,force:true});
    const old=readFleetCache(one).revision;
    await writeFleetRule(one,{slug:'shared',expectedRevision:old,body:'new'},{fetchImpl,resolveToken:token});
    await expect(writeFleetRule(two,{slug:'shared',expectedRevision:old,body:'conflict'},{fetchImpl,resolveToken:token})).rejects.toThrow('409');
    await refreshFleetRules(two,{fetchImpl,resolveToken:token,force:true});
    expect(writes).toBe(1);
    for(const b of [one,two]){
      const local=[node('machine','keep local',[MACHINE_TAG]),node('shared','stale copy',[FLEET_TAG]),node('unrelated','personal',[],{category:'facts'})];
      const observed=effectiveGlobalNodes(b,local);expect(observed.nodes.find(n=>n.slug==='shared').body).toBe('new');expect(observed.nodes.find(n=>n.slug==='machine').body).toBe('keep local');
      expect(fs.existsSync(path.join(b,'memory-vault'))).toBe(false);
      expect(()=>rejectLocalFleetMutation(b,'shared')).toThrow('authority');
      expect(()=>rejectLocalFleetMutation(b,'new',[FLEET_TAG])).toThrow('authority');
      expect(()=>rejectLocalFleetMutation(b,'machine',[MACHINE_TAG])).not.toThrow();
    }
    expect(readFleetCache(one).revision).toBe(readFleetCache(two).revision);
  });
  it('retains last confirmed snapshot offline; refuses offline mutations and mismatched authority',async()=>{
    const b=brain();const snapshot=buildFleetSnapshot([node('x','keep')]);
    await refreshFleetRules(b,{fetchImpl:async()=>json(snapshot),resolveToken:token,force:true});
    const before=readFleetCache(b);
    const offline=async()=>{throw Error('offline')};
    expect(await refreshFleetRules(b,{fetchImpl:offline,resolveToken:token,force:true})).toMatchObject({state:'stale',refreshFailed:true,revision:before.revision});
    await expect(writeFleetRule(b,{slug:'x',expectedRevision:before.revision,body:'changed'},{fetchImpl:offline,resolveToken:token})).rejects.toThrow('not confirmed');
    expect(readFleetCache(b).revision).toBe(before.revision);
    const missing=await refreshFleetRules(b,{fetchImpl:async()=>json(buildFleetSnapshot([])),resolveToken:token,force:true});
    expect(missing).toMatchObject({state:'stale',refreshFailed:true,revision:before.revision});
    const archived=await refreshFleetRules(b,{fetchImpl:async()=>json(buildFleetSnapshot([node('x','keep',[FLEET_TAG],{status:'archived'})])),resolveToken:token,force:true});
    expect(archived.state).toBe('current');expect(archived.snapshot.rules[0].status).toBe('archived');
    fs.writeFileSync(path.join(b,'config','brain.json'),JSON.stringify({url:'https://different.example.test'}));
    expect(readFleetCache(b)).toMatchObject({state:'unavailable',snapshot:null});
    expect(await refreshFleetRules(b,{fetchImpl:async()=>{throw Error('must not request');},resolveToken:async()=>({token:null}),force:true})).toMatchObject({state:'unavailable',refreshFailed:true});
  });
  it('project aliases and local curation cannot suppress an authority rule; machine stays local',async()=>{
    const b=brain();await refreshFleetRules(b,{fetchImpl:async()=>json(buildFleetSnapshot([node('same','authority')])),resolveToken:token,force:true});
    const effective=effectiveGlobalNodes(b,[node('same','local disagreement',[MACHINE_TAG]),node('unique','machine',[MACHINE_TAG])]);
    expect(effective.conflicts).toEqual(['same']);
    const merged=mergeGlobalRuleNodes([node('same','repository',[],{_layer:'project'})],effective.nodes);
    const policy={slug:'local-curation',category:'decisions',status:'active',tags:['context:policy'],body:JSON.stringify({rules:{'global:same':{enabled:false,reason:'fixture',source_hash:ruleFingerprint(merged.find(n=>n._fleetAuthority))}}})};
    const selected=selectRules(curatedRules([...merged,policy]),{projectRoot:'/fixture/repo',actions:['edit']});
    expect(selected.map(n=>n.body)).toEqual(expect.arrayContaining(['authority','repository','machine']));
  });
});
