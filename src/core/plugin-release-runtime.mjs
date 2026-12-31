/** Native process-owned witness. Absent configuration keeps package releases unchanged.
 * This is proof plumbing, not a production runner. The separately approved owner
 * must provide immutable artifact construction, signed HTTP acceptance and cutover.
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import { verifyCoreArchiveProvenance, genuineCoreCheckoutIdentity } from './core-release-provenance.mjs';
import {verifyReleaseArtifact,createPluginLoadWitness,deploymentIdentity,createStageAdmission} from './plugin-release-set.mjs';
const packageRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
function secureRead(file){
 if(typeof file!=='string'||!path.isAbsolute(file)||fs.realpathSync(file)!==file)throw Error('Release proof file must be an absolute canonical path');
 const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.uid!==process.getuid()||(st.mode&0o077)||st.size>64*1024*1024)throw Error('Unsafe release proof file');
 return JSON.parse(fs.readFileSync(file,'utf8'));
}
function outsideArtifact(file){
 const full=path.resolve(file),overlay=path.resolve(process.env.TR_RUNTIME_PLUGINS_DIR||packageRoot);
 if(full===packageRoot||full.startsWith(packageRoot+path.sep)||full===overlay||full.startsWith(overlay+path.sep))throw Error('Owner trust material cannot be supplied by the staged artifact');
 return full;
}
function runtimeCoreIdentity(expectedPluginSetSha256){
 // Auth/Deploy-protected service config supplies independently approved pin and
 // exact release scope, never request input or a key bundled in candidate code.
 if(fs.lstatSync(path.join(packageRoot,'.git'),{throwIfNoEntry:false}))return genuineCoreCheckoutIdentity(packageRoot);
 const trustFile=process.env.TR_PLUGIN_RELEASE_TRUST_FILE,receiptFile=process.env.TR_PLUGIN_RELEASE_PROVENANCE_FILE,pin=process.env.TR_PLUGIN_RELEASE_TRUST_PIN;
 if(!trustFile||!receiptFile||!pin)throw Error('Signed immutable Core archive provenance required');
 const policy=secureRead(outsideArtifact(trustFile)),envelope=secureRead(outsideArtifact(receiptFile));
 if(policy.pin!==pin)throw Error('Core release trust pin differs from protected service policy');
 return verifyCoreArchiveProvenance({root:packageRoot,envelope,policy,expectedPluginSetSha256});
}
let state;
function runtime(){
 if(!process.env.TR_PLUGIN_RELEASE_MANIFEST)return null;
 if(state)return state;
 const agent=process.env.AGENT_DIR,canonical=path.join(agent,'skills','total-recall','plugins');
 const manifest=secureRead(process.env.TR_PLUGIN_RELEASE_MANIFEST),expectedSha256=process.env.TR_PLUGIN_RELEASE_MANIFEST_SHA256;
 const verified=verifyReleaseArtifact({manifest,expectedSha256,overlayRoot:process.env.TR_RUNTIME_PLUGINS_DIR,canonicalPluginsDir:canonical,coreIdentity:runtimeCoreIdentity(expectedSha256)});
 const witness=createPluginLoadWitness(verified);
 const allow=['/health','/health/deployment',...verified.manifest.plugins.map(p=>{const declaration=JSON.parse(fs.readFileSync(path.join(verified.overlayRoot,p.id,'plugin.json'),'utf8'));return '/api/plugins/'+p.id+'/ui/'+declaration.ui.home;})];
 const admission=createStageAdmission({readOnlyPaths:allow,allowTypedCatalog:verified.manifest.plugins.some(p=>p.id==='creative-search'&&p.modules?.some(m=>m.name==='home-search-owner'&&m.exportName==='dispatchScopedCreativeSearch')),readPhase:()=>{const p=secureRead(process.env.TR_PLUGIN_RELEASE_PHASE_FILE);return p.manifestSha256===expectedSha256?p.phase:null;}});
 state={witness,admission,typedCatalogAllowed:verified.manifest.plugins.some(p=>p.id==='creative-search'&&p.modules?.some(m=>m.name==='home-search-owner'&&m.exportName==='dispatchScopedCreativeSearch'))};return state;
}
export function recordReviewedPluginRouter(data){return runtime()?.witness.observeRouter(data);}
export function recordReviewedPluginModule(data){return runtime()?.witness.observeModule(data);}
export function reviewedPluginReleaseHealth(defaultHealth){
 const state=runtime();if(!state)return defaultHealth;
 try{return {...defaultHealth,...deploymentIdentity({name:'total-recall-brain',version:defaultHealth.version,witness:state.witness})};}catch{return {status:'staging',version:defaultHealth.version,pid:defaultHealth.pid,port:defaultHealth.port,ready:false};}
}
export function reviewedPluginStageNeedsBody(req){return runtime()?.typedCatalogAllowed===true&&req.method==='POST'&&req.path==='/api/present-home/creative-search';}
export function reviewedPluginStageAdmission(req,res,next){const state=runtime();return state?state.admission(req,res,next):next();}
export function reviewedPluginReleaseMode(){return Boolean(process.env.TR_PLUGIN_RELEASE_MANIFEST);}
