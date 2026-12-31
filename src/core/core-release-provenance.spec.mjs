import { test } from 'vitest';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {verifyCoreArchiveTransport,coreArchiveFileManifest,coreProvenanceBytes,sourceDigest,verifyCoreArchiveProvenance,genuineCoreCheckoutIdentity} from './core-release-provenance.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');
function fixture(t){
 const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'core-archive-proof-')));
 t.onTestFinished(()=>fs.rmSync(base,{recursive:true,force:true}));
 const root=path.join(base,'checkout'),artifact=path.join(base,'artifact');
 fs.mkdirSync(root,{mode:0o700});fs.mkdirSync(path.join(root,'src'));fs.mkdirSync(path.join(root,'bin'));
 fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'total-recall-brain',version:'3.52.48'}));
 fs.writeFileSync(path.join(root,'src/main.mjs'),'export const app=true;');
 fs.writeFileSync(path.join(root,'bin/cli.mjs'),'export const cli=true;');
 const git=(...a)=>execFileSync('git',['-C',root,...a],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 git('init','-b','fixture');git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','fixture');
 const revision=git('rev-parse','HEAD'),tree=git('rev-parse','HEAD^{tree}'),tar=execFileSync('git',['-C',root,'archive','--format=tar',revision]);
 fs.mkdirSync(artifact,{mode:0o700});execFileSync('tar',['-xf','-','-C',artifact],{input:tar,stdio:['pipe','ignore','ignore']});
 // Git archive permissions can preserve group write through fixture umask; normalize
 // only in fixture and bind exact extracted portable file modes in signed manifest.
 for(const n of ['src','bin'])fs.chmodSync(path.join(artifact,n),0o755);
 for(const n of ['package.json','src/main.mjs','bin/cli.mjs'])fs.chmodSync(path.join(artifact,n),0o644);
 const archivePath=path.join(base,'transport.tar');fs.writeFileSync(archivePath,tar,{mode:0o600});
 const files=coreArchiveFileManifest(artifact);
 const {privateKey,publicKey}=generateKeyPairSync('ed25519'),pem=publicKey.export({format:'pem',type:'spki'}),pin='sha256:'+sha(publicKey.export({format:'der',type:'spki'}));
 const now=Date.now(),expectedPluginSetSha256=sha('fixture plugins'),receipt={schema:'present.core-archive-provenance/v1',purpose:'present-core-release',projectId:'fixture-project',nodeId:'fixture-node',version:'3.52.48',revision,tree,sourceSha256:sourceDigest(files),archiveSha256:sha(tar),filesSha256:sha(JSON.stringify(files)),pluginSetSha256:expectedPluginSetSha256,dependencyReceiptSha256:sha('fixture dependency receipt'),qualityGateReceiptSha256:sha('fixture full clean gate'),issuedAt:now-1000,expiresAt:now+60000,pin};
 const policy={projectId:receipt.projectId,nodeId:receipt.nodeId,publicKey:pem,pin,expectedRevision:revision,expectedTree:tree,expectedArchiveSha256:receipt.archiveSha256,expectedDependencyReceiptSha256:receipt.dependencyReceiptSha256,expectedQualityGateReceiptSha256:receipt.qualityGateReceiptSha256};
 const signed=(r=receipt,f=files)=>({receipt:r,files:f,signature:sign(null,coreProvenanceBytes(r),privateKey).toString('base64url')});
 return {root,artifact,archivePath,git,receipt,policy,signed,args:{root:artifact,envelope:signed(),policy,expectedPluginSetSha256,now},files};
}
test('actual clean Git source and immutable independently signed Git archive have same source identity, without synthetic Git',t=>{
 const f=fixture(t);assert.equal(fs.existsSync(path.join(f.artifact,'.git')),false);
 assert.equal(verifyCoreArchiveTransport(f.archivePath,f.policy.expectedArchiveSha256),true);
 const good=verifyCoreArchiveProvenance(f.args),legacy=genuineCoreCheckoutIdentity(f.root);
 assert.deepEqual(good,legacy);assert.equal(good.revision,f.receipt.revision);
 fs.appendFileSync(path.join(f.root,'src/main.mjs'),'// drift');assert.throws(()=>genuineCoreCheckoutIdentity(f.root),/not exact and clean/);
});
test('wrong independent policy, untrusted key, wrong signed manifest or plugin dependency/quality receipt are denied',t=>{
 const f=fixture(t);
 for(const key of ['expectedRevision','expectedTree','expectedArchiveSha256','expectedDependencyReceiptSha256','expectedQualityGateReceiptSha256','projectId','nodeId'])assert.throws(()=>verifyCoreArchiveProvenance({...f.args,policy:{...f.policy,[key]:'other'}}),/scope or identity/);
 assert.throws(()=>verifyCoreArchiveProvenance({...f.args,expectedPluginSetSha256:sha('different plugin set')}),/scope or identity/);
 const {publicKey}=generateKeyPairSync('ed25519');assert.throws(()=>verifyCoreArchiveProvenance({...f.args,policy:{...f.policy,publicKey:publicKey.export({format:'pem',type:'spki'})}}),/signature invalid/);
 assert.throws(()=>verifyCoreArchiveProvenance({...f.args,envelope:{...f.args.envelope,signature:'x'.repeat(86)}}),/signature invalid/);
 assert.throws(()=>verifyCoreArchiveProvenance({...f.args,envelope:f.signed({...f.receipt,filesSha256:sha('wrong manifest')})}),/manifest digest/);
 assert.throws(()=>verifyCoreArchiveProvenance({...f.args,envelope:f.signed({...f.receipt,version:'9.9.9'})}),/package version/);
 assert.throws(()=>verifyCoreArchiveProvenance({...f.args,now:f.receipt.expiresAt}),/scope or identity/);
 assert.throws(()=>coreProvenanceBytes({...f.receipt,purpose:'ssss-checkpoint-witness-v1'}),/Invalid Core provenance/);
});
test('extra omitted tampered bytes, synthetic git and symlink are denied',t=>{
 const f=fixture(t),target=path.join(f.artifact,'src/main.mjs');
 fs.appendFileSync(f.archivePath,'tampered');assert.throws(()=>verifyCoreArchiveTransport(f.archivePath,f.policy.expectedArchiveSha256),/transport digest/);
 fs.writeFileSync(path.join(f.artifact,'extra.txt'),'extra');assert.throws(()=>verifyCoreArchiveProvenance(f.args),/membership/);fs.unlinkSync(path.join(f.artifact,'extra.txt'));
 fs.mkdirSync(path.join(f.artifact,'.git'));assert.throws(()=>verifyCoreArchiveProvenance(f.args),/synthetic Git/);fs.rmdirSync(path.join(f.artifact,'.git'));
 fs.symlinkSync(target,path.join(f.artifact,'link'));assert.throws(()=>verifyCoreArchiveProvenance(f.args),/Unsafe Core archive member/);fs.unlinkSync(path.join(f.artifact,'link'));
 fs.appendFileSync(target,'//changed');assert.throws(()=>verifyCoreArchiveProvenance(f.args),/bytes or membership/);
});
