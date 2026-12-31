/** Generic durable, reviewed owner reads; the host supplies Auth authority and
 * declared operation contracts. This module never elevates a dashboard session,
 * loads a provider, accepts shell commands, or stores a bearer token. No default
 * authority: a daemon without an explicitly bound owner must refuse execution.
 */
import {createHash} from 'node:crypto';
import {FileSystemVfs,VfsConflictError} from '@ssss/cli/vfs';
import {buildTaskEnvelope,getTask} from './task-envelope.mjs';
import {safeStringify} from './vault.mjs';

export const OWNER_READ_EXECUTOR='owner-read';
const ID=/^[a-zA-Z0-9][a-zA-Z0-9:_.-]{0,127}$/;
const NAME=/^[a-z][a-z0-9-]{0,63}$/;
const SIG=/^[a-zA-Z0-9_-]{40,512}$/;
const keys=['version','requestId','principal','session','workspace','node','grantId','plugin','operation','issuedAt','expiresAt'];
const receiptKeys=['version','slug','requestId','principal','session','workspace','node','grantId','plugin','operation','observedAt','text'];
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const ordered=(v,k)=>Object.fromEntries(k.map(x=>[x,v[x]]));
const digest=v=>createHash('sha256').update(v).digest('hex');
const deny=()=>new Error('Verified durable owner-read grant required.');
export const grantBytes=grant=>Buffer.from('present:durable-owner-read:grant:v1\n'+JSON.stringify(ordered(grant,keys)));
export const receiptBytes=receipt=>Buffer.from('present:durable-owner-read:receipt:v1\n'+JSON.stringify(ordered(receipt,receiptKeys)));
export const ownerReadSlug=grant=>'owner-read-'+digest(JSON.stringify([grant.version,grant.principal,grant.session,grant.workspace,grant.node,grant.requestId])).slice(0,40);
function validGrant(g,at){
 return exact(g,keys)&&g.version===1&&keys.slice(1,7).every(k=>ID.test(g[k]||''))&&NAME.test(g.plugin||'')&&NAME.test(g.operation||'')&&
  Number.isSafeInteger(g.issuedAt)&&Number.isSafeInteger(g.expiresAt)&&g.issuedAt<=at&&g.expiresAt>at&&g.expiresAt-g.issuedAt<=300000;
}
function sameGrant(a,b){return !!a&&!!b&&grantBytes(a).equals(grantBytes(b))}
const validText=text=>typeof text==='string'&&text.trim().length>0&&text.length<=500&&!/[\r\n<>]/.test(text)&&!/(?:bearer|password|secret|api.?key|token)\s*[:=]/i.test(text);
function envelopeFor(grant,signature){
 return buildTaskEnvelope({slug:ownerReadSlug(grant),intent:'Reviewed owner read',kind:'custom',category:'owner-read',executor:OWNER_READ_EXECUTOR,
  capabilities:['owner:read'],payload:{grant,signature},budget:{max_wall_ms:15000,max_tokens:0,max_tool_calls:1},
  origin:{agent:'owner-read',session_id:grant.session},result:{land:'log',promote_via:'none'}});
}
function validTask(task,grant){
 return task?.executor===OWNER_READ_EXECUTOR&&task.category==='owner-read'&&task.slug===ownerReadSlug(grant)&&
  Array.isArray(task.capabilities)&&task.capabilities.length===1&&task.capabilities[0]==='owner:read'&&
  task.origin?.session_id===grant.session&&task.budget?.max_tokens===0&&task.budget?.max_tool_calls===1&&
  exact(task.payload,['grant','signature'])&&sameGrant(task.payload.grant,grant);
}
/**
 * Trust boundary: only a privileged owner binds these callbacks. A grant must
 * have an independently verified signature and a currently active literal scope
 * with the exact grant ID. Contracts are code, never caller-supplied paths.
 */
