/** Proof primitive for reviewed same-version plugin-set releases. No live deployment side effects. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
const hex64=/^[a-f0-9]{64}$/,hex40=/^[a-f0-9]{40}$/,idPattern=/^[a-z][a-z0-9-]{1,63}$/;
const digest=b=>createHash('sha256').update(b).digest('hex');
const fail=msg=>{throw new Error(msg);};
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===keys.sort().join(',');
const moduleName=x=>typeof x==='string'&&/^[a-z][a-z0-9-]{1,63}$/.test(x);
const exportName=x=>typeof x==='string'&&/^[A-Za-z_$][A-Za-z0-9_$]{0,79}$/.test(x);
const typedCatalog=Object.freeze({id:'creative-search',name:'home-search-owner',exportName:'dispatchScopedCreativeSearch',path:'/api/present-home/creative-search'});
const rel=x=>typeof x==='string'&&x.length<=240&&x.split('/').every(v=>v&&v!=='.'&&v!=='..'&&!v.includes('\\')&&!/[\u0000-\u001f]/.test(v))&&!path.isAbsolute(x);
const declaredPath=x=>typeof x==='string'&&x.startsWith('./')?x.slice(2):x;
function row(file){if(!exact(file,['path','sha256','bytes'])||!rel(file.path)||!hex64.test(file.sha256)||!Number.isSafeInteger(file.bytes)||file.bytes<0)fail('invalid file identity');return {path:file.path,sha256:file.sha256,bytes:file.bytes};}
export function normalizeReleaseManifest(raw){
 if(!exact(raw,['schema','core','plugins'])||!['present.plugin-set-release/v1','present.plugin-set-release/v2'].includes(raw.schema)||!exact(raw.core,['version','revision','sourceSha256'])||!/^\d+\.\d+\.\d+$/.test(raw.core.version)||!hex40.test(raw.core.revision)||!hex64.test(raw.core.sourceSha256)||!Array.isArray(raw.plugins)||!raw.plugins.length||raw.plugins.length>128)fail('invalid release manifest');
 const v2=raw.schema==='present.plugin-set-release/v2'; const ids=new Set(),plugins=raw.plugins.map(p=>{
  if(!exact(p,v2?['id','version','revision','files','routers','home','modules']:['id','revision','files','routers','home'])||!idPattern.test(p.id)||ids.has(p.id)||!hex40.test(p.revision)||!Array.isArray(p.files)||!p.files.length||p.files.length>10000||!Array.isArray(p.routers)||(!v2&&!p.routers.length)||p.routers.some(x=>!rel(x))||new Set(p.routers).size!==p.routers.length||!rel(p.home))fail('invalid plugin identity');
  if(v2&&(!/^\d+\.\d+\.\d+$/.test(p.version)||!Array.isArray(p.modules)||p.modules.length>64||(!p.routers.length&&!p.modules.length)))fail('missing version or executable witness');
  const modules=v2?p.modules.map(m=>{if(!exact(m,['name','path','exportName'])||!moduleName(m.name)||!rel(m.path)||!exportName(m.exportName))fail('invalid module witness');return {name:m.name,path:m.path,exportName:m.exportName};}).sort((a,b)=>a.name.localeCompare(b.name,'en')):[];
  if(v2&&(new Set(modules.map(m=>m.name)).size!==modules.length||(!p.routers.length&&(p.id!==typedCatalog.id||!modules.some(m=>m.name===typedCatalog.name&&m.exportName===typedCatalog.exportName)))))fail('module-only owner lacks typed acceptance contract');
  ids.add(p.id);const files=p.files.map(row).sort((a,b)=>a.path.localeCompare(b.path,'en'));const names=new Set(files.map(x=>x.path));
  if(names.size!==files.length||!names.has('plugin.json')||!names.has(p.home)||p.routers.some(x=>!names.has(x))||modules.some(m=>!names.has(m.path))||files.some(x=>x.path.split('/').includes('.git')))fail('invalid plugin file set');
  return {id:p.id,...(v2?{version:p.version}:{}),revision:p.revision,files,routers:[...p.routers].sort(),home:p.home,...(v2?{modules}:{})};
 }).sort((a,b)=>a.id.localeCompare(b.id,'en'));
 return {schema:raw.schema,core:{version:raw.core.version,revision:raw.core.revision,sourceSha256:raw.core.sourceSha256},plugins};
}
export function manifestSha256(raw){return digest(JSON.stringify(normalizeReleaseManifest(raw)));}
function scan(root){
 const files=[];function walk(d,prefix=''){
  for(const name of fs.readdirSync(d).sort()){
   const relative=prefix+name,full=path.join(d,name),st=fs.lstatSync(full);
   if(!rel(relative)||st.isSymbolicLink())fail('unsafe plugin artifact path');
   if(st.isDirectory()){walk(full,relative+'/');continue;}
   if(!st.isFile()||st.nlink!==1)fail('unsafe plugin artifact member');
   files.push({path:relative,sha256:digest(fs.readFileSync(full)),bytes:st.size});
  }
 }walk(root);return files.sort((a,b)=>a.path.localeCompare(b.path,'en'));
}
export function verifyReleaseArtifact({manifest,expectedSha256,overlayRoot,canonicalPluginsDir,coreIdentity}){
 const m=normalizeReleaseManifest(manifest);if(!hex64.test(expectedSha256)||manifestSha256(m)!==expectedSha256)fail('release manifest digest mismatch');
 if(!exact(coreIdentity,['version','revision','sourceSha256'])||['version','revision','sourceSha256'].some(k=>m.core[k]!==coreIdentity[k]))fail('core artifact identity mismatch');
 const canonical=path.resolve(canonicalPluginsDir),overlay=path.resolve(overlayRoot);
 if(path.dirname(overlay)!==path.dirname(canonical)||overlay===canonical||path.basename(overlay)!=='.release-'+expectedSha256+'-plugins')fail('invalid staged plugin sibling');
 const st=fs.lstatSync(overlay);if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync(overlay)!==overlay||(st.mode&0o077)!==0||st.uid!==process.getuid())fail('unsafe overlay root');
 for(const p of m.plugins){
  const d=path.join(overlay,p.id),s=fs.lstatSync(d);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(d)!==d)fail('unsafe selected plugin');
  if(JSON.stringify(scan(d))!==JSON.stringify(p.files))fail('artifact changed: '+p.id);
  const plugin=JSON.parse(fs.readFileSync(path.join(d,'plugin.json'),'utf8'));
  const home=declaredPath(plugin.ui?.elements?.find(x=>x.id===plugin.ui?.home)?.module);
  if(m.schema.endsWith('/v2')&&(plugin.version!==p.version||(p.modules||[]).some(mod=>declaredPath(plugin.runtime?.modules?.[mod.name])!==mod.path)))fail('manifest module/version mismatch: '+p.id);
  if(plugin.id!==p.id||home!==p.home||JSON.stringify((plugin.runtime?.routers||[]).map(declaredPath).sort())!==JSON.stringify(p.routers))fail('manifest module declaration mismatch: '+p.id);
 }
 return {manifest:m,manifestSha256:expectedSha256,overlayRoot:overlay,canonicalPluginsDir:canonical};
}
/** Record only after the real runtime successfully imports and creates guarded router middleware.
 * A disk hash alone cannot create this witness. Caller is runtime code, never request data. */
