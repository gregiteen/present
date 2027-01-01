import { it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cliReturn, describeRoute, cacheReturn, ensurePrivatePresentDir } from './cli-return-context.mjs';

const roots = [];
function setup(){
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'cli-return-'));
  roots.push(home);
  fs.mkdirSync(path.join(home,'.present'),{mode:0o700});
  return home;
}
afterEach(()=>{ for(const home of roots.splice(0))fs.rmSync(home,{recursive:true,force:true}); });
it('keeps secrets and unregistered arguments out of receipts',()=>{
  const home=setup();
  const route=describeRoute({id:'sample',cli:{command:'sample',subcommands:[{name:'read',examples:['PRIVATE']}] }},'PRIVATE',false);
  const data=cliReturn({home,command:'PRIVATE',exitCode:3,durationMs:7});
  expect(JSON.stringify({route,data})).not.toContain('PRIVATE');
  expect(data.exitCode).toBe(3);
  expect(data.systemMonitor.state).toBe('unavailable');
  expect(data.execution_authorized).toBe(false);
});
it('withholds stale capacity and reports failed deliveries without peer details',()=>{
  const home=setup(), now=Date.now(), observedAt=new Date(now-181000).toISOString();
  const log=path.join(home,'.agent/skills/total-recall/logs');
  fs.mkdirSync(log,{recursive:true});
  fs.writeFileSync(path.join(log,'system-monitor-capacity-local.json'),JSON.stringify({schemaVersion:1,observedAt,sample:{observedAt,hostname:'PRIVATE',cores:22}}),{mode:0o600});
  fs.writeFileSync(path.join(home,'.present/distribution.json'),JSON.stringify({schema:1,generatedAt:new Date(now).toISOString(),statuses:[{host:'PRIVATE',ok:false}]}),{mode:0o600});
  const data=cliReturn({home,now,command:'status',exitCode:0,durationMs:9});
  expect(data.systemMonitor.state).toBe('stale');
  expect(data.systemMonitor.metrics).toBeUndefined();
  expect(data.semanticMesh.projectionDelivery.failed).toBe(1);
  expect(JSON.stringify(data)).not.toContain('PRIVATE');
});
it('never follows a symlink as the private return directory',()=>{
  const home=setup(), other=setup();
  fs.symlinkSync(other,path.join(home,'.present/cli-returns'));
  cacheReturn(home,{});
  expect(fs.readdirSync(other)).toEqual(['.present']);
});
it('keeps stdout stable and emits a receipt for success and errors',()=>{
  const home=setup();
  function run(args,mode){
    return spawnSync(process.execPath,['bin/total-recall.mjs',...args],{encoding:'utf8',env:{...process.env,HOME:home,PRESENT_RETURN_CONTEXT:mode},stdio:['ignore','pipe','pipe','pipe']});
  }
  const old=run(['--version'],'off'), rich=run(['--version'],'fd3');
  expect(rich.status).toBe(0);
  expect(rich.stdout).toEqual(old.stdout);
  expect(JSON.parse(rich.output[3]).exitCode).toBe(0);
  const bad=run(['tr-preflight','--head','1'],'fd3');
  expect(bad.status).toBe(1);
  expect(JSON.parse(bad.output[3]).exitCode).toBe(1);
});
it('writes only one private slot per invocation by default',()=>{
  const home=setup();
  const r=spawnSync(process.execPath,['bin/total-recall.mjs','--version'],{env:{...process.env,HOME:home,PRESENT_RETURN_CONTEXT:''}});
  const file=path.join(home,'.present/cli-returns',String(r.pid%64)+'.json');
  expect(JSON.parse(fs.readFileSync(file)).pid).toBe(r.pid);
  expect(fs.statSync(file).mode&0o077).toBe(0);
});
it('provisions a private ~/.present directory during initialization and refuses symlinks',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'cli-return-init-'));
  roots.push(root);
  const cleanHome=path.join(root,'clean');
  fs.mkdirSync(cleanHome);
  expect(ensurePrivatePresentDir(cleanHome)).toBe(true);
  expect(fs.lstatSync(path.join(cleanHome,'.present')).isDirectory()).toBe(true);
  expect(fs.statSync(path.join(cleanHome,'.present')).mode&0o077).toBe(0);
  const linkedHome=path.join(root,'linked'), target=setup();
  fs.mkdirSync(linkedHome);
  fs.symlinkSync(target,path.join(linkedHome,'.present'));
  expect(ensurePrivatePresentDir(linkedHome)).toBe(false);
});
