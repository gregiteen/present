/** Independent immutable Core archive provenance verification. No signing/key access here.
 * The trusted Deploy service must supply an independently approved Auth release-purpose
 * key pin and workspace/node scope outside the candidate archive. A self-asserted
 * receipt/key in the archive never grants authority.
 */
import fs from 'node:fs';
import path from 'node:path';
import {createHash,createPublicKey,verify} from 'node:crypto';
import {spawnSync} from 'node:child_process';
const hex64=/^[a-f0-9]{64}$/,hex40=/^[a-f0-9]{40}$/,id=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_FILES=250000,MAX_BYTES=8*1024*1024*1024,MAX_FILE=512*1024*1024;
const sha=b=>createHash('sha256').update(b).digest('hex');
const fail=message=>{throw Error(message);};
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===[...keys].sort().join(',');
const rel=x=>typeof x==='string'&&x.length<=512&&!path.isAbsolute(x)&&x.split('/').every(v=>v&&v!=='.'&&v!=='..'&&v!=='.git'&&!/[\\\x00-\x1f]/.test(v));
const fileKeys=['path','sha256','bytes','mode'];
function hashFile(file,st){
 if(!st.isFile()||st.nlink!==1||st.size>MAX_FILE)fail('Unsafe Core archive file');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),before=fs.fstatSync(fd);
 try {
  if(before.dev!==st.dev||before.ino!==st.ino||before.size!==st.size||before.mtimeMs!==st.mtimeMs)fail('Core archive changed during verification');
  const h=createHash('sha256'),buf=Buffer.allocUnsafe(256*1024);let total=0,n;
  while((n=fs.readSync(fd,buf,0,buf.length,null))>0){h.update(buf.subarray(0,n));total+=n;if(total>st.size)fail('Core archive grew during verification');}
  const after=fs.fstatSync(fd);
  if(total!==st.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs||before.size!==after.size)fail('Core archive changed during verification');
  return h.digest('hex');
 } finally {fs.closeSync(fd);}
}
function normalizeFiles(raw){
 if(!Array.isArray(raw)||!raw.length||raw.length>MAX_FILES)fail('Invalid Core archive file set');
 let total=0;const files=raw.map(f=>{
  if(!exact(f,fileKeys)||!rel(f.path)||!hex64.test(f.sha256)||!Number.isSafeInteger(f.bytes)||f.bytes<0||f.bytes>MAX_FILE||!Number.isInteger(f.mode)||f.mode<0||f.mode>0o777||f.mode&0o022)fail('Invalid Core archive file identity');
  total+=f.bytes;if(total>MAX_BYTES)fail('Core archive exceeds bound');return {path:f.path,sha256:f.sha256,bytes:f.bytes,mode:f.mode};
 }).sort((a,b)=>a.path.localeCompare(b.path,'en'));
 if(new Set(files.map(f=>f.path)).size!==files.length)fail('Duplicate Core archive path');
 if(!files.some(f=>f.path==='package.json')||!files.some(f=>f.path.startsWith('src/'))||!files.some(f=>f.path.startsWith('bin/')))fail('Incomplete Core runtime artifact');
 return files;
}
/** Runner-side transport check before a reviewed, safe extraction. Runtime independently
 * verifies extracted bytes; neither tar metadata nor a candidate-supplied hash is trusted. */
