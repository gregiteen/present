import { it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { installPlugin, readPluginRecord, patchPluginRecord } from './plugin-store.mjs';
import { globalPluginsDir } from './plugin-loader.mjs';
import { hashPluginDir } from './plugin-bundle.mjs';
import { writeFixturePlugin } from './testing/plugin-fixture.mjs';

it('reviewed bundled owner migration enforces canonical origin, both hashes and full rollback', async () => {
const saved = Object.fromEntries(['_TR_TEST_AGENT_DIR','GIT_CONFIG_COUNT','GIT_CONFIG_KEY_0','GIT_CONFIG_VALUE_0'].map(k=>[k,process.env[k]]));
const root=fs.mkdtempSync(path.join(os.tmpdir(),'bundled-migration-test-'));
process.env._TR_TEST_AGENT_DIR=path.join(root,'agent');
const repo=path.join(root,'fixture.git');
fs.mkdirSync(repo);
const git=(...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
git('init','--initial-branch=main');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
writeFixturePlugin(repo,{id:'mesh',name:'Test Mesh',description:'Synthetic owner migration test fixture',version:'9.0.0'});
git('add','.');git('commit','-m','fixture');const commit=git('rev-parse','HEAD');
const source='https://github.com/gregiteen/present-plugin-mesh.git';
process.env.GIT_CONFIG_COUNT='1';
process.env.GIT_CONFIG_KEY_0='url.file://'+repo+'.insteadOf';
process.env.GIT_CONFIG_VALUE_0=source;
let count=0;
const ok=()=>{count++};
const opts={projectRoot:root,installDependencies:async()=>({installed:false,reason:'no dependencies declared'})};
const pluginDir=()=>path.join(globalPluginsDir(),'mesh');
const receipt=()=>readPluginRecord({id:'mesh',scope:'global',pluginsDir:globalPluginsDir()});
const version=()=>JSON.parse(fs.readFileSync(path.join(pluginDir(),'plugin.json'),'utf8')).version;
const sourceHash=()=>hashPluginDir(pluginDir()).sha256;
try {
 const initial=await installPlugin('mesh',{...opts,recompile:false});
 const original=receipt();assert.equal(original.source.kind,'bundled');assert.equal(original.source.ref,'mesh');
 assert.equal(original.sha256,sourceHash());
 const prior=original.sha256;fs.appendFileSync(path.join(pluginDir(),'README.md'),'\nsynthetic reviewed local drift\n');
 const current=sourceHash();assert.notEqual(current,prior);const before=version();
 const spec={...opts,replace:true,commit,reviewedBundledSha256:current,expectedBundledSha256:prior,compileDependencies:{compileSurface:async()=>({skipped:false})}};
 for (const [label,src,override,pattern] of [
 ['foreign origin',repo,{},/canonical bundled owner origin/],
 ['wrong old hash',source,{expectedBundledSha256:'0'.repeat(64)},/reviewed bundled receipt/],
 ['wrong current hash',source,{reviewedBundledSha256:'0'.repeat(64)},/reviewed bundled receipt/],
 ['automatic migration',source,{automatic:true},/Reviewed bundled migration requires/],
 ['no pin',source,{commit:undefined},/Reviewed bundled migration requires/],
 ['linked input',source,{link:true},/Reviewed bundled migration requires/],
 ['compilation bypass',source,{recompile:false},/Reviewed bundled migration requires/],
 ['old reviewed Git flag',source,{reviewedInstalledSha256:current},/Reviewed bundled migration requires/],
 ]) {
  await assert.rejects(installPlugin(src,{...spec,...override}),pattern);assert.equal(sourceHash(),current);assert.equal(receipt().sha256,prior);ok(label);
 }
 await assert.rejects(installPlugin(source,{...spec,installDependencies:async()=>{throw Error('fixture dependency failure')}}),/fixture dependency failure/);assert.equal(version(),before);assert.equal(sourceHash(),current);ok('dependency failure retained source and receipt');
 let n=0;
 await assert.rejects(installPlugin(source,{...spec,compileDependencies:{compileSurface:async()=>{if(n++===0)throw Error('fixture compilation failure');return {skipped:false}}}}),/compilation failed/);
 assert.equal(sourceHash(),current);assert.deepEqual(receipt().frontmatter,original.frontmatter);assert.equal(receipt().body,original.body);assert.ok(n>=2);ok('compile failure restored source and receipt and rebuilt');
 let calls=0;
 await assert.rejects(installPlugin(source,{...spec,finalizeReviewedBundled:async()=>{if(calls++===0)throw Error('fixture finalize failure')}}),/fixture finalize failure/);
 assert.equal(sourceHash(),current);assert.equal(receipt().sha256,prior);assert.equal(calls,2);ok('CLI-finalizer failure restored receipt and reran finalizer');
 await assert.rejects(installPlugin(source,{...spec,installDependencies:async(candidate)=>{fs.appendFileSync(path.join(candidate,'plugin.json'),' ');return {installed:false,reason:'fixture'}}}),/candidate source changed/);
 assert.equal(sourceHash(),current);ok('candidate hash change denied');
 await assert.rejects(installPlugin(source,{...spec,installDependencies:async()=>{fs.appendFileSync(path.join(pluginDir(),'README.md'),'new drift');return {installed:false,reason:'fixture'}}}),/reviewed bundled receipt/);assert.equal(receipt().sha256,prior);ok('new installed drift denied');
 const newCurrent=sourceHash();
 // Test real directory/link protections, not only the rejected --link option.
 const aside=pluginDir()+'-fixture-aside';fs.renameSync(pluginDir(),aside);fs.symlinkSync(aside,pluginDir(),'dir');
 try { await assert.rejects(installPlugin(source,{...spec,reviewedBundledSha256:newCurrent}),/linked checkout/);ok('installed symlink denied'); }
 finally {fs.unlinkSync(pluginDir());fs.renameSync(aside,pluginDir());}
 fs.mkdirSync(path.join(pluginDir(),'.git'));
 try { await assert.rejects(installPlugin(source,{...spec,reviewedBundledSha256:newCurrent}),/dirty Git|Git checkout|not a git repository/i);ok('installed Git directory denied'); }
 finally {fs.rmSync(path.join(pluginDir(),'.git'),{recursive:true,force:true});}
 // A different reviewed commit in the same transport still cannot change plugin ID.
 writeFixturePlugin(repo,{id:'foreign-fixture',name:'Foreign fixture',description:'Synthetic mismatch',version:'9.0.1'});
 git('add','.');git('commit','-m','foreign fixture');const foreignCommit=git('rev-parse','HEAD');
 await assert.rejects(installPlugin(source,{...spec,commit:foreignCommit,reviewedBundledSha256:newCurrent}),/canonical owner plugin ID/);ok('candidate owner ID mismatch denied');
 await assert.rejects(installPlugin(source,{...spec,reviewedBundledSha256:newCurrent,installDependencies:async()=>{
   await patchPluginRecord({id:'mesh',scope:'global',pluginsDir:globalPluginsDir()},{shared:true});
   return {installed:false,reason:'fixture'};
 }}),/installation record changed/);
 assert.equal(receipt().shared,true);assert.equal(sourceHash(),newCurrent);ok('concurrent receipt mutation preserved and migration denied');
 const result=await installPlugin(source,{...spec,reviewedBundledSha256:newCurrent});
 assert.equal(version(),'9.0.0');assert.equal(receipt().source.kind,'git');assert.equal(receipt().source.ref,source);assert.equal(receipt().source.commit,commit);assert.equal(hashPluginDir(result.previousDirectory).sha256,newCurrent);assert.equal(result.compilation.ok,true);ok('exact pinned owner migrated with full source rollback retained');
 assert.equal(count,18);
}finally{
  for(const [key,value] of Object.entries(saved)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  fs.rmSync(root,{recursive:true,force:true});
}

}, 120_000);
