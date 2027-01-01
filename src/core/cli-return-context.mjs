import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { readPresentSnapshot } from './present-attention.mjs';
import { CLI_COMMANDS } from './cli-commands.mjs';
import { DEFAULT_PLUGIN_IDS } from './default-plugins.mjs';

let activePlugin;
const safeToken = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(value) ? value : null;
export function describeRoute(manifest, action, help) {
  const cli = manifest?.cli;
  const ops = Array.isArray(cli?.subcommands) ? cli.subcommands : [];
  const op = ops.find(entry => entry?.name === action && safeToken(action));
  const effect = ['read','write','destructive','network'].includes(op?.effect) ? op.effect : null;
  return {
    owner:safeToken(manifest?.id), namespace:safeToken(cli?.command),
    version:typeof manifest?.version === 'string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(manifest.version) ? manifest.version : null,
    operation:safeToken(op?.name), help, declaredEffect:effect,
    sensitive:typeof op?.sensitive_output === 'boolean' ? op.sensitive_output : null,
    mutatesSsss:typeof op?.mutates_ssss === 'boolean' ? op.mutates_ssss : null,
    format:['json','text','stream','jsonl'].includes(op?.output) ? op.output : null,
    returns:op?.returns && typeof op.returns === 'object' ? Object.keys(op.returns).filter(safeToken).slice(0,24) : [],
    metadataMissing:['when_to_use','returns','mutates_ssss','examples','next_commands'].filter(k=>op?.[k] == null),
    declaredOperations:ops.length,
  };
}
export function notePluginRoute(manifest, action, help) {
  try { activePlugin = describeRoute(manifest,action,help); } catch { activePlugin = undefined; }
}

const privateOwner = st => typeof process.getuid === 'function' &&
  st.uid === process.getuid() && !(st.mode & 0o077);
const privateDir = dir => {
  const st = fs.lstatSync(dir);
  return st.isDirectory() && privateOwner(st);
};
function cached(file, max = 65536) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || !privateOwner(st) || st.size > max) return;
    const bytes = Buffer.alloc(st.size);
    if (fs.readSync(fd, bytes, 0, st.size, 0) === st.size) return JSON.parse(bytes.toString());
  } catch { /* optional cache */ }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
function freshness(value, now, ttl) {
  const stamp = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(stamp) || stamp > now) return { state: 'unavailable' };
  return { state: now - stamp >= ttl ? 'stale' : 'observed',
    observedAt: new Date(stamp).toISOString(), ageMs: now - stamp, ttlMs: ttl };
}
function capacity(home, now) {
  const data = cached(path.join(home,'.agent','skills','total-recall','logs','system-monitor-capacity-local.json'));
  if (data?.schemaVersion !== 1 || data.sample?.observedAt !== data.observedAt) return {state:'unavailable'};
  const status = freshness(data.observedAt, now, 180000);
  if (status.state !== 'observed') return status;
  const metrics = {};
  for (const key of ['cores','loadPerCore','memoryTotal','memoryFree','swapUsed','swapTotal','diskFree','diskTotal','runningManagedJobs']) {
    const v = data.sample[key];
    if (Number.isFinite(v) && v >= 0 && (key === 'loadPerCore' || Number.isSafeInteger(v))) metrics[key] = v;
  }
  if (Object.keys(metrics).length !== 9) status.state = Object.keys(metrics).length ? 'partial' : 'unavailable';
  return {...status, metrics};
}
function distribution(dir, file, now) {
  const data = cached(path.join(dir,file));
  if (data?.schema !== 1 || !Array.isArray(data.statuses)) return {state:'unavailable'};
  const result = freshness(data.generatedAt, now, 300000);
  if (result.state !== 'observed') return result;
  const rows = data.statuses;
  const delivered = rows.filter(r => r?.ok === true).length;
  const failed = rows.filter(r => r?.ok === false).length;
  return {...result, peers:rows.length, delivered, failed, unknown:rows.length-delivered-failed};
}
export function cliReturn({home=os.homedir(), now=Date.now(), exitCode, command, durationMs}) {
  const dir = path.join(home,'.present');
  let view, local = false;
  try {
    local = privateDir(dir);
    if (local) view = readPresentSnapshot({home,now});
  } catch { /* absent projections never block a return */ }
  const absent = {state:'unavailable'};
  const mesh = local ? distribution(dir,'distribution.json',now) : absent;
  const facts = local ? distribution(dir,'facts-distribution.json',now) : absent;
  const known = Object.hasOwn(CLI_COMMANDS,command) || DEFAULT_PLUGIN_IDS.includes(command);
  const resources = process.resourceUsage();
  return {
    schema: 'present.cli.return.v1', invocation: randomUUID(), pid:process.pid,
    command:activePlugin?.namespace ?? (known ? command : null), route:activePlugin ?? null, exitCode, durationMs, completedAt:new Date(now).toISOString(),
    execution_authorized:false,
    process:{ userCpuUs:resources.userCPUTime, systemCpuUs:resources.systemCPUTime,
      peakRssKiB:resources.maxRSS, fsReads:resources.fsRead, fsWrites:resources.fsWrite },
    systemMonitor:capacity(home,now), system:view?.channels.system ?? absent,
    semanticMesh:{source:'local-projections', reachability:view?.channels.mesh ?? absent,
      projectionDelivery:mesh, factDelivery:facts, verifiedFactsCount:view?.verifiedFactsCount ?? null,
      coverage:view?.coverage ?? 'unavailable', snapshotAt:view?.generatedAt ?? null,
      snapshotAgeMs:view?.ageMs ?? null},
  };
}

// Private, replaceable diagnostics only. Never capture payloads, paths or arguments.
export function ensurePrivatePresentDir(home = os.homedir()) {
  const root = path.join(home,'.present');
  try { fs.mkdirSync(root,{mode:0o700}); } catch (e) { if (e.code !== 'EEXIST') return false; }
  try { return privateDir(root); } catch { return false; }
}
export function cacheReturn(home, receipt) {
  const root = path.join(home,'.present');
  if (!privateDir(root)) return;
  const dir = path.join(root,'cli-returns');
  try { fs.mkdirSync(dir,{mode:0o700}); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  if (!privateDir(dir)) return;
  const target = path.join(dir,String(process.pid % 64)+'.json');
  const tmp = path.join(dir,randomUUID()+'.tmp');
  fs.writeFileSync(tmp,JSON.stringify(receipt)+'\n',{mode:0o600,flag:'wx'});
  try { fs.renameSync(tmp,target); } finally { fs.rmSync(tmp,{force:true}); }
}
export function installCliReturn() {
  const mode = process.env.PRESENT_RETURN_CONTEXT;
  if (mode === 'off') return;
  const command = process.argv[2];
  const home = os.homedir();
  process.once('exit', exitCode => {
    try {
      const data = cliReturn({home,command,exitCode,durationMs:Math.round(process.uptime()*1000)});
      if (mode === 'stderr' || mode === 'fd3') fs.writeSync(mode === 'fd3'?3:2, JSON.stringify(data)+'\n');
      else cacheReturn(home,data);
    } catch { /* reporting must never change a command's outcome */ }
  });
}
