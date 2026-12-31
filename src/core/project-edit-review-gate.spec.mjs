import { test } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {projectEditReviewDecision as decide} from './project-edit-review-gate.mjs';
test('owner contract receives actual session + file targets and denies missing/foreign verdicts',async t=>{
 const d=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'review-gate-')));
 t.onTestFinished(()=>fs.rmSync(d,{recursive:true,force:true}));
 execFileSync('git',['-C',d,'init'],{stdio:'ignore'});
 const input={tool:'write',cwd:d,path:'a.mjs'};
 const load=async(plugin,module,{projectRoot})=>({checkEditReview(x){assert.equal(plugin,'project-manager');assert.equal(module,'edit-review');assert.equal(projectRoot,d);return {allowed:x.sessionId==='native'&&x.paths.every(p=>p===path.join(d,'a.mjs'))};}});
 assert.equal((await decide(input,{},'native',{load})).allowed,true);
 assert.equal((await decide(input,{},'foreign',{load})).allowed,false);
 assert.equal((await decide(input,{},null,{load})).allowed,false);
 assert.equal((await decide({...input,path:undefined},{},'native',{load})).allowed,false);
 assert.equal((await decide(input,{tool_input:'*** Begin Patch\n*** Update File: b.mjs\n*** End Patch'},'native',{load})).allowed,false);
 assert.equal(await decide({tool:'read',path:'a.mjs',cwd:d},{},'native',{load}),null);
});

test('invalid nested Git marker cannot hide a genuine owner',async t=>{
 const d=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'review-gate-parent-')));
 t.onTestFinished(()=>fs.rmSync(d,{recursive:true,force:true}));
 execFileSync('git',['-C',d,'init'],{stdio:'ignore'});
 const nested=path.join(d,'nested');fs.mkdirSync(nested);fs.writeFileSync(path.join(nested,'.git'),'gitdir: missing');
 let called=false;
 const load=async(_plugin,_module,{projectRoot})=>({checkEditReview(args){called=true;assert.equal(projectRoot,d);assert.deepEqual(args.paths,[path.join(nested,'a.mjs')]);return {allowed:false};}});
 const denied=await decide({tool:'write',cwd:nested,path:'a.mjs'},{},'native',{load});
 assert.equal(denied.allowed,false);assert.equal(called,true);
});