export function createPluginLoadWitness(verified){
 const expected=verified.manifest.plugins,loaded=new Map(),loadedModules=new Map();
 function observeRouter({id,relative,actualFile,middleware}){
  relative=declaredPath(relative);const p=expected.find(x=>x.id===id);if(!p)return false;
  if(!p.routers.includes(relative)||typeof middleware!=='function')fail('unexpected router load');
  const target=path.join(verified.overlayRoot,id,relative),f=p.files.find(x=>x.path===relative);
  if(fs.realpathSync(actualFile)!==target||digest(fs.readFileSync(target))!==f.sha256)fail('loaded router source mismatch');
  loaded.set(id+':'+relative,{id,relative,sha256:f.sha256});return true;
 }
 function observeModule({id,name,relative,actualFile,module}){
  const p=expected.find(x=>x.id===id);if(!p)return false;
  const witness=p.modules?.find(m=>m.name===name);if(!witness)return false;
  if(declaredPath(relative)!==witness.path||typeof module?.[witness.exportName]!=='function')fail('expected module export unavailable');
  const target=path.join(verified.overlayRoot,id,witness.path),f=p.files.find(x=>x.path===witness.path);
  if(fs.realpathSync(actualFile)!==target||digest(fs.readFileSync(target))!==f.sha256)fail('loaded module source mismatch');
  loadedModules.set(id+':'+name,{id,name,path:witness.path,exportName:witness.exportName,sha256:f.sha256,version:p.version,revision:p.revision});
  return true;
 }
 function health(){
  // Recheck immutable verified tree, including dependencies listed by the owner.
  verifyReleaseArtifact({...verified,expectedSha256:verified.manifestSha256,coreIdentity:verified.manifest.core});
  const need=expected.flatMap(p=>p.routers.map(relative=>p.id+':'+relative));
  const needModules=expected.flatMap(p=>(p.modules||[]).map(m=>p.id+':'+m.name));
  if(need.some(x=>!loaded.has(x))||needModules.some(x=>!loadedModules.has(x)))return {status:'pending',ready:false};
  return {status:'ok',ready:true,releaseSchema:verified.manifest.schema,pluginSetSha256:verified.manifestSha256,loadedModules:[...loadedModules.values()].sort((a,b)=>(a.id+a.name).localeCompare(b.id+b.name)),loadedRouters:[...loaded.values()].sort((a,b)=>(a.id+a.relative).localeCompare(b.id+b.relative)),homeAssets:expected.map(p=>({id:p.id,path:p.home,sha256:p.files.find(x=>x.path===p.home).sha256}))};
 }
 return Object.freeze({observeRouter,observeModule,health});
}
export function deploymentIdentity({name,version,witness}){
 if(!witness)return {status:'ok',version,deploymentId:name+'@'+version};
 const h=witness.health();if(!h.ready)return {status:'staging',version,ready:false};
 return {...h,version,deploymentId:name+'@'+version+'+plugins.'+h.pluginSetSha256};
}
/** Only a trusted runner phase file may admit staged traffic. This is not a filesystem isolation substitute. */
export function createStageAdmission({readPhase,readOnlyPaths,allowTypedCatalog=false}){
 const paths=new Set(readOnlyPaths);
 return (req,res,next)=>{
  let phase;try{phase=readPhase();}catch{phase=null;}
  if(phase==='serving')return next();
  if(phase==='staging'&&(req.method==='GET'||req.method==='HEAD')&&paths.has(req.path))return next();
  // This allowlist is deliberately not manifest-configurable: the existing Home
  // typed owner route does the authentic scope, origin and input verification.
  const body=req.body,scope=body?.scope;
  if(phase==='staging'&&allowTypedCatalog&&req.method==='POST'&&req.path===typedCatalog.path&&req.is?.('application/json')&&exact(body,['operation','input','scope'])&&body.operation==='catalog'&&exact(body.input,[])&&exact(scope,['account','node','workspace'])&&[scope.account,scope.node,scope.workspace].every(v=>typeof v==='string'&&v.length>0&&v.length<=256))return next();
  return res.status(503).json({error:'plugin release stage not accepting this operation'});
 };
}
/** Runner-side admission: verify exact identity and independently observed signed/anonymous HTTP proof.
 * Host caller must derive these observations from isolated probe outcomes, not payload fields. */