export function createDurableOwnerRead({scope,verifyGrant,activeGrant,contracts,signReceipt,verifyReceipt,now=Date.now}={}){
 if(!scope||!ID.test(scope.workspace||'')||!ID.test(scope.node||'')||typeof verifyGrant!=='function'||typeof activeGrant!=='function'||
  !(contracts instanceof Map)||typeof signReceipt!=='function'||typeof verifyReceipt!=='function')throw deny();
 async function authorize(grant,signature,at=now()){
  if(!validGrant(grant,at)||!SIG.test(signature||'')||grant.workspace!==scope.workspace||grant.node!==scope.node)throw deny();
  const current=await activeGrant({principal:grant.principal,scope:grant.plugin+':'+grant.operation,grantId:grant.grantId});
  if(!current||current.grantId!==grant.grantId||!Number.isSafeInteger(current.expiresAt)||current.expiresAt<=now()||grant.expiresAt>current.expiresAt)throw deny();
  if(await verifyGrant(grantBytes(grant),signature)!==true)throw deny();
  const contract=contracts.get(grant.plugin+':'+grant.operation);
  if(!contract||contract.effect!=='read'||typeof contract.read!=='function'||typeof contract.project!=='function')throw deny();
  return contract;
 }
 async function admit({grant,signature,requestScope,queueDir}){
  if(!requestScope||['principal','session','workspace','node'].some(k=>requestScope[k]!==grant?.[k]))throw deny();
  await authorize(grant,signature);
  const task=envelopeFor(grant,signature),filename=task.slug+'.md';
  const vfs=new FileSystemVfs(queueDir,{lock:{timeoutMs:5000,staleMs:Infinity}});
  const {body,...meta}=task;
  try {await vfs.writeAtomic(filename,Buffer.from(safeStringify(body,meta)),{ifAbsent:true});}
  catch(error){
   if(!(error instanceof VfsConflictError))throw error;
   const existing=getTask(queueDir,task.slug);
   if(!validTask(existing,grant)||existing.payload.signature!==signature)throw deny();
   return {task:existing,replayed:true};
  }
  return {task:getTask(queueDir,task.slug),replayed:false};
 }
 async function run(task){
   try {
    const grant=task?.payload?.grant,signature=task?.payload?.signature;
    if(task?.status!=='in-progress'||!validGrant(grant,now())||!validTask(task,grant))throw deny();
    const contract=await authorize(grant,signature);
    const result=await contract.read(); // no caller args
    await authorize(grant,signature); // recheck active grant after read
    const text=contract.project(result);
    if(!validText(text))throw Error('Owner read result unavailable.');
    const receipt={version:1,slug:task.slug,requestId:grant.requestId,principal:grant.principal,session:grant.session,workspace:grant.workspace,node:grant.node,grantId:grant.grantId,plugin:grant.plugin,operation:grant.operation,observedAt:now(),text};
    const receiptSignature=await signReceipt(receiptBytes(receipt));
    if(!SIG.test(receiptSignature||'')||await verifyReceipt(receiptBytes(receipt),receiptSignature)!==true)throw deny();
    return {success:true,executor:OWNER_READ_EXECUTOR,output:'Reviewed owner read completed',completionReceipt:{receipt,signature:receiptSignature}};
   }catch{return {success:false,terminal:true,executor:OWNER_READ_EXECUTOR,error:'Verified owner read unavailable or denied.'};}
 }
 async function readResult(task,requestScope){
  const grant=task?.payload?.grant;
  if(task?.status!=='completed'||!grant||!requestScope||['principal','session','workspace','node'].some(k=>requestScope[k]!==grant?.[k])||!validTask(task,grant))throw deny();
  const signed=task.completion_receipt,r=signed?.receipt;
  if(!exact(signed,['receipt','signature'])||!exact(r,receiptKeys)||r.version!==1||r.slug!==task.slug||!validText(r.text)||!Number.isSafeInteger(r.observedAt)||r.observedAt<grant.issuedAt||r.observedAt>now()||r.observedAt>=grant.expiresAt||!SIG.test(signed.signature||'')||
    ['requestId','principal','session','workspace','node','grantId','plugin','operation'].some(k=>r[k]!==grant[k])||await verifyReceipt(receiptBytes(r),signed.signature)!==true)throw deny();
  await authorize(grant,task.payload.signature,r.observedAt);
  return {text:r.text,source:{plugin:r.plugin,operation:r.operation},observedAt:r.observedAt};
 }
 return Object.freeze({admit,run,readResult});
}
