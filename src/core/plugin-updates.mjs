/** Automatic maintenance keeps every installed plugin current with the source it was installed from. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { discoverPlugins, globalPluginsDir, listBundledPlugins } from './plugin-loader.mjs';
import { describePlugin, emit, isGitSource, patchPluginRecord, readPluginRecord, recordPath, vaultFor } from './plugin-store.mjs';
import { hashPluginDir } from './plugin-bundle.mjs';
import { DEFAULT_PLUGIN_IDS } from './default-plugins.mjs';
import { comparePackageVersions } from './package-version.mjs';
import { localServerUrl } from './running-server.mjs';
import { detectSupervisor } from './server-restart.mjs';
import { findVfsDocumentByPath } from './vfs-documents.mjs';
import { writeVfsDocument } from './ssss-operation-service.mjs';

const execFileAsync = promisify(execFile);
const sha256Hex = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const SYSTEMD_SERVER_UNITS = ['total-recall-server.service', 'present-server.service'];

/** The commit a git source's default branch points at now. */
export async function remoteGitHead(ref) {
  const { stdout } = await execFileAsync('git', ['ls-remote', '--', ref, 'HEAD'], { timeout: 30_000 });
  const commit = stdout.split(/\s/)[0];
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`No HEAD commit advertised by ${ref}`);
  return commit;
}

async function peerSha({ id, ref }) {
  const { listPeerPlugins } = await import('./plugin-peers.mjs');
  const host = ref.slice('peer:'.length, ref.lastIndexOf('/'));
  const { peers } = await listPeerPlugins();
  const peer = peers.find(p => p.hostname === host || p.ip === host);
  if (!peer) throw new Error(`Mesh peer '${host}' is not reachable`);
  const offered = (peer.plugins || []).find(p => p.id === id);
  if (!offered?.sha256) throw new Error(`Mesh peer '${host}' no longer shares '${id}'`);
  return offered.sha256;
}

async function gitOut(dir, args, timeout = 30_000) {
  const { stdout } = await execFileAsync('git', ['-C', dir, ...args], { timeout });
  return stdout.trim();
}

/**
 * Whether a linked plugin's checkout can be fast-forwarded safely. Only a work tree whose root is
 * the plugin, on its upstream's default branch, with no uncommitted tracked changes and nothing
 * unpushed qualifies; anything else is left to its owner. Fetches the upstream; changes nothing else.
 */
