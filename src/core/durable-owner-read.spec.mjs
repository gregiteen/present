import {describe,it,expect,beforeEach,afterEach} from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {generateKeyPairSync,sign,verify} from 'node:crypto';
import {createDurableOwnerRead,grantBytes,OWNER_READ_EXECUTOR} from './durable-owner-read.mjs';
import {getTask,transitionTaskStatus,addTask,cancelTask,buildTaskEnvelope,retryTask} from './task-envelope.mjs';
import {dispatchTask,resolveExecutor} from './task-executors.mjs';
import {loadPendingTasks} from './scheduler.mjs';

const key=generateKeyPairSync('ed25519');
const sig=bytes=>sign(null,bytes,key.privateKey).toString('base64url');
const check=(bytes,signature)=>verify(null,bytes,key.publicKey,Buffer.from(signature,'base64url'));
const start=1000000;
const requestScope={principal:'owner-fixture',session:'session-fixture',workspace:'global',node:'fixture-node'};
const base={version:1,...requestScope,requestId:'request-1',grantId:'fixture-grant-1',plugin:'vfs',operation:'status',issuedAt:start,expiresAt:start+10000};
let queueDir;
beforeEach(async()=>{queueDir=await fs.mkdtemp(path.join(os.tmpdir(),'owner-read-fixture-'));});
afterEach(async()=>{await fs.rm(queueDir,{recursive:true,force:true});});
function harness(){
 let time=start,current=true,reads=0,contractRevoked=false;
 const bindings={scope:{workspace:'global',node:'fixture-node'},now:()=>time,verifyGrant:check,signReceipt:sig,verifyReceipt:check,
  activeGrant:async q=>current&&q.grantId==='fixture-grant-1'&&q.principal==='owner-fixture'&&['vfs:status','project-manager:status'].includes(q.scope)?{grantId:q.grantId,expiresAt:start+60000}:null,
  contracts:new Map([['vfs:status',{effect:'read',read:async()=>{reads++;if(contractRevoked)current=false;return {count:4,raw:'PRIVATE_PATH'};},project:r=>'VFS count: '+r.count}],['project-manager:status',{effect:'read',read:async()=>{reads++;return {count:2};},project:r=>'PM task count: '+r.count}]])};
 const restart=()=>createDurableOwnerRead(bindings);
 return {restart,advance:n=>time+=n,revoke:()=>current=false,midReadRevoke:()=>contractRevoked=true,reads:()=>reads,admit:(grant=base,scope=requestScope,signature=sig(grantBytes(grant)))=>restart().admit({grant,signature,requestScope:scope,queueDir})};
}
describe('durable owner-read task candidate',()=>{
 it('CAS admission of duplicate signed grant preserves single task; survives restart and atomically persists signed result',async()=>{
  const h=harness(),[a,b]=await Promise.all([h.admit(),h.admit()]);expect(a.task.slug).toBe(b.task.slug);expect(Number(a.replayed)+Number(b.replayed)).toBe(1);
  await expect(h.admit({...base,plugin:'project-manager'})).rejects.toThrow(/grant required/); // same request nonce cannot select another operation

  const claimed=await transitionTaskStatus(queueDir,a.task,'in-progress',{expectedStatus:'pending'});expect(claimed.success).toBe(true);
  const resumed=loadPendingTasks(queueDir)[0];expect(resumed.slug).toBe(a.task.slug);expect(resumed.status).toBe('in-progress');
  const result=await dispatchTask(resumed,{durableOwnerRead:h.restart()});expect(result.success).toBe(true);expect(h.reads()).toBe(1);expect(JSON.stringify(result)).not.toContain('PRIVATE_PATH');
  const completed=await transitionTaskStatus(queueDir,resumed,'completed',{expectedStatus:'in-progress',completionReceipt:result.completionReceipt});expect(completed.success).toBe(true);
  h.advance(20000);const stored=getTask(queueDir,a.task.slug);expect(stored.status).toBe('completed');expect(await h.restart().readResult(stored,requestScope)).toEqual({text:'VFS count: 4',source:{plugin:'vfs',operation:'status'},observedAt:start});
  expect((await transitionTaskStatus(queueDir,stored,'completed',{expectedStatus:'in-progress',completionReceipt:result.completionReceipt})).success).toBe(false);
 });
 it('absent trusted host authority, raw queue admission and wrong category fail closed without owner invocation',async()=>{
  const h=harness(),t=await h.admit();const c=await transitionTaskStatus(queueDir,t.task,'in-progress',{expectedStatus:'pending'});
  expect(await dispatchTask(c.task,{})).toMatchObject({success:false,terminal:true,executor:OWNER_READ_EXECUTOR});
  expect(resolveExecutor({...c.task,category:'lesson-review'}).id).toBe(OWNER_READ_EXECUTOR);
  expect(await dispatchTask({...c.task,category:'lesson-review'},{durableOwnerRead:h.restart()})).toMatchObject({success:false,terminal:true});
  const rawOptions={slug:'owner-read-attacker',intent:'raw',executor:OWNER_READ_EXECUTOR,capabilities:['owner:read']};
  expect(()=>addTask(rawOptions,queueDir)).toThrow(/verified durable owner-read admission/);
  expect(()=>addTask({slug:t.task.slug,intent:'overwrite',executor:OWNER_READ_EXECUTOR},queueDir)).toThrow(/verified durable owner-read admission/);
  const raw=buildTaskEnvelope(rawOptions);
  expect(await dispatchTask({...raw,status:'in-progress'},{durableOwnerRead:h.restart()})).toMatchObject({success:false,terminal:true});expect(h.reads()).toBe(0);
 });
 it('denies tampered signature or request scope; no arbitrary operation, args, write or shell',async()=>{
  const denied=harness();denied.revoke();await expect(denied.admit()).rejects.toThrow(/grant required/);expect(denied.reads()).toBe(0);
  const h=harness();for(const g of [{...base,operation:'write'},{...base,plugin:'git',operation:'credential-helper'},{...base,args:['--all']},{...base,workspace:'wrong'}])await expect(h.admit(g)).rejects.toThrow(/grant required/);
  await expect(h.admit(base,{...requestScope,session:'other'})).rejects.toThrow(/grant required/);
  await expect(h.admit({...base,requestId:'changed'},requestScope,sig(grantBytes(base)))).rejects.toThrow(/grant required/);expect(h.reads()).toBe(0);
 });
 it('revocation and expiry deny before or after owner call, no result committed',async()=>{
  const h=harness();const a=await h.admit();const t=(await transitionTaskStatus(queueDir,a.task,'in-progress',{expectedStatus:'pending'})).task;h.advance(11000);
  expect(await dispatchTask(t,{durableOwnerRead:h.restart()})).toMatchObject({success:false,terminal:true});expect(h.reads()).toBe(0);
  expect((await transitionTaskStatus(queueDir,t,'failed',{expectedStatus:'in-progress'})).success).toBe(true);expect((await retryTask(queueDir,t.slug)).success).toBe(false);
  const k=harness(),b=await k.admit({...base,requestId:'request-2'});const u=(await transitionTaskStatus(queueDir,b.task,'in-progress',{expectedStatus:'pending'})).task;k.midReadRevoke();
  expect(await dispatchTask(u,{durableOwnerRead:k.restart()})).toMatchObject({success:false,terminal:true});expect(k.reads()).toBe(1);
 });
 it('cancellation and malformed result cannot be replaced with success; readback checks signature and current owner',async()=>{
  const h=harness();const first=await h.admit();const t=(await transitionTaskStatus(queueDir,first.task,'in-progress',{expectedStatus:'pending'})).task;
  const result=await dispatchTask(t,{durableOwnerRead:h.restart()});expect((await transitionTaskStatus(queueDir,t,'completed',{expectedStatus:'in-progress'})).success).toBe(false);
  expect((await cancelTask(queueDir,t.slug)).success).toBe(true);expect((await transitionTaskStatus(queueDir,t,'completed',{expectedStatus:'in-progress',completionReceipt:result.completionReceipt})).success).toBe(false);
  const b=await h.admit({...base,requestId:'request-2'});const u=(await transitionTaskStatus(queueDir,b.task,'in-progress',{expectedStatus:'pending'})).task;
  const r=await dispatchTask(u,{durableOwnerRead:h.restart()});expect((await transitionTaskStatus(queueDir,u,'completed',{expectedStatus:'in-progress',completionReceipt:r.completionReceipt})).success).toBe(true);
  const stored=getTask(queueDir,u.slug);await expect(h.restart().readResult(stored,{...requestScope,principal:'other'})).rejects.toThrow(/grant required/);
  stored.completion_receipt.receipt.text='fake';await expect(h.restart().readResult(stored,requestScope)).rejects.toThrow(/grant required/);
  h.revoke();await expect(h.restart().readResult(getTask(queueDir,u.slug),requestScope)).rejects.toThrow(/grant required/);
 });
});
