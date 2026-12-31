import {it,expect,vi} from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createMemoryNode,loadNodes} from '../../core/vault.mjs';
import {writeNodeValidatedAsync} from '../../core/validated-write.mjs';
import {refreshFleetRules,writeFleetRule,readFleetCache,FLEET_TAG,MACHINE_TAG} from '../../core/scoped-rule-fleet.mjs';
const state=vi.hoisted(()=>({vault:null,review:true,scopeCalls:[]}));
vi.mock('./_shared.mjs',()=>({get VAULT_DIR(){return state.vault;},get globalBrainDir(){return path.dirname(state.vault);},resolveAllVaultsFromQuery:()=>{throw Error('Never resolve requested brain for fleet scope');}}));
vi.mock('../auth.mjs',()=>({
  requireAuth:(req,res,next)=>req.headers.authorization==='Bearer fixture-writer'||req.headers.authorization==='Bearer fixture-reader'?next():res.sendStatus(401),
  requireScope:scope=>(req,res,next)=>{state.scopeCalls.push(scope);return scope==='memory:write'&&req.headers.authorization!=='Bearer fixture-writer'?res.sendStatus(403):next();}
}));
// The real canonical SSSS writer remains active. Only the included-plan
// semantic reviewer is replaced with an explicit fixture decision.
vi.mock('../../core/rule-contradiction.mjs',async original=>({...await original(),resolveContradiction:async()=>({action:state.review?'active':'block',archives:[]})}));
it('uses the real HTTP routes and SSSS write/CAS once, and two clients refresh isolated projections',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'present-global-route-'));
  state.vault=path.join(root,'authority','memory-vault');fs.mkdirSync(state.vault,{recursive:true});
  const seed=async(slug,body,tags,extra={})=>{
    const node={...createMemoryNode({slug,title:slug,category:'invariants',content:body}),tags,...extra};
    const result=await writeNodeValidatedAsync(node,state.vault);
    expect(result.success,JSON.stringify(result)).toBe(true);
  };
  const client=(name)=>{
    const dir=path.join(root,name);fs.mkdirSync(path.join(dir,'config'),{recursive:true});
    fs.writeFileSync(path.join(dir,'config','brain.json'),JSON.stringify({url:'https://policy.example.test'}));return dir;
  };
  let server;
  try{
    await seed('policy','Retain evidence.',[FLEET_TAG]);
    await seed('machine','Machine-only evidence.',[MACHINE_TAG]);
    await seed('locked','Immutable evidence.',[FLEET_TAG],{priority:'absolute',immutable:true});
    const beforeMachine=loadNodes(state.vault).find(n=>n.slug==='machine').body;
    const {rulesRouter}=await import('./rules.mjs');const app=express();app.use(express.json());app.use(rulesRouter);
    server=createServer(app);server.listen(0,'127.0.0.1');await once(server,'listening');
    const local='http://127.0.0.1:'+server.address().port;
    const request=(url,opts)=>fetch(new URL(url.pathname+url.search,local),opts);
    const c1=client('one'),c2=client('two'),writer=async()=>({token:'fixture-writer'}),reader=async()=>({token:'fixture-reader'});
    for(const c of [c1,c2])expect((await refreshFleetRules(c,{fetchImpl:request,resolveToken:reader,force:true})).state).toBe('current');
    const old=readFleetCache(c1).revision;
    expect(readFleetCache(c1).snapshot.rules.map(n=>n.slug)).toEqual(['locked','policy']);
    const payload={slug:'policy',expectedRevision:old,body:'Retain verified evidence.'};
    await expect(writeFleetRule(c1,payload,{fetchImpl:request,resolveToken:reader})).rejects.toThrow('403');
    state.review=false;await expect(writeFleetRule(c1,payload,{fetchImpl:request,resolveToken:writer})).rejects.toThrow('409');state.review=true;
    expect(loadNodes(state.vault).find(n=>n.slug==='policy').body).toBe('Retain evidence.');
    await expect(writeFleetRule(c1,{...payload,slug:'locked'},{fetchImpl:request,resolveToken:writer})).rejects.toThrow('403');
    await expect(writeFleetRule(c1,{...payload,slug:'machine'},{fetchImpl:request,resolveToken:writer})).rejects.toThrow('404');
    expect((await writeFleetRule(c1,payload,{fetchImpl:request,resolveToken:writer})).state).toBe('current');
    await expect(writeFleetRule(c2,{...payload,body:'Stale conflict.'},{fetchImpl:request,resolveToken:writer})).rejects.toThrow('409');
    await refreshFleetRules(c2,{fetchImpl:request,resolveToken:reader,force:true});
    expect(readFleetCache(c1).revision).toBe(readFleetCache(c2).revision);
    expect(loadNodes(state.vault).find(n=>n.slug==='policy').body).toBe(payload.body);
    expect(loadNodes(state.vault).find(n=>n.slug==='machine').body).toBe(beforeMachine);
    expect(state.scopeCalls).toContain('memory:read');expect(state.scopeCalls).toContain('memory:write');
    expect(fs.existsSync(path.join(c1,'memory-vault'))).toBe(false);
    expect(fs.existsSync(path.join(c2,'memory-vault'))).toBe(false);
  } finally {if(server){server.closeAllConnections?.();await new Promise(r=>server.close(r));}fs.rmSync(root,{recursive:true,force:true});}
},30000);
