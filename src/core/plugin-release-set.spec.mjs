import { test } from 'vitest';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createHash} from 'node:crypto';import {manifestSha256,verifyReleaseArtifact,createPluginLoadWitness,deploymentIdentity,createStageAdmission,assertStageAcceptance} from './plugin-release-set.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'plugin-set-proof-')));t.onTestFinished(()=>fs.rmSync(root,{recursive:true,force:true}));
 const manifest={schema:'present.plugin-set-release/v1',core:{version:'1.2.3',revision:'a'.repeat(40),sourceSha256:'b'.repeat(64)},plugins:[]};
 const id='fixture-plugin',router='router.mjs',home='ui/home.js',src={'plugin.json':JSON.stringify({id,runtime:{routers:[router]},ui:{home:'main',elements:[{id:'main',module:home}]}}),[router]:'export default function middleware() {}',[home]:'export const fixture=true;'};
 const files=Object.entries(src).map(([path,content])=>({path,sha256:sha(content),bytes:Buffer.byteLength(content)}));
 manifest.plugins.push({id,revision:'c'.repeat(40),files,routers:[router],home});
 const expectedSha256=manifestSha256(manifest),canonicalPluginsDir=path.join(root,'plugins'),overlayRoot=path.join(root,'.release-'+expectedSha256+'-plugins');fs.mkdirSync(canonicalPluginsDir);fs.mkdirSync(overlayRoot,{mode:0o700});const dir=path.join(overlayRoot,id);fs.mkdirSync(path.join(dir,'ui'),{recursive:true});for(const [f,v] of Object.entries(src))fs.writeFileSync(path.join(dir,f),v);
 return {manifest,expectedSha256,canonicalPluginsDir,overlayRoot,coreIdentity:manifest.core,dir,router,id,home};
}
test('exact artifact and runtime import witness distinguish same-version plugin release',async t=>{
 const x=fixture(t),v=verifyReleaseArtifact(x),w=createPluginLoadWitness(v);assert.equal(deploymentIdentity({name:'fixture',version:'1.2.3',witness:w}).status,'staging');const module=await import('file://'+path.join(x.dir,x.router));w.observeRouter({id:x.id,relative:x.router,actualFile:path.join(x.dir,x.router),middleware:module.default});const ready=deploymentIdentity({name:'fixture',version:'1.2.3',witness:w});assert.match(ready.deploymentId,/plugins\.[0-9a-f]{64}$/);assert.notEqual(ready.deploymentId,deploymentIdentity({name:'fixture',version:'1.2.3'}).deploymentId);
 const probe={authenticatedOwner:true,anonymousDenied:true,pluginSetSha256:ready.pluginSetSha256,homeAssets:ready.homeAssets},host={readOnlyUntilSwitch:true,daemonStarted:false,tunnelStarted:false,livePathsUntouched:true};assert.equal(assertStageAcceptance({expectedDeploymentId:ready.deploymentId,health:ready,probe,host}),true);
 for(const bad of [{...probe,authenticatedOwner:false},{...probe,anonymousDenied:false},{...probe,homeAssets:[]}])assert.throws(()=>assertStageAcceptance({expectedDeploymentId:ready.deploymentId,health:ready,probe:bad,host}));
 assert.throws(()=>assertStageAcceptance({expectedDeploymentId:ready.deploymentId,health:ready,probe,host:{...host,daemonStarted:true}}));
 fs.appendFileSync(path.join(x.dir,x.home),'tampered');assert.throws(()=>w.health(),/artifact changed/);
});
test('refuses foreign/canonical path, changed Core, digest mismatch, extra member, symlink, fake load',t=>{
 const x=fixture(t);assert.throws(()=>verifyReleaseArtifact({...x,overlayRoot:x.canonicalPluginsDir}));assert.throws(()=>verifyReleaseArtifact({...x,expectedSha256:'e'.repeat(64)}));assert.throws(()=>verifyReleaseArtifact({...x,coreIdentity:{...x.coreIdentity,revision:'e'.repeat(40)}}));
 const w=createPluginLoadWitness(verifyReleaseArtifact(x));assert.throws(()=>w.observeRouter({id:x.id,relative:x.router,actualFile:path.join(x.dir,x.router),middleware:null}));fs.writeFileSync(path.join(x.dir,'extra'),'unexpected');assert.throws(()=>verifyReleaseArtifact(x));fs.unlinkSync(path.join(x.dir,'extra'));fs.symlinkSync(path.join(x.dir,x.home),path.join(x.dir,'link'));assert.throws(()=>verifyReleaseArtifact(x),/unsafe/);
});
test('stage admission blocks arbitrary methods, paths and missing phase, leaves existing auth downstream',()=>{
 let phase='staging',seen=0;const gate=createStageAdmission({readPhase:()=>phase,readOnlyPaths:['/health/deployment','/api/owner-home']});
 const call=(method,path)=>{let status=200;gate({method,path},{status(n){status=n;return this;},json(){}},()=>{seen++;});return status;};
 assert.equal(call('GET','/api/owner-home'),200);assert.equal(call('POST','/api/owner-home'),503);assert.equal(call('GET','/arbitrary'),503);phase=null;assert.equal(call('GET','/health/deployment'),503);phase='serving';assert.equal(call('POST','/api/owner-home'),200);assert.equal(seen,2);
});