export async function inspectLinkedCheckout(dir, { run = gitOut } = {}) {
  let root;
  try { root = await run(dir, ['rev-parse', '--show-toplevel']); } catch { return { reason: 'not a git checkout' }; }
  if (fs.realpathSync(root) !== fs.realpathSync(dir)) return { reason: 'not a git checkout' };
  let branch;
  try { branch = await run(dir, ['symbolic-ref', '--short', '-q', 'HEAD']); } catch { return { reason: 'detached HEAD' }; }
  let upstream;
  try { upstream = await run(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']); } catch { return { reason: 'no upstream' }; }
  const remote = upstream.slice(0, upstream.indexOf('/'));
  if (!remote || upstream.slice(remote.length + 1) !== branch) return { reason: 'not on the default branch' };
  try {
    const advertised = await run(dir, ['ls-remote', '--symref', remote, 'HEAD'], 60_000);
    const defaultBranch = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(advertised)?.[1];
    if (defaultBranch && defaultBranch !== branch) return { reason: 'not on the default branch' };
    await run(dir, ['fetch', '-q', remote, branch], 60_000);
  } catch {
    return { reason: 'upstream unreachable' };
  }
  if (await run(dir, ['status', '--porcelain', '--untracked-files=no'])) return { reason: 'uncommitted changes' };
  const [ahead, behind] = (await run(dir, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}'])).split(/\s+/).map(Number);
  if (ahead > 0) return { reason: 'unpushed commits' };
  if (!behind) return { reason: 'up to date' };
  return { behind, from: await run(dir, ['rev-parse', 'HEAD']), to: await run(dir, ['rev-parse', '@{upstream}']) };
}

/**
 * Compare an installed default plugin with the copy this package ships.
 * `current` same bytes; `behind` / `ahead` by version; `differs` same version, other bytes
 * (an edited copy, or one installed from its owner's checkout); `unknown` when the package
 * ships no such plugin or either side cannot be read.
 */
export function defaultPackageState(plugin, bundled = listBundledPlugins) {
  try {
    const shipped = bundled().find(p => p.id === plugin.id && p.valid);
    if (!shipped) return { package_state: 'unknown' };
    const versions = { package_version: shipped.manifest.version };
    const installed = plugin.sha256 || hashPluginDir(plugin.dir).sha256;
    if (hashPluginDir(shipped.dir).sha256 === installed) return { package_state: 'current', ...versions };
    const order = comparePackageVersions(plugin.version, shipped.manifest.version);
    return { package_state: order === -1 ? 'behind' : order === 1 ? 'ahead' : 'differs', ...versions };
  } catch {
    return { package_state: 'unknown' };
  }
}

/**
 * Decide whether one installed plugin is behind its source.
 * Returns { status, install? } where install is the source to reinstall from.
 */
export async function checkPlugin(plugin, { gitHead = remoteGitHead, peerHash = peerSha, bundled = listBundledPlugins, linkedCheckout = inspectLinkedCheckout } = {}) {
  const { id, source } = plugin;
  // The filesystem decides, not the record: a linked plugin is its owner's checkout (often
  // recorded long ago as a copy). It is never replaced; a clean checkout that is only behind its
  // upstream is fast-forwarded, so install clones nobody develops in do not drift.
  if (plugin.linked || source?.kind === 'link') {
    const ref = source?.ref || plugin.dir;
    const state = await linkedCheckout(plugin.dir);
    return state.behind ? { status: 'linked-behind', ref, behind: state.behind, from: state.from, to: state.to } : { status: 'linked', ref, reason: state.reason };
  }
  if (DEFAULT_PLUGIN_IDS.includes(id) && source?.kind !== 'git') {
    return { status: 'package', ...defaultPackageState(plugin, bundled) };
  }
  // A copy that records itself (or nothing) as its source has no upstream to follow.
  if (!source?.ref || (source.kind === 'local' && path.resolve(source.ref) === path.resolve(plugin.dir))) {
    return { status: 'unmanaged', error: 'No install source recorded; reinstall it from its git repository or a mesh peer with --replace to keep it updated' };
  }
  switch (source.kind) {
    case 'public':
      // A public share link pins one content hash by design.
      return { status: 'pinned', ref: source.ref };
    case 'bundled': {
      const shipped = bundled().find(p => p.id === id);
      if (!shipped) return { status: 'failed', error: `Bundled plugin '${id}' is no longer shipped in this package; reinstall it from its git repository with: total-recall plugin install <git-url> --global --replace` };
      return hashPluginDir(shipped.dir).sha256 === plugin.installed_sha256 ? { status: 'current' } : { status: 'behind', install: id };
    }
    case 'git': {
      if (source.pinned) return { status: 'pinned', ref: source.ref, commit: source.commit };
      const head = await gitHead(source.ref);
      return head === source.commit ? { status: 'current', commit: head } : { status: 'behind', install: source.ref, from: source.commit || null, to: head };
    }
    case 'peer': {
      const sha = await peerHash({ id, ref: source.ref });
      return sha === plugin.installed_sha256 ? { status: 'current' } : { status: 'behind', install: source.ref, from: plugin.installed_sha256, to: sha };
    }
    case 'local': {
      if (!source.ref || !fs.existsSync(source.ref)) {
        return { status: 'failed', error: `Installed from a directory that no longer exists (${source.ref}); reinstall it from its git repository or a mesh peer with --replace` };
      }
      return hashPluginDir(source.ref).sha256 === plugin.installed_sha256 ? { status: 'current' } : { status: 'behind', install: source.ref };
    }
    default:
      return { status: 'failed', error: `Plugin '${id}' has no recorded install source` };
  }
}

const routerPathString = (entry) => (typeof entry === 'string' ? entry : entry?.module || '');

export function declaresHttpRouters(manifest) {
  return Array.isArray(manifest?.runtime?.routers) && manifest.runtime.routers.some((entry) => Boolean(routerPathString(entry)));
}

function declaredRouters(manifest) {
  if (!Array.isArray(manifest?.runtime?.routers)) return [];
  return manifest.runtime.routers.map(routerPathString).filter(Boolean);
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

export function detectServingRuntime({
  brainDir,
  env = process.env,
  supervisor = detectSupervisor,
  exec = spawnSync,
  isAlive = isPidAlive,
} = {}) {
  const resolvedBrainDir = brainDir || path.dirname(globalPluginsDir());
  const pidFile = path.join(resolvedBrainDir, 'server.pid');
  try {
    if (fs.existsSync(pidFile)) {
      const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      if (isAlive(pid)) {
        return {
          serving: true,
          pid,
          url: localServerUrl({ brainDir: resolvedBrainDir, env }),
          supervisor: supervisor(pid),
        };
      }
    }
  } catch { /* fall through to systemd check */ }

  if (!env._TR_TEST_AGENT_DIR && process.platform === 'linux') {
    for (const unit of SYSTEMD_SERVER_UNITS) {
      const res = exec('systemctl', ['show', '-p', 'ActiveState', '-p', 'MainPID', unit], {
        encoding: 'utf8',
        timeout: 5_000,
      });
      if (res?.status !== 0 || !res.stdout) continue;
      const active = /^ActiveState=active$/m.test(res.stdout);
      const pid = Number(/^MainPID=(\d+)$/m.exec(res.stdout)?.[1] || 0);
      if (active && pid > 0) {
        return {
          serving: true,
          pid,
          url: localServerUrl({ brainDir: resolvedBrainDir, env }),
          supervisor: {
            supervised: true,
            kind: 'systemd',
            label: unit,
            scope: 'system',
            reason: `systemd system unit ${unit} owns pid ${pid}`,
          },
        };
      }
    }
  }
  return { serving: false, pid: null, url: null, supervisor: null };
}

async function gitShowBuffer(dir, spec) {
  const { stdout } = await execFileAsync('git', ['-C', dir, 'show', spec], {
    encoding: 'buffer',
    maxBuffer: 16 * 1024 * 1024,
    timeout: 30_000,
  });
  return stdout;
}

async function inspectTargetRouterIdentity(plugin, verdict, { bundled = listBundledPlugins } = {}) {
  if (plugin.activation?.enabled === false) return { activeRouter: false };
  const currentRouters = declaredRouters(plugin.manifest);

  if (verdict.status === 'linked-behind') {
    let targetManifest = null;
    try {
      targetManifest = JSON.parse((await gitShowBuffer(plugin.dir, `${verdict.to}:plugin.json`)).toString('utf8'));
    } catch { /* unreadable target manifest fails later if merged */ }
    const targetRouters = declaredRouters(targetManifest);
    const routers = [...new Set([...currentRouters, ...targetRouters])];
    if (!routers.length) return { activeRouter: false };
    const toTree = await gitOut(plugin.dir, ['rev-parse', `${verdict.to}^{tree}`]);
    const routerHashes = {};
    for (const rel of targetRouters) {
      const normalized = rel.replace(/^\.\//, '');
      const buf = await gitShowBuffer(plugin.dir, `${verdict.to}:${normalized}`);
      routerHashes[normalized] = sha256Hex(buf);
    }
    return {
      activeRouter: true,
      kind: 'linked-git',
      routers,
      targetRouters,
      fromCommit: verdict.from,
      toCommit: verdict.to,
      fromVersion: plugin.version || null,
      toVersion: targetManifest?.version || null,
      fromSha256: hashPluginDir(plugin.dir).sha256,
      toTree,
      routerHashes,
    };
  }

  if (verdict.status === 'behind') {
    let targetManifest = null;
    let targetDir = null;
    if (plugin.source?.kind === 'bundled') {
      targetDir = bundled().find((item) => item.id === plugin.id)?.dir || null;
    } else if (plugin.source?.kind === 'local' && plugin.source.ref && fs.existsSync(plugin.source.ref)) {
      targetDir = plugin.source.ref;
    }
    if (targetDir && fs.existsSync(path.join(targetDir, 'plugin.json'))) {
      try { targetManifest = JSON.parse(fs.readFileSync(path.join(targetDir, 'plugin.json'), 'utf8')); } catch {}
    }
    const targetRouters = declaredRouters(targetManifest);
    const routers = [...new Set([...currentRouters, ...targetRouters])];
    if (!routers.length) return { activeRouter: false };
    const routerHashes = {};
    if (targetDir) {
      for (const rel of targetRouters) {
        const normalized = rel.replace(/^\.\//, '');
        const file = path.join(targetDir, normalized);
        if (fs.existsSync(file)) routerHashes[normalized] = sha256Hex(fs.readFileSync(file));
      }
    }
    return {
      activeRouter: true,
      kind: plugin.source?.kind || 'copy',
      installSource: verdict.install,
      routers,
      targetRouters,
      fromCommit: verdict.from ?? plugin.source?.commit ?? null,
      toCommit: verdict.to ?? null,
      fromVersion: plugin.version || null,
      toVersion: targetManifest?.version || null,
      fromSha256: hashPluginDir(plugin.dir).sha256,
      toTree: null,
      routerHashes,
    };
  }

  return { activeRouter: false };
}

function sameActivationIdentity(left, right) {
  if (!left || !right) return false;
  return left.kind === right.kind
    && left.from_commit === right.from_commit
    && left.to_commit === right.to_commit
    && left.from_sha256 === right.from_sha256
    && left.to_tree === right.to_tree
    && JSON.stringify(left.router_hashes || {}) === JSON.stringify(right.router_hashes || {});
}

async function stageRouterActivation(found, target, runtime) {
  const existing = readPluginRecord(found)?.pending_router_activation || null;
  const candidate = {
    plugin_id: found.id,
    kind: target.kind,
    from_commit: target.fromCommit || null,
    to_commit: target.toCommit || null,
    from_version: target.fromVersion || null,
    to_version: target.toVersion || null,
    from_sha256: target.fromSha256,
    to_tree: target.toTree || null,
    routers: target.routers,
    router_hashes: target.routerHashes || {},
    supervisor: runtime?.supervisor ? {
      kind: runtime.supervisor.kind || null,
      label: runtime.supervisor.label || null,
      scope: runtime.supervisor.scope || null,
    } : null,
    staged_at: new Date().toISOString(),
  };
  if (sameActivationIdentity(existing, candidate)) return existing;
  await patchPluginRecord(found, { pending_router_activation: candidate });
  await emit(vaultFor(found), found.id, 'activation_staged', candidate);
  return candidate;
}

function backupFilesPreservingInodes(realDir, relativePaths) {
  let txDir;
  try {
    txDir = fs.mkdtempSync(path.join(path.dirname(realDir), '.router-tx-'));
  } catch {
    txDir = fs.mkdtempSync(path.join(path.dirname(globalPluginsDir()), '.router-tx-'));
  }
  const entries = [];
  for (const rawRel of [...new Set(['plugin.json', ...relativePaths])]) {
    const rel = rawRel.replace(/^\.\//, '');
    const full = path.join(realDir, rel);
    if (!fs.existsSync(full)) {
      entries.push({ rel, existed: false });
      continue;
    }
    const stat = fs.statSync(full);
    const backup = path.join(txDir, rel);
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    let hardlinked = false;
    try {
      fs.linkSync(full, backup);
      hardlinked = true;
    } catch {
      fs.copyFileSync(full, backup);
    }
    entries.push({ rel, existed: true, backup, hardlinked, atimeSec: stat.atimeMs / 1000, mtimeSec: stat.mtimeMs / 1000 });
  }
  return {
    restore() {
      for (const item of entries) {
        const full = path.join(realDir, item.rel);
        if (!item.existed) {
          fs.rmSync(full, { force: true });
          continue;
        }
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.rmSync(full, { force: true });
        if (!item.hardlinked) {
          try { fs.utimesSync(item.backup, item.atimeSec, item.mtimeSec); } catch {}
        }
        fs.renameSync(item.backup, full);
      }
    },
    cleanup() {
      fs.rmSync(txDir, { recursive: true, force: true });
    },
  };
}

function assertRouterHashesOnDisk(dir, routerHashes = {}) {
  for (const [rel, expectedHash] of Object.entries(routerHashes)) {
    const file = path.join(dir, rel);
    if (!fs.existsSync(file)) throw new Error(`Expected router file '${rel}' is missing after update`);
    const actual = sha256Hex(fs.readFileSync(file));
    if (actual !== expectedHash) {
      throw new Error(`Router file '${rel}' SHA-256 mismatch (expected ${expectedHash}, observed ${actual})`);
    }
  }
}

async function verifyActivatedHttpRoute({ plugin, manifest, runtime, activation, expectedToSha256, fetchImpl = fetch }) {
  const diskBeforeProbe = hashPluginDir(plugin.dir).sha256;
  if (diskBeforeProbe !== expectedToSha256) {
    throw new Error(`Plugin '${plugin.id}' directory hash drifted before HTTP verification (expected ${expectedToSha256}, observed ${diskBeforeProbe})`);
  }
  if (typeof activation.verifyHttp === 'function') {
    const verdict = await activation.verifyHttp({
      id: plugin.id,
      dir: plugin.dir,
      manifest,
      runtime,
      sha256: expectedToSha256,
    });
    if (verdict === false || verdict?.ok === false) {
      throw new Error(verdict?.error || `HTTP route verification failed for '${plugin.id}'`);
    }
  } else {
    const baseUrl = activation.baseUrl || runtime?.url;
    if (!baseUrl) {
      throw new Error(`Serving HTTP URL is required to verify activated router plugin '${plugin.id}'`);
    }
    const timeoutMs = activation.timeoutMs || 10_000;
    const healthRes = await fetchImpl(new URL('/health', baseUrl), { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    if (!healthRes.ok) {
      throw new Error(`Serving runtime /health failed after activating '${plugin.id}' (HTTP ${healthRes.status})`);
    }
    const routePath = activation.routePath || (manifest?.ui?.home ? `/api/plugins/${plugin.id}/ui/${manifest.ui.home}` : '/health');
    const routeRes = await fetchImpl(new URL(routePath, baseUrl), { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    if (routeRes.status === 503 || routeRes.status >= 500) {
      let detail = '';
      try {
        const body = await routeRes.json();
        if (body?.error) detail = `: ${body.error}`;
      } catch {}
      throw new Error(`HTTP route '${routePath}' failed after activating '${plugin.id}' (HTTP ${routeRes.status}${detail})`);
    }
    if (typeof activation.expectedStatus === 'number' && routeRes.status !== activation.expectedStatus) {
      throw new Error(`HTTP route '${routePath}' returned HTTP ${routeRes.status} (expected ${activation.expectedStatus})`);
    }
    if (Array.isArray(activation.expectedStatuses) && !activation.expectedStatuses.includes(routeRes.status)) {
      throw new Error(`HTTP route '${routePath}' returned HTTP ${routeRes.status} (expected ${activation.expectedStatuses.join('/')})`);
    }
  }
  const diskAfterProbe = hashPluginDir(plugin.dir).sha256;
  if (diskAfterProbe !== expectedToSha256) {
    throw new Error(`Plugin '${plugin.id}' directory hash drifted during HTTP verification (expected ${expectedToSha256}, observed ${diskAfterProbe})`);
  }
}

function validateActivationLedger(found, target, staged, activation) {
  if (activation.requireStaged === true && !staged) {
    throw new Error(`Stale or missing router activation ledger for '${found.id}': stage the candidate first`);
  }
  if (staged) {
    if (staged.from_sha256 && staged.from_sha256 !== target.fromSha256) {
      throw new Error(`Stale router activation ledger for '${found.id}': installed SHA-256 changed since staging`);
    }
    if (staged.from_commit && staged.from_commit !== target.fromCommit) {
      throw new Error(`Stale router activation ledger for '${found.id}': installed commit changed since staging`);
    }
    if (staged.to_commit && target.toCommit && staged.to_commit !== target.toCommit) {
      throw new Error(`Stale router activation ledger for '${found.id}': upstream commit moved from ${staged.to_commit} to ${target.toCommit}`);
    }
  }
  if (activation.expectedFromSha256 && activation.expectedFromSha256 !== target.fromSha256) {
    throw new Error(`Stale router activation ledger for '${found.id}': expected fromSha256 ${activation.expectedFromSha256}, observed ${target.fromSha256}`);
  }
  if (activation.expectedFromCommit && activation.expectedFromCommit !== target.fromCommit) {
    throw new Error(`Stale router activation ledger for '${found.id}': expected fromCommit ${activation.expectedFromCommit}, observed ${target.fromCommit}`);
  }
  if (activation.expectedToCommit && activation.expectedToCommit !== target.toCommit) {
    throw new Error(`Stale router activation ledger for '${found.id}': expected toCommit ${activation.expectedToCommit}, observed ${target.toCommit}`);
  }
}

async function lockRouterDir(dir) {
  const { acquireBrainUpdateLock, brainUpdateLockPath } = await import('./brain-updates.mjs');
  const lock = brainUpdateLockPath(dir);
  const fd = acquireBrainUpdateLock(lock, { waitMs: 0 });
  return () => {
    try { fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(lock); } catch {}
  };
}

async function executeTransactionalRouterUpdate({
  found,
  plugin,
  target,
  runtime,
  activation,
  root,
  automatic,
  install,
}) {
  if (!activation || activation.approved !== true || typeof activation.activate !== 'function') {
    throw new Error(`Owner-approved service activation handoff is required to update serving router plugin '${found.id}'`);
  }
  const existingRecord = readPluginRecord(found);
  validateActivationLedger(found, target, existingRecord?.pending_router_activation || null, activation);
  const ledger = await stageRouterActivation(found, target, runtime);
  const fetchImpl = activation.fetchImpl || fetch;

  if (target.kind === 'linked-git') {
    const realDir = fs.realpathSync(found.dir);
    const unlock = await lockRouterDir(realDir);
    let backup = null;
    let merged = false;
    let activatedService = false;
    try {
      const headNow = await gitOut(realDir, ['rev-parse', 'HEAD']);
      const dirtyNow = await gitOut(realDir, ['status', '--porcelain']);
      const shaNow = hashPluginDir(realDir).sha256;
      if (headNow !== target.fromCommit || dirtyNow || shaNow !== target.fromSha256) {
        throw new Error(`Concurrent checkout changes detected in '${found.id}'; refusing router update`);
      }
      backup = backupFilesPreservingInodes(realDir, target.routers);
      await gitOut(realDir, ['merge', '--ff-only', '-q', target.toCommit], 120_000);
      merged = true;
      const mergedHead = await gitOut(realDir, ['rev-parse', 'HEAD']);
      if (mergedHead !== target.toCommit) {
        throw new Error(`Linked checkout '${found.id}' merged to ${mergedHead} instead of ${target.toCommit}`);
      }
      assertRouterHashesOnDisk(realDir, target.routerHashes);
      const toSha256 = hashPluginDir(realDir).sha256;
      const newManifest = JSON.parse(fs.readFileSync(path.join(realDir, 'plugin.json'), 'utf8'));
      const outcome = await activation.activate({
        id: found.id,
        dir: realDir,
        kind: 'linked-git',
        fromCommit: target.fromCommit,
        toCommit: target.toCommit,
        fromSha256: target.fromSha256,
        toSha256,
        version: newManifest.version,
        routers: target.routers,
        runtime,
        ledger,
      });
      if (outcome?.ok === false) {
        throw new Error(outcome.error || `Service activation rejected for '${found.id}'`);
      }
      activatedService = true;
      await verifyActivatedHttpRoute({
        plugin: found,
        manifest: newManifest,
        runtime,
        activation,
        expectedToSha256: toSha256,
        fetchImpl,
      });
      if ((await gitOut(realDir, ['rev-parse', 'HEAD'])) !== target.toCommit) {
        throw new Error(`Linked checkout '${found.id}' HEAD changed during service activation`);
      }
      assertRouterHashesOnDisk(realDir, target.routerHashes);
      const receipt = {
        from_commit: target.fromCommit,
        to_commit: target.toCommit,
        from_sha256: target.fromSha256,
        to_sha256: toSha256,
        version: newManifest.version,
        activated_at: new Date().toISOString(),
      };
      await patchPluginRecord(found, {
        version: newManifest.version,
        sha256: toSha256,
        pending_router_activation: null,
        last_router_activation: receipt,
      });
      await emit(vaultFor(found), found.id, 'activated', receipt);
      return {
        status: 'linked-updated',
        activated: true,
        previous_version: plugin.version,
        version: newManifest.version,
        from: target.fromCommit,
        to: target.toCommit,
        from_sha256: target.fromSha256,
        to_sha256: toSha256,
      };
    } catch (error) {
      if (merged) {
        try {
          await gitOut(realDir, ['reset', '--hard', '-q', target.fromCommit], 60_000);
          backup?.restore();
          await gitOut(realDir, ['update-index', '-q', '--refresh']).catch(() => {});
        } catch { /* best-effort filesystem rollback */ }
        if (activatedService && typeof activation.rollback === 'function') {
          try {
            await activation.rollback({
              id: found.id,
              dir: realDir,
              kind: 'linked-git',
              fromCommit: target.fromCommit,
              toCommit: target.toCommit,
              fromSha256: target.fromSha256,
              runtime,
              error,
            });
          } catch { /* preserve primary failure */ }
        }
        const restoredSha = hashPluginDir(realDir).sha256;
        const restoredHead = await gitOut(realDir, ['rev-parse', 'HEAD']).catch(() => null);
        const rollbackVerified = restoredSha === target.fromSha256 && restoredHead === target.fromCommit;
        await emit(vaultFor(found), found.id, 'activation_rolled_back', {
          from_commit: target.fromCommit,
          to_commit: target.toCommit,
          from_sha256: target.fromSha256,
          restored_sha256: restoredSha,
          rollback_verified: rollbackVerified,
          error: error.message,
        }).catch(() => {});
        error.rolledBack = rollbackVerified;
      }
      throw error;
    } finally {
      backup?.cleanup();
      unlock();
    }
  }

  // Copied behind router plugin
  const shaNow = hashPluginDir(found.dir).sha256;
  if (shaNow !== target.fromSha256) {
    throw new Error(`Concurrent checkout changes detected in '${found.id}'; refusing router update`);
  }
  const vaultRoot = vaultFor(found);
  const previousDoc = findVfsDocumentByPath(recordPath(found.id), vaultRoot);
  let installResult = null;
  let activatedService = false;
  try {
    installResult = await install(target.installSource, {
      projectRoot: root,
      global: found.scope === 'global',
      replace: true,
      recompile: false,
      automatic,
      ...(isGitSource(String(target.installSource || '')) && target.toCommit ? { commit: target.toCommit } : {}),
      expectedPluginId: found.id,
      expectedSource: plugin.source,
    });
    if (installResult.unchanged) {
      await patchPluginRecord(found, { pending_router_activation: null });
      return {
        status: 'current',
        version: installResult.plugin.version,
        commit: installResult.source?.commit,
      };
    }
    assertRouterHashesOnDisk(found.dir, target.routerHashes);
    const toSha256 = hashPluginDir(found.dir).sha256;
    const newManifest = JSON.parse(fs.readFileSync(path.join(found.dir, 'plugin.json'), 'utf8'));
    const actualRouterHashes = { ...target.routerHashes };
    for (const rel of declaredRouters(newManifest)) {
      const normalized = rel.replace(/^\.\//, '');
      const file = path.join(found.dir, normalized);
      if (fs.existsSync(file)) actualRouterHashes[normalized] = sha256Hex(fs.readFileSync(file));
    }
    const outcome = await activation.activate({
      id: found.id,
      dir: found.dir,
      kind: target.kind,
      fromCommit: target.fromCommit,
      toCommit: installResult.source?.commit || target.toCommit,
      fromSha256: target.fromSha256,
      toSha256,
      version: newManifest.version,
      routers: declaredRouters(newManifest),
      routerHashes: actualRouterHashes,
      runtime,
      ledger,
    });
    if (outcome?.ok === false) {
      throw new Error(outcome.error || `Service activation rejected for '${found.id}'`);
    }
    activatedService = true;
    await verifyActivatedHttpRoute({
      plugin: found,
      manifest: newManifest,
      runtime,
      activation,
      expectedToSha256: toSha256,
      fetchImpl,
    });
    assertRouterHashesOnDisk(found.dir, actualRouterHashes);
    const receipt = {
      from_commit: target.fromCommit,
      to_commit: installResult.source?.commit || target.toCommit || null,
      from_sha256: target.fromSha256,
      to_sha256: toSha256,
      router_hashes: actualRouterHashes,
      version: newManifest.version,
      activated_at: new Date().toISOString(),
    };
    await patchPluginRecord(found, {
      pending_router_activation: null,
      last_router_activation: receipt,
    });
    await emit(vaultRoot, found.id, 'activated', receipt);
    return {
      status: 'updated',
      activated: true,
      previous_version: plugin.version,
      version: installResult.plugin.version,
      ...(installResult.source?.kind === 'git' ? { to: installResult.source.commit } : {}),
      previous_directory: installResult.previousDirectory,
      from_sha256: target.fromSha256,
      to_sha256: toSha256,
    };
  } catch (error) {
    if (installResult?.previousDirectory && fs.existsSync(installResult.previousDirectory)) {
      try {
        fs.rmSync(found.dir, { recursive: true, force: true });
        fs.renameSync(installResult.previousDirectory, found.dir);
        if (previousDoc) {
          await writeVfsDocument(recordPath(found.id), previousDoc.frontmatter, previousDoc.body, {
            actorRole: 'system',
            intent: `Rollback router plugin record ${found.id}`,
            vaultRoot,
          });
        }
      } catch { /* best-effort restore */ }
      if (activatedService && typeof activation.rollback === 'function') {
        try {
          await activation.rollback({
            id: found.id,
            dir: found.dir,
            kind: target.kind,
            fromCommit: target.fromCommit,
            toCommit: target.toCommit,
            fromSha256: target.fromSha256,
            runtime,
            error,
          });
        } catch { /* preserve primary failure */ }
      }
      const restoredSha = hashPluginDir(found.dir).sha256;
      const rollbackVerified = restoredSha === target.fromSha256;
      await emit(vaultRoot, found.id, 'activation_rolled_back', {
        from_commit: target.fromCommit,
        to_commit: target.toCommit,
        from_sha256: target.fromSha256,
        restored_sha256: restoredSha,
        rollback_verified: rollbackVerified,
        error: error.message,
      }).catch(() => {});
      error.rolledBack = rollbackVerified;
    }
    throw error;
  }
}

export function createCliRouterActivation({
  verifyRoute = null,
  expectedStatus,
  timeoutMs = 60_000,
  pollMs = 500,
  exec = spawnSync,
  fetchImpl = fetch,
  uid = process.getuid?.(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const restartUnit = async (runtime) => {
    const sup = runtime?.supervisor;
    if (!sup?.supervised || !sup?.label) {
      throw new Error(`Serving runtime PID ${runtime?.pid ?? 'unknown'} has no verified launchd/systemd supervisor; deploy or restart via its service manager`);
    }
    let cmd;
    if (sup.kind === 'systemd') {
      if (sup.scope === 'system' && uid !== 0) {
        throw new Error(`System service '${sup.label}' requires root privileges or deploy release`);
      }
      cmd = ['systemctl', sup.scope === 'user' ? ['--user', 'restart', sup.label] : ['restart', sup.label]];
    } else if (sup.kind === 'launchd') {
      const target = [`gui/${uid}/${sup.label}`, `user/${uid}/${sup.label}`]
        .find((candidate) => exec('launchctl', ['print', candidate], { encoding: 'utf8', timeout: 10_000 })?.status === 0);
      if (!target) throw new Error(`launchd job '${sup.label}' was not found for uid ${uid}`);
      cmd = ['launchctl', ['kickstart', '-k', target]];
    } else {
      throw new Error(`Supervisor kind '${sup.kind}' cannot be restarted transactionally`);
    }
    const res = exec(cmd[0], cmd[1], { encoding: 'utf8', timeout: 60_000 });
    if (res?.error || res?.status !== 0) {
      throw new Error(`${cmd[0]} ${cmd[1].join(' ')} failed: ${res?.error?.message || res?.stderr?.trim() || `exit ${res?.status}`}`);
    }
    if (runtime?.url) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        try {
          const health = await fetchImpl(new URL('/health', runtime.url), { redirect: 'error', signal: AbortSignal.timeout(5_000) });
          if (health.ok) return { ok: true };
        } catch {}
        await sleep(pollMs);
      }
      throw new Error(`Serving runtime at ${runtime.url} did not pass /health within ${Math.round(timeoutMs / 1000)}s`);
    }
    return { ok: true };
  };
  return {
    approved: true,
    ...(verifyRoute ? { routePath: verifyRoute } : {}),
    ...(typeof expectedStatus === 'number' ? { expectedStatus } : {}),
    fetchImpl,
    activate: ({ runtime }) => restartUnit(runtime),
    rollback: ({ runtime }) => restartUnit(runtime),
  };
}

/**
 * Check every installed plugin under the given roots and reinstall the ones that
 * are behind. Surfaces are compiled once by the caller, not once per plugin.
 */
export async function updateInstalledPlugins({
  roots = [process.cwd()],
  dryRun = false,
  automatic = false,
  check = checkPlugin,
  install,
  discover = discoverPlugins,
  describe = describePlugin,
  bundled = listBundledPlugins,
  servingRuntime,
  activation = null,
} = {}) {
  if (!install) ({ installPlugin: install } = await import('./plugin-distribution.mjs'));
  const seen = new Set();
  const results = [];
  let cachedRuntime;
  const resolveRuntime = async (found) => {
    if (cachedRuntime !== undefined) return cachedRuntime;
    if (typeof servingRuntime === 'function') cachedRuntime = await servingRuntime(found);
    else if (servingRuntime && typeof servingRuntime === 'object') cachedRuntime = servingRuntime;
    else cachedRuntime = detectServingRuntime({ brainDir: found?.pluginsDir ? path.dirname(found.pluginsDir) : undefined });
    return cachedRuntime;
  };
  for (const root of roots) {
    let plugins;
    try { plugins = discover(root); }
    catch (error) { results.push({ root, status: 'failed', error: error.message }); continue; }
    for (const found of plugins) {
      if (found.scope === 'scaffold' || !found.dir || seen.has(found.dir)) continue;
      seen.add(found.dir);
      const row = { id: found.id, scope: found.scope, dir: found.dir };
      results.push(row);
      try {
        const plugin = describe(found);
        row.version = plugin.version;
        row.source = plugin.source?.kind || null;
        const verdict = await check(plugin);
        Object.assign(row, verdict);
        delete row.install;

        if (verdict.status === 'linked-behind' || verdict.status === 'behind') {
          const routerTarget = await inspectTargetRouterIdentity(plugin, verdict, { bundled });
          if (routerTarget.activeRouter) {
            const runtime = await resolveRuntime(found);
            if (runtime?.serving) {
              if (dryRun) {
                row.activation_required = true;
                row.routers = routerTarget.routers;
                continue;
              }
              if (!activation) {
                const staged = await stageRouterActivation(found, routerTarget, runtime);
                row.status = 'activation-staged';
                row.activation_required = true;
                row.reason = 'serving HTTP-router plugin requires owner-approved service activation';
                row.pending_activation = staged;
                continue;
              }
              const tx = await executeTransactionalRouterUpdate({
                found,
                plugin,
                target: routerTarget,
                runtime,
                activation,
                root,
                automatic,
                install,
              });
              delete row.from;
              delete row.to;
              Object.assign(row, tx);
              continue;
            }
          }
        }

        if (verdict.status === 'linked-behind' && !dryRun) {
          await gitOut(found.dir, ['merge', '--ff-only', '-q', '@{upstream}'], 120_000);
          row.status = 'linked-updated';
          row.previous_version = plugin.version;
          row.version = JSON.parse(fs.readFileSync(path.join(found.dir, 'plugin.json'), 'utf8')).version;
          if (readPluginRecord(found)?.pending_router_activation) {
            await patchPluginRecord(found, { pending_router_activation: null }).catch(() => {});
          }
          continue;
        }
        if (verdict.status !== 'behind' || dryRun) continue;
        const result = await install(verdict.install, {
          projectRoot: root,
          global: found.scope === 'global',
          replace: true,
          recompile: false,
          automatic,
          expectedPluginId: found.id,
          expectedSource: plugin.source,
        });
        if (result.unchanged) {
          row.status = 'current';
          row.version = result.plugin.version;
          row.commit = result.source.commit;
          delete row.from;
          delete row.to;
          continue;
        }
        row.status = 'updated';
        row.previous_version = plugin.version;
        row.version = result.plugin.version;
        if (result.source?.kind === 'git') row.to = result.source.commit;
        row.previous_directory = result.previousDirectory;
        if (readPluginRecord(found)?.pending_router_activation) {
          await patchPluginRecord(found, { pending_router_activation: null }).catch(() => {});
        }
      } catch (error) {
        row.status = 'failed';
        row.error = error.message;
        if (error.rolledBack === true) row.rolled_back = true;
      }
    }
  }
  return {
    updated: results.filter(row => row.status === 'updated' || row.status === 'linked-updated').length,
    staged: results.filter(row => row.status === 'activation-staged').length,
    failed: results.filter(row => row.status === 'failed').length,
    unmanaged: results.filter(row => row.status === 'unmanaged').length,
    results
  };
}