export function assertStageAcceptance({expectedDeploymentId,expectedManifest,health,probe,host}){
 if(typeof expectedDeploymentId!=='string'||health?.deploymentId!==expectedDeploymentId||health.status!=='ok'||health.ready!==true||probe?.authenticatedOwner!==true||probe.anonymousDenied!==true||probe.pluginSetSha256!==health.pluginSetSha256||host?.readOnlyUntilSwitch!==true||host.daemonStarted!==false||host.tunnelStarted!==false||host.livePathsUntouched!==true)fail('plugin stage independent acceptance incomplete');
 if(health.releaseSchema==='present.plugin-set-release/v2'&&!expectedManifest)fail('expected reviewed manifest required');
 if(expectedManifest){
  const manifest=normalizeReleaseManifest(expectedManifest);
  if(manifestSha256(manifest)!==health.pluginSetSha256||manifest.schema!==health.releaseSchema)fail('reviewed manifest differs');
  const modules=manifest.plugins.flatMap(p=>(p.modules||[]).map(m=>({id:p.id,name:m.name,path:m.path,exportName:m.exportName,sha256:p.files.find(f=>f.path===m.path).sha256,version:p.version,revision:p.revision}))).sort((a,b)=>(a.id+a.name).localeCompare(b.id+b.name));
  if(JSON.stringify(modules)!==JSON.stringify(health.loadedModules))fail('loaded module witness differs');
  const assets=manifest.plugins.map(p=>({id:p.id,path:p.home,sha256:p.files.find(f=>f.path===p.home).sha256}));
  if(JSON.stringify(assets)!==JSON.stringify(health.homeAssets))fail('Home asset witness differs');
 }
 const expected=new Map(health.homeAssets.map(x=>[x.id,x.sha256]));
 if(!Array.isArray(probe.homeAssets)||probe.homeAssets.length!==expected.size||probe.homeAssets.some(x=>expected.get(x.id)!==x.sha256)||new Set(probe.homeAssets.map(x=>x.id)).size!==expected.size)fail('signed Home observations differ');
 const typed=(health.loadedModules||[]).some(m=>m.id===typedCatalog.id&&m.name===typedCatalog.name&&m.exportName===typedCatalog.exportName);
 if(typed){
  const t=probe.typedCatalog;
  if(!exact(t,['method','path','authenticatedStatus','anonymousStatus','foreignScopeStatus','queryStatus','catalogVerified','moduleSha256'])||t.method!=='POST'||t.path!==typedCatalog.path||t.authenticatedStatus!==200||![401,403].includes(t.anonymousStatus)||t.foreignScopeStatus!==403||t.queryStatus!==503||t.catalogVerified!==true||t.moduleSha256!==health.loadedModules.find(m=>m.id===typedCatalog.id&&m.name===typedCatalog.name).sha256)fail('typed module route independent acceptance incomplete');
 }
 return true;
}