test('v2 module-only owner requires pinned version, export, real import and typed stage evidence', async t=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'plugin-module-proof-')));t.onTestFinished(()=>fs.rmSync(root,{recursive:true,force:true}));
 const id='creative-search',version='2.4.2',modulePath='home-search.mjs',home='ui/home.js',method='dispatchScopedCreativeSearch';
 const entries={'plugin.json':JSON.stringify({id,version,runtime:{modules:{'home-search-owner':'./'+modulePath}},ui:{home:'home',elements:[{id:'home',module:home}]}}),[modulePath]:'export async function dispatchScopedCreativeSearch(){return {ok:true}}',[home]:'export const fixture=true;'};
 const p={id,version,revision:'d'.repeat(40),files:Object.entries(entries).map(([path,content])=>({path,sha256:sha(content),bytes:Buffer.byteLength(content)})),routers:[],modules:[{name:'home-search-owner',path:modulePath,exportName:method}],home};
 const manifest={schema:'present.plugin-set-release/v2',core:{version:'1.2.3',revision:'a'.repeat(40),sourceSha256:'b'.repeat(64)},plugins:[p]},expectedSha256=manifestSha256(manifest),canonicalPluginsDir=path.join(root,'plugins'),overlayRoot=path.join(root,'.release-'+expectedSha256+'-plugins'),dir=path.join(overlayRoot,id);
 fs.mkdirSync(canonicalPluginsDir);fs.mkdirSync(overlayRoot,{mode:0o700});fs.mkdirSync(path.join(dir,'ui'),{recursive:true});for(const [f,v] of Object.entries(entries))fs.writeFileSync(path.join(dir,f),v);
 const x={manifest,expectedSha256,canonicalPluginsDir,overlayRoot,coreIdentity:manifest.core};
 assert.throws(()=>manifestSha256({...manifest,plugins:[{...p,modules:[]}]}),/executable witness/);
 assert.throws(()=>manifestSha256({...manifest,plugins:[{...p,modules:[{...p.modules[0],exportName:'notTheOwner'}]}]}),/typed acceptance/);
 const w=createPluginLoadWitness(verifyReleaseArtifact(x)),actualFile=path.join(dir,modulePath);
 assert.equal(w.health().ready,false);
 assert.throws(()=>w.observeModule({id,name:'home-search-owner',relative:modulePath,actualFile,module:{}}),/export/);
 const m=await import('file://'+actualFile);
 assert.throws(()=>w.observeModule({id,name:'home-search-owner',relative:modulePath,actualFile:path.join(dir,home),module:m}),/source mismatch/);
 w.observeModule({id,name:'home-search-owner',relative:modulePath,actualFile,module:m});
 const h=deploymentIdentity({name:'test',version:'1.2.3',witness:w});assert.equal(h.ready,true);assert.equal(h.loadedModules[0].version,version);
 const probe={authenticatedOwner:true,anonymousDenied:true,pluginSetSha256:h.pluginSetSha256,homeAssets:h.homeAssets,
 typedCatalog:{method:'POST',path:'/api/present-home/creative-search',authenticatedStatus:200,anonymousStatus:401,foreignScopeStatus:403,queryStatus:503,catalogVerified:true,moduleSha256:h.loadedModules[0].sha256}},host={readOnlyUntilSwitch:true,daemonStarted:false,tunnelStarted:false,livePathsUntouched:true};
 const args={expectedDeploymentId:h.deploymentId,expectedManifest:manifest,health:h,probe,host};
 assert.equal(assertStageAcceptance(args),true);
 assert.throws(()=>assertStageAcceptance({...args,expectedManifest:undefined}),/manifest required/);
 assert.throws(()=>assertStageAcceptance({...args,health:{...h,loadedModules:[]}}),/module witness/);
 for(const bad of [{...probe,typedCatalog:undefined},{...probe,typedCatalog:{...probe.typedCatalog,foreignScopeStatus:200}},{...probe,typedCatalog:{...probe.typedCatalog,queryStatus:200}},{...probe,typedCatalog:{...probe.typedCatalog,moduleSha256:'f'.repeat(64)}}])assert.throws(()=>assertStageAcceptance({...args,probe:bad}),/typed module route/);
 fs.appendFileSync(actualFile,'// tampered');assert.throws(()=>w.health(),/artifact changed/);
});
test('typed stage permits exact catalog body only; queries and arbitrary posts remain denied',()=>{
 const route='/api/present-home/creative-search',body={operation:'catalog',input:{},scope:{account:'fixture',node:'local',workspace:'global'}};
 let admitted=0;const gate=createStageAdmission({readPhase:()=> 'staging',readOnlyPaths:[],allowTypedCatalog:true});
 const call=(p,b,method='POST',is=()=>true)=>{let status=200;gate({method,path:p,body:b,is},{status(n){status=n;return this;},json(){}},()=>admitted++);return status;};
 assert.equal(call(route,body),200);assert.equal(call(route,{...body,operation:'query'}),503);assert.equal(call(route,{...body,input:{arbitrary:true}}),503);assert.equal(call(route,{...body,scope:{...body.scope,extra:'no'}}),503);assert.equal(call(route,body,'POST',()=>false),503);assert.equal(call('/api/arbitrary',body),503);assert.equal(admitted,1);
});