export function verifyCoreArchiveTransport(archivePath,expectedSha256){
 if(typeof archivePath!=='string'||!path.isAbsolute(archivePath)||!hex64.test(expectedSha256)||fs.realpathSync(archivePath)!==archivePath)fail('Invalid Core transport identity');
 const st=fs.lstatSync(archivePath);
 if(st.isSymbolicLink()||hashFile(archivePath,st)!==expectedSha256)fail('Core archive transport digest differs');
 return true;
}
export function coreArchiveFileManifest(root){
 if(typeof root!=='string'||!path.isAbsolute(root)||fs.realpathSync(root)!==root||!fs.lstatSync(root).isDirectory()||fs.lstatSync(root).mode&0o022)fail('Unsafe Core archive root');
 const rows=[];let total=0;
 function walk(d,prefix='',depth=0){
  if(depth>64)fail('Core archive depth exceeds bound');
  for(const name of fs.readdirSync(d).sort()){
   const relative=prefix+name,file=path.join(d,name),st=fs.lstatSync(file);
   if(!rel(relative)||st.isSymbolicLink()||st.mode&0o022)fail('Unsafe Core archive member');
   if(st.isDirectory()){walk(file,relative+'/',depth+1);continue;}
   if(rows.length>=MAX_FILES||!st.isFile()||(total+=st.size)>MAX_BYTES)fail('Core archive exceeds bound');
   rows.push({path:relative,sha256:hashFile(file,st),bytes:st.size,mode:st.mode&0o777});
  }
 }walk(root);return normalizeFiles(rows);
}
const receiptKeys=['schema','purpose','projectId','nodeId','version','revision','tree','sourceSha256','archiveSha256','filesSha256','pluginSetSha256','dependencyReceiptSha256','qualityGateReceiptSha256','issuedAt','expiresAt','pin'];
export function coreProvenanceBytes(r){
 if(!exact(r,receiptKeys)||r.schema!=='present.core-archive-provenance/v1'||r.purpose!=='present-core-release'||
 !id.test(r.projectId)||!id.test(r.nodeId)||!/^\d+\.\d+\.\d+$/.test(r.version)||!hex40.test(r.revision)||!hex40.test(r.tree)||
 !['sourceSha256','archiveSha256','filesSha256','pluginSetSha256','dependencyReceiptSha256','qualityGateReceiptSha256'].every(k=>hex64.test(r[k]))||
 !/^sha256:[a-f0-9]{64}$/.test(r.pin)||!Number.isSafeInteger(r.issuedAt)||!Number.isSafeInteger(r.expiresAt)||r.expiresAt<=r.issuedAt||r.expiresAt-r.issuedAt>24*60*60*1000)fail('Invalid Core provenance receipt');
 return Buffer.from(JSON.stringify(receiptKeys.map(k=>r[k])));
}
export function sourceDigest(files){
 // Preserve the v1 genuine checkout source identity format.
 const rows=files.filter(f=>f.path==='package.json'||f.path.startsWith('src/')||f.path.startsWith('bin/')).map(f=>[f.path,f.sha256]).sort((a,b)=>a[0].localeCompare(b[0]));
 return sha(JSON.stringify(rows));
}
export function verifyCoreArchiveProvenance({root,envelope,policy,expectedPluginSetSha256,now=Date.now()}){
 if(!exact(envelope,['receipt','signature','files'])||!exact(policy,['projectId','nodeId','publicKey','pin','expectedRevision','expectedTree','expectedArchiveSha256','expectedDependencyReceiptSha256','expectedQualityGateReceiptSha256'])||!hex64.test(expectedPluginSetSha256))fail('Independent Core release policy required');
 const r=envelope.receipt,bytes=coreProvenanceBytes(r);
 if(r.projectId!==policy.projectId||r.nodeId!==policy.nodeId||r.pin!==policy.pin||r.revision!==policy.expectedRevision||r.tree!==policy.expectedTree||r.archiveSha256!==policy.expectedArchiveSha256||r.dependencyReceiptSha256!==policy.expectedDependencyReceiptSha256||r.qualityGateReceiptSha256!==policy.expectedQualityGateReceiptSha256||r.pluginSetSha256!==expectedPluginSetSha256||r.issuedAt>now||r.expiresAt<=now)fail('Core release provenance scope or identity differs');
 const key=createPublicKey(policy.publicKey),pin='sha256:'+sha(key.export({format:'der',type:'spki'}));
 if(key.asymmetricKeyType!=='ed25519'||pin!==policy.pin||!/^[-_A-Za-z0-9]{86}$/.test(envelope.signature)||Buffer.from(envelope.signature,'base64url').toString('base64url')!==envelope.signature||!verify(null,bytes,key,Buffer.from(envelope.signature,'base64url')))fail('Core release signature invalid');
 const expected=normalizeFiles(envelope.files);
 if(sha(JSON.stringify(expected))!==r.filesSha256||sourceDigest(expected)!==r.sourceSha256)fail('Core archive manifest digest differs');
 if(fs.lstatSync(path.join(root,'.git'),{throwIfNoEntry:false}))fail('Archive must not contain synthetic Git metadata');
 const actual=coreArchiveFileManifest(root);
 if(JSON.stringify(actual)!==JSON.stringify(expected))fail('Core archive bytes or membership differ');
 const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
 if(pkg.name!=='total-recall-brain'||pkg.version!==r.version)fail('Core package version differs');
 return {version:r.version,revision:r.revision,sourceSha256:r.sourceSha256};
}
export function genuineCoreCheckoutIdentity(root){
 if(!fs.lstatSync(path.join(root,'.git'),{throwIfNoEntry:false}))fail('Core checkout absent; signed archive receipt required');
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!['GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR'].includes(k)));
 const git=(...args)=>{const x=spawnSync('git',['-C',root,...args],{encoding:'utf8',timeout:5000,env});if(x.status!==0)fail('Core checkout provenance unavailable');return x.stdout.trim();};
 const revision=git('rev-parse','--verify','HEAD'),tree=git('rev-parse','HEAD^{tree}');
 if(fs.realpathSync(git('rev-parse','--show-toplevel'))!==fs.realpathSync(root)||!hex40.test(revision)||!hex40.test(tree)||git('status','--porcelain','--untracked-files=all'))fail('Core checkout is not exact and clean');
 const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
 if(pkg.name!=='total-recall-brain'||!/^\d+\.\d+\.\d+$/.test(pkg.version))fail('Invalid Core package identity');
 const files=[];function walk(d,prefix){for(const n of fs.readdirSync(d).sort()){const f=path.join(d,n),name=prefix+n,s=fs.lstatSync(f);if(s.isSymbolicLink())fail('Core source symlink not verified');if(s.isDirectory()){walk(f,name+'/');continue;}files.push({path:name,sha256:hashFile(f,s)});}}
 for(const n of ['src','bin'])walk(path.join(root,n),n+'/');files.push({path:'package.json',sha256:hashFile(path.join(root,'package.json'),fs.lstatSync(path.join(root,'package.json')))});
 return {version:pkg.version,revision,sourceSha256:sourceDigest(files)};
}
