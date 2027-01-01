import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { installPlugin } from './plugin-distribution.mjs';
import { readPluginRecord, reconcileBundledDefaultRecords, reconcilePluginRecords, replacementArchiveDir } from './plugin-store.mjs';
import { discoverPlugins, globalPluginsDir } from './plugin-loader.mjs';
import { loadPluginRouters } from './plugin-runtime.mjs';
import { updateInstalledPlugins } from './plugin-updates.mjs';
import { ensureRequiredPlugins } from './required-plugins.mjs';
import { hashPluginDir } from './plugin-bundle.mjs';
import { writeFixturePlugin } from './testing/plugin-fixture.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=Test', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' }).trim();
const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../bin/total-recall.mjs');

describe('automatic plugin updates', () => {
  let tmp;
  let proj;
  let prevAgentDir;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-plugin-updates-'));
    prevAgentDir = process.env._TR_TEST_AGENT_DIR;
    process.env._TR_TEST_AGENT_DIR = path.join(tmp, 'home-agent');
    proj = path.join(tmp, 'app');
    fs.mkdirSync(path.join(proj, '.agent'), { recursive: true });
  });

  afterEach(() => {
    if (prevAgentDir === undefined) delete process.env._TR_TEST_AGENT_DIR;
    else process.env._TR_TEST_AGENT_DIR = prevAgentDir;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function gitPlugin(id, version, { packageJson = false } = {}) {
    const work = path.join(tmp, `${id}-work`);
    fs.mkdirSync(work);
    writeFixturePlugin(work, { id, name: id, version, description: 'Fixture' }, { fs, path });
    if (packageJson) fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({ name: id, version, private: true }));
    git(work, 'init', '-q');
    git(work, 'add', '-A');
    git(work, 'commit', '-q', '-m', version);
    const remote = path.join(tmp, `${id}.git`);
    git(tmp, 'clone', '-q', '--bare', work, remote);
    git(work, 'remote', 'add', 'origin', remote);
    return { work, remote };
  }

  function release(work, id, version, { tag = false } = {}) {
    writeFixturePlugin(work, { id, name: id, version, description: 'Fixture' }, { fs, path });
    git(work, 'commit', '-q', '-am', version);
    const refs = ['HEAD'];
    if (tag) {
      git(work, 'tag', `v${version}`);
      refs.push(`refs/tags/v${version}`);
    }
    git(work, 'push', '-q', 'origin', ...refs);
    return git(work, 'rev-parse', 'HEAD');
  }

  const record = id => readPluginRecord(discoverPlugins(proj).find(plugin => plugin.id === id));

  it('records the installed commit of a git plugin', async () => {
    const { work, remote } = gitPlugin('maps', '0.1.0');
    await installPlugin(remote, { projectRoot: proj, recompile: false });
    expect(record('maps').source).toEqual({ kind: 'git', ref: remote, commit: git(work, 'rev-parse', 'HEAD') });
  });

  it('reinstalls a git plugin when its remote moves ahead, then reports it current', async () => {
    const { work, remote } = gitPlugin('maps', '0.1.0');
    await installPlugin(remote, { projectRoot: proj, recompile: false });
    const head = release(work, 'maps', '0.2.0');

    const first = await updateInstalledPlugins({ roots: [proj] });
    const row = first.results.find(r => r.id === 'maps');
    expect(row).toMatchObject({ status: 'updated', previous_version: '0.1.0', version: '0.2.0', to: head });
    expect(fs.existsSync(row.previous_directory)).toBe(true);
    expect(record('maps').source.commit).toBe(head);
    expect(first.updated).toBe(1);

    const second = await updateInstalledPlugins({ roots: [proj] });
    expect(second.results.find(r => r.id === 'maps')).toMatchObject({ status: 'current', commit: head });
    expect(second.updated).toBe(0);
  });

  it('updates a default plugin from its recorded git remote after tagged releases', async () => {
    const { work, remote } = gitPlugin('git', '2.3.5');
    await installPlugin(remote, { projectRoot: proj, recompile: false });
    const original = record('git').source.commit;
    release(work, 'git', '2.3.6', { tag: true });
    const head = release(work, 'git', '2.3.7', { tag: true });

    const update = (...flags) => JSON.parse(execFileSync(process.execPath, [
      cli, 'plugin', 'update', '--json', ...flags,
    ], {
      cwd: proj,
      env: { ...process.env, HOME: tmp, AGENT_DIR: process.env._TR_TEST_AGENT_DIR },
      encoding: 'utf8',
      timeout: 15_000,
    }));
    const preview = update('--check');
    expect(preview.results).toEqual([expect.objectContaining({
      id: 'git', source: 'git', status: 'behind', version: '2.3.5', from: original, to: head,
    })]);
    expect(record('git').source.commit).toBe(original);

    const applied = update();
    expect(applied).toMatchObject({
      updated: 1, failed: 0,
      results: [{ id: 'git', status: 'updated', previous_version: '2.3.5', version: '2.3.7', to: head }],
    });
    expect(discoverPlugins(proj).find(plugin => plugin.id === 'git').manifest.version).toBe('2.3.7');
    expect(record('git').source).toEqual({ kind: 'git', ref: remote, commit: head });
    expect(update('--check').results[0]).toMatchObject({ id: 'git', status: 'current', commit: head });
  });

  it('automatically updates a behind Git default and archives its previous tree', async () => {
    const { remote, work } = gitPlugin('git', '2.3.5');
    const installed = await installPlugin(remote, { projectRoot: proj, recompile: false });
    const head = release(work, 'git', '2.3.6');

    const report = await updateInstalledPlugins({ roots: [proj], automatic: true });

    expect(report).toMatchObject({
      updated: 1, failed: 0,
      results: [{ id: 'git', status: 'updated', from: installed.source.commit, to: head, version: '2.3.6' }],
    });
    expect(hashPluginDir(report.results[0].previous_directory).sha256).toBe(installed.sha256);
    expect(record('git').source).toEqual({ kind: 'git', ref: remote, commit: head });
  });

  it('reports a current Git default without replacing it or creating an archive', async () => {
    const { remote } = gitPlugin('git', '2.3.5');
    const installed = await installPlugin(remote, { projectRoot: proj, recompile: false });
    const originalInode = fs.statSync(installed.plugin.dir).ino;

    const report = await updateInstalledPlugins({ roots: [proj], automatic: true });
    expect(report).toMatchObject({
      updated: 0, failed: 0,
      results: [{ id: 'git', status: 'current', commit: installed.source.commit }],
    });
    const explicit = await installPlugin(remote, { projectRoot: proj, replace: true, recompile: false });
    expect(explicit).toMatchObject({ unchanged: true, previousDirectory: null });
    expect(fs.statSync(installed.plugin.dir).ino).toBe(originalInode);
    expect(fs.existsSync(replacementArchiveDir(globalPluginsDir()))).toBe(false);
  });

  it('keeps the live Git default if Security rejects the automatic candidate', async () => {
    const { remote, work } = gitPlugin('git', '2.3.5');
    const installed = await installPlugin(remote, { projectRoot: proj, recompile: false });
    fs.writeFileSync(path.join(work, 'scanner-fixture.mjs'), 'const value = eval("1");\n');
    git(work, 'add', 'scanner-fixture.mjs');
    release(work, 'git', '2.3.6');

    const report = await updateInstalledPlugins({ roots: [proj], automatic: true });
    expect(report).toMatchObject({
      updated: 0, failed: 1,
      results: [{ id: 'git', status: 'failed', error: expect.stringContaining('Security blocked') }],
    });
    expect(record('git').source).toEqual(installed.source);
    expect(hashPluginDir(installed.plugin.dir).sha256).toBe(installed.sha256);
  });

  it('refuses to update a behind Git install with local changes', async () => {
    const { remote, work } = gitPlugin('git', '2.3.5');
    const installed = await installPlugin(remote, { projectRoot: proj, recompile: false });
    const edited = path.join(installed.plugin.dir, 'operator-edit.txt');
    fs.writeFileSync(edited, 'keep');
    release(work, 'git', '2.3.6');

    const report = await updateInstalledPlugins({ roots: [proj], automatic: true });
    expect(report).toMatchObject({
      updated: 0, failed: 1,
      results: [{ id: 'git', status: 'failed', error: expect.stringContaining('local changes') }],
    });
    expect(fs.readFileSync(edited, 'utf8')).toBe('keep');
    expect(record('git').source).toEqual(installed.source);
  });

  it('leaves a package-sourced default on the package update path', async () => {
    await installPlugin('git', { projectRoot: proj, recompile: false });
    const report = await updateInstalledPlugins({ roots: [proj] });
    expect(report.updated).toBe(0);
    expect(report.results[0]).toMatchObject({ id: 'git', source: 'bundled', status: 'package' });
  });

  it('preserves the original Git record in both reconciliation paths', async () => {
    const { remote } = gitPlugin('git', '2.3.5');
    const installed = await installPlugin(remote, { projectRoot: proj, recompile: false });
    const bundle = path.join(tmp, 'bundle');
    const bundledCopy = path.join(bundle, 'git');
    fs.mkdirSync(bundledCopy, { recursive: true });
    writeFixturePlugin(bundledCopy, { id: 'git', name: 'git', version: '2.3.5', description: 'Fixture' }, { fs, path });
    const options = { sourceDir: bundle, ids: ['git'] };

    expect(await reconcileBundledDefaultRecords(options)).toEqual([]);
    expect(record('git').source).toEqual(installed.source);

    const next = { id: 'git', name: 'git', version: '2.3.6', description: 'Fixture' };
    writeFixturePlugin(bundledCopy, next, { fs, path });
    writeFixturePlugin(installed.plugin.dir, next, { fs, path });
    const bundled = () => [{ id: 'git', dir: bundledCopy, valid: true }];
    expect(await reconcilePluginRecords({ bundled })).toEqual([]);
    expect(await reconcileBundledDefaultRecords(options)).toEqual([]);
    expect(record('git')).toMatchObject({ version: '2.3.5', sha256: installed.sha256, source: installed.source });
  });

  it('keeps the Git-owned default during bundled provisioning', async () => {
    const { remote } = gitPlugin('git', '0.1.0', { packageJson: true });
    const installed = await installPlugin(remote, { projectRoot: proj, recompile: false });
    const report = ensureRequiredPlugins(path.dirname(globalPluginsDir()));
    expect(report.refreshed).not.toContain('git');
    expect(record('git').source).toEqual(installed.source);
    expect(hashPluginDir(installed.plugin.dir).sha256).toBe(installed.sha256);
  });

  it('upgrades a git install recorded before commits were tracked', async () => {
    const { work, remote } = gitPlugin('maps', '0.1.0');
    await installPlugin(remote, { projectRoot: proj, recompile: false });
    const { patchPluginRecord } = await import('./plugin-store.mjs');
    await patchPluginRecord(discoverPlugins(proj).find(p => p.id === 'maps'), { source: { kind: 'git', ref: remote } });
    const report = await updateInstalledPlugins({ roots: [proj] });
    expect(report.results.find(r => r.id === 'maps')).toMatchObject({ status: 'updated', from: null });
    expect(record('maps').source.commit).toBe(git(work, 'rev-parse', 'HEAD'));
  });

  it('only reports in a dry run', async () => {
    const { work, remote } = gitPlugin('maps', '0.1.0');
    await installPlugin(remote, { projectRoot: proj, recompile: false });
    release(work, 'maps', '0.2.0');
    const report = await updateInstalledPlugins({ roots: [proj], dryRun: true });
    expect(report.results.find(r => r.id === 'maps').status).toBe('behind');
    expect(discoverPlugins(proj).find(p => p.id === 'maps').manifest.version).toBe('0.1.0');
  });

  it('follows a copied local directory and fails loudly when that directory is gone', async () => {
    const source = path.join(tmp, 'local-src');
    fs.mkdirSync(source);
    writeFixturePlugin(source, { id: 'local-one', name: 'Local', version: '0.1.0', description: 'Fixture' }, { fs, path });
    await installPlugin(source, { projectRoot: proj, recompile: false });
    expect((await updateInstalledPlugins({ roots: [proj] })).results.find(r => r.id === 'local-one').status).toBe('current');

    writeFixturePlugin(source, { id: 'local-one', name: 'Local', version: '0.2.0', description: 'Fixture' }, { fs, path });
    expect((await updateInstalledPlugins({ roots: [proj] })).results.find(r => r.id === 'local-one')).toMatchObject({ status: 'updated', version: '0.2.0' });

    fs.rmSync(source, { recursive: true, force: true });
    const report = await updateInstalledPlugins({ roots: [proj] });
    expect(report.results.find(r => r.id === 'local-one')).toMatchObject({ status: 'failed' });
    expect(report.failed).toBe(1);
  });

  it('never replaces a linked dev checkout, even when its record says it was copied', async () => {
    const linkedSrc = path.join(tmp, 'dev-checkout');
    fs.mkdirSync(linkedSrc);
    writeFixturePlugin(linkedSrc, { id: 'dev-one', name: 'Dev', version: '0.1.0', description: 'Fixture' }, { fs, path });
    await installPlugin(linkedSrc, { projectRoot: proj, link: true, recompile: false });
    const { patchPluginRecord } = await import('./plugin-store.mjs');
    await patchPluginRecord(discoverPlugins(proj).find(p => p.id === 'dev-one'), { source: { kind: 'bundled', ref: 'dev-one' } });
    const report = await updateInstalledPlugins({ roots: [proj] });
    expect(report.results.find(r => r.id === 'dev-one').status).toBe('linked');
    expect(fs.lstatSync(path.join(globalPluginsDir(), 'dev-one')).isSymbolicLink()).toBe(true);
  });

  it('reports a copy that records itself as its source as unmanaged, without touching it', async () => {
    const source = path.join(tmp, 'self-src');
    fs.mkdirSync(source);
    writeFixturePlugin(source, { id: 'self-one', name: 'Self', version: '0.1.0', description: 'Fixture' }, { fs, path });
    await installPlugin(source, { projectRoot: proj, recompile: false });
    const installed = discoverPlugins(proj).find(p => p.id === 'self-one');
    const { patchPluginRecord } = await import('./plugin-store.mjs');
    await patchPluginRecord(installed, { source: { kind: 'local', ref: installed.dir } });
    fs.writeFileSync(path.join(installed.dir, 'local-edit.txt'), 'kept');
    const report = await updateInstalledPlugins({ roots: [proj] });
    expect(report.results.find(r => r.id === 'self-one').status).toBe('unmanaged');
    expect(report.unmanaged).toBe(1);
    expect(report.failed).toBe(0);
    expect(fs.readFileSync(path.join(installed.dir, 'local-edit.txt'), 'utf8')).toBe('kept');
  });

  it('leaves linked checkouts to their owner and reports an unreachable git source', async () => {
    const linkedSrc = path.join(tmp, 'linked-src');
    fs.mkdirSync(linkedSrc);
    writeFixturePlugin(linkedSrc, { id: 'linked-one', name: 'Linked', version: '0.1.0', description: 'Fixture' }, { fs, path });
    await installPlugin(linkedSrc, { projectRoot: proj, link: true, recompile: false });
    const { remote } = gitPlugin('maps', '0.1.0');
    await installPlugin(remote, { projectRoot: proj, recompile: false });
    fs.rmSync(remote, { recursive: true, force: true });

    const report = await updateInstalledPlugins({ roots: [proj] });
    expect(report.results.find(r => r.id === 'linked-one').status).toBe('linked');
    expect(report.results.find(r => r.id === 'maps').status).toBe('failed');
    expect(fs.existsSync(path.join(globalPluginsDir(), 'maps', 'plugin.json'))).toBe(true);
  });

  describe('linked git checkouts', () => {
    // The linked folder is a clone that follows the bare remote; `work` publishes new versions to it.
    async function linkedClone(id) {
      const { work, remote } = gitPlugin(id, '0.1.0');
      git(work, 'push', '-q', '-u', 'origin', 'main');
      const clone = path.join(tmp, `${id}-clone`);
      git(tmp, 'clone', '-q', remote, clone);
      await installPlugin(clone, { projectRoot: proj, link: true, recompile: false });
      return { work, remote, clone };
    }
    const head = dir => git(dir, 'rev-parse', 'HEAD');
    const row = (report, id) => report.results.find(r => r.id === id);

    it('fast-forwards a clean checkout that is only behind its upstream', async () => {
      const { work, clone } = await linkedClone('ff-one');
      const from = head(clone);
      const to = release(work, 'ff-one', '0.2.0');
      const report = await updateInstalledPlugins({ roots: [proj] });
      expect(row(report, 'ff-one')).toMatchObject({ status: 'linked-updated', from, to, behind: 1, version: '0.2.0', previous_version: '0.1.0' });
      expect(head(clone)).toBe(to);
      expect(fs.lstatSync(path.join(globalPluginsDir(), 'ff-one')).isSymbolicLink()).toBe(true);
      expect(report.failed).toBe(0);
      expect(report.updated).toBe(1);
    });

    it('reports a behind checkout on a dry run and moves nothing', async () => {
      const { work, clone } = await linkedClone('ff-dry');
      const from = head(clone);
      release(work, 'ff-dry', '0.2.0');
      const report = await updateInstalledPlugins({ roots: [proj], dryRun: true });
      expect(row(report, 'ff-dry')).toMatchObject({ status: 'linked-behind', behind: 1 });
      expect(head(clone)).toBe(from);
    });

    it('reports an up-to-date checkout as linked', async () => {
      await linkedClone('ff-current');
      expect(row(await updateInstalledPlugins({ roots: [proj] }), 'ff-current')).toMatchObject({ status: 'linked', reason: 'up to date' });
    });

    it('leaves a checkout with uncommitted changes alone', async () => {
      const { work, clone } = await linkedClone('ff-dirty');
      const from = head(clone);
      release(work, 'ff-dirty', '0.2.0');
      fs.appendFileSync(path.join(clone, 'plugin.json'), '\n');
      const report = await updateInstalledPlugins({ roots: [proj] });
      expect(row(report, 'ff-dirty')).toMatchObject({ status: 'linked', reason: 'uncommitted changes' });
      expect(head(clone)).toBe(from);
      expect(git(clone, 'status', '--porcelain')).toContain('plugin.json');
    });

    it('leaves a checkout with unpushed commits alone, even when it is also behind', async () => {
      const { work, clone } = await linkedClone('ff-ahead');
      release(work, 'ff-ahead', '0.2.0');
      fs.writeFileSync(path.join(clone, 'local.txt'), 'mine');
      git(clone, 'add', 'local.txt');
      git(clone, 'commit', '-q', '-m', 'local work');
      const mine = head(clone);
      const report = await updateInstalledPlugins({ roots: [proj] });
      expect(row(report, 'ff-ahead')).toMatchObject({ status: 'linked', reason: 'unpushed commits' });
      expect(head(clone)).toBe(mine);
    });

    it('leaves a checkout on another branch alone', async () => {
      const { work, clone } = await linkedClone('ff-branch');
      git(clone, 'checkout', '-q', '-b', 'feature');
      git(clone, 'push', '-q', '-u', 'origin', 'feature');
      const mine = head(clone);
      release(work, 'ff-branch', '0.2.0');
      const report = await updateInstalledPlugins({ roots: [proj] });
      expect(row(report, 'ff-branch')).toMatchObject({ status: 'linked', reason: 'not on the default branch' });
      expect(head(clone)).toBe(mine);
    });

    it('leaves a checkout with no upstream alone', async () => {
      const src = path.join(tmp, 'no-upstream');
      fs.mkdirSync(src);
      writeFixturePlugin(src, { id: 'ff-none', name: 'None', version: '0.1.0', description: 'Fixture' }, { fs, path });
      git(src, 'init', '-q');
      git(src, 'add', '-A');
      git(src, 'commit', '-q', '-m', 'one');
      await installPlugin(src, { projectRoot: proj, link: true, recompile: false });
      expect(row(await updateInstalledPlugins({ roots: [proj] }), 'ff-none')).toMatchObject({ status: 'linked', reason: 'no upstream' });
    });
  });

  describe('transactional HTTP-router plugin activation (PR-PLUGIN-ACTIVATE-01)', () => {
    let activeServers = [];

    afterEach(async () => {
      for (const srv of activeServers.splice(0)) {
        await new Promise((resolve) => srv.close(() => resolve()));
      }
    });

    function writeRouterSource(dir, id, version, { statusCode = 200 } = {}) {
      writeFixturePlugin(
        dir,
        {
          id,
          name: id,
          version,
          description: `Router fixture ${version}`,
          runtime: { routers: ['http.mjs'] },
        },
        { fs, path },
      );
      fs.writeFileSync(
        path.join(dir, 'http.mjs'),
        [
          "import express from 'express';",
          'const router = express.Router();',
          `router.get('/api/${id}/version', (_req, res) => res.status(${statusCode}).json({ ok: ${statusCode < 500}, id: '${id}', version: '${version}' }));`,
          'export default router;',
          '',
        ].join('\n'),
      );
    }

    async function linkedRouterClone(id) {
      const work = path.join(tmp, `${id}-work`);
      fs.mkdirSync(work);
      writeRouterSource(work, id, '0.1.0');
      git(work, 'init', '-q');
      git(work, 'add', '-A');
      git(work, 'commit', '-q', '-m', '0.1.0');
      const remote = path.join(tmp, `${id}.git`);
      git(tmp, 'clone', '-q', '--bare', work, remote);
      git(work, 'remote', 'add', 'origin', remote);
      git(work, 'push', '-q', '-u', 'origin', 'main');
      const clone = path.join(tmp, `${id}-clone`);
      git(tmp, 'clone', '-q', remote, clone);
      await installPlugin(clone, { projectRoot: proj, link: true, recompile: false });
      return { work, remote, clone };
    }

    function releaseRouter(work, id, version, opts = {}) {
      writeRouterSource(work, id, version, opts);
      git(work, 'add', '-A');
      git(work, 'commit', '-q', '-m', version);
      git(work, 'push', '-q', 'origin', 'HEAD');
      return git(work, 'rev-parse', 'HEAD');
    }

    async function startRouterHost() {
      let currentHandler = (_req, res) => res.status(404).end();
      const buildApp = async () => {
        let importNonce = 0;
        const app = express();
        app.get('/health', (_req, res) => res.status(200).json({ status: 'ok', version: '3.52.48' }));
        const routers = await loadPluginRouters({
          projectRoot: proj,
          importModule: (href) => import(`${href}?v=${Date.now()}-${++importNonce}`),
        });
        for (const r of routers) app.use(r);
        currentHandler = app;
      };
      await buildApp();
      const server = http.createServer((req, res) => currentHandler(req, res));
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      activeServers.push(server);
      const url = `http://127.0.0.1:${server.address().port}`;
      return {
        url,
        reload: buildApp,
        runtime: {
          serving: true,
          pid: process.pid,
          url,
          supervisor: {
            supervised: true,
            kind: 'systemd',
            label: 'total-recall-server.service',
            scope: 'system',
            reason: `systemd system unit total-recall-server.service owns pid ${process.pid}`,
          },
        },
      };
    }

    const head = (dir) => git(dir, 'rev-parse', 'HEAD');
    const row = (report, id) => report.results.find((r) => r.id === id);

    it('reproduces pre-reload 503 source guard and stages serving systemd router updates without moving checkout while updating non-router plugins', async () => {
      const { work: rawWork, clone: rawClone } = await linkedRouterClone('raw-ungated');
      const { work: homeWork, clone: homeClone } = await linkedRouterClone('home-router');
      const nonRouterWork = path.join(tmp, 'plain-cli-work');
      fs.mkdirSync(nonRouterWork);
      writeFixturePlugin(nonRouterWork, { id: 'plain-cli', name: 'plain-cli', version: '0.1.0', description: 'Non-router' }, { fs, path });
      git(nonRouterWork, 'init', '-q');
      git(nonRouterWork, 'add', '-A');
      git(nonRouterWork, 'commit', '-q', '-m', '0.1.0');
      const nonRouterRemote = path.join(tmp, 'plain-cli.git');
      git(tmp, 'clone', '-q', '--bare', nonRouterWork, nonRouterRemote);
      git(nonRouterWork, 'remote', 'add', 'origin', nonRouterRemote);
      git(nonRouterWork, 'push', '-q', '-u', 'origin', 'main');
      const nonRouterClone = path.join(tmp, 'plain-cli-clone');
      git(tmp, 'clone', '-q', nonRouterRemote, nonRouterClone);
      await installPlugin(nonRouterClone, { projectRoot: proj, link: true, recompile: false });

      const host = await startRouterHost();
      expect((await fetch(`${host.url}/api/raw-ungated/version`)).status).toBe(200);
      expect(await (await fetch(`${host.url}/api/home-router/version`)).json()).toMatchObject({ version: '0.1.0' });

      // Reproduce the exact Cloud failure: moving a mounted linked router checkout before service reload trips 503.
      releaseRouter(rawWork, 'raw-ungated', '0.2.0');
      git(rawClone, 'pull', '-q', '--ff-only');
      const guardRes = await fetch(`${host.url}/api/raw-ungated/version`);
      expect(guardRes.status).toBe(503);
      expect(await guardRes.json()).toEqual({ error: 'Plugin raw-ungated router source changed; restart to load it' });

      // Advance both home-router and plain-cli upstream; run automatic maintenance on the serving systemd host.
      const homeFrom = head(homeClone);
      const homeFromSha = hashPluginDir(homeClone).sha256;
      const homeTo = releaseRouter(homeWork, 'home-router', '0.2.0');
      const plainTo = release(nonRouterWork, 'plain-cli', '0.2.0');

      const report = await updateInstalledPlugins({
        roots: [proj],
        automatic: true,
        servingRuntime: host.runtime,
      });

      expect(report.failed).toBe(0);
      expect(report.updated).toBe(1);
      expect(report.staged).toBe(1);
      expect(row(report, 'plain-cli')).toMatchObject({ status: 'linked-updated', version: '0.2.0', to: plainTo });
      expect(head(nonRouterClone)).toBe(plainTo);

      expect(row(report, 'home-router')).toMatchObject({
        status: 'activation-staged',
        activation_required: true,
        from: homeFrom,
        to: homeTo,
      });
      expect(head(homeClone)).toBe(homeFrom);
      expect(hashPluginDir(homeClone).sha256).toBe(homeFromSha);

      const staged = record('home-router').pending_router_activation;
      expect(staged).toMatchObject({
        plugin_id: 'home-router',
        kind: 'linked-git',
        from_commit: homeFrom,
        to_commit: homeTo,
        from_version: '0.1.0',
        to_version: '0.2.0',
        from_sha256: homeFromSha,
        routers: ['http.mjs'],
        supervisor: { kind: 'systemd', label: 'total-recall-server.service', scope: 'system' },
      });
      expect(staged.router_hashes['http.mjs']).toMatch(/^[0-9a-f]{64}$/);

      // Live serving route stays healthy on 0.1.0 with zero 503 outage.
      const liveRes = await fetch(`${host.url}/api/home-router/version`);
      expect(liveRes.status).toBe(200);
      expect(await liveRes.json()).toMatchObject({ version: '0.1.0' });
    });

    it('prevents automatic copied Git router replacement on a serving host while allowing non-serving updates', async () => {
      const work = path.join(tmp, 'copied-router-work');
      fs.mkdirSync(work);
      writeRouterSource(work, 'copied-router', '0.1.0');
      git(work, 'init', '-q');
      git(work, 'add', '-A');
      git(work, 'commit', '-q', '-m', '0.1.0');
      const remote = path.join(tmp, 'copied-router.git');
      git(tmp, 'clone', '-q', '--bare', work, remote);
      git(work, 'remote', 'add', 'origin', remote);
      git(work, 'push', '-q', '-u', 'origin', 'main');

      const installed = await installPlugin(remote, { projectRoot: proj, recompile: false });
      const host = await startRouterHost();
      const to = releaseRouter(work, 'copied-router', '0.2.0');

      const stagedReport = await updateInstalledPlugins({
        roots: [proj],
        automatic: true,
        servingRuntime: host.runtime,
      });
      expect(stagedReport).toMatchObject({ updated: 0, staged: 1, failed: 0 });
      expect(row(stagedReport, 'copied-router')).toMatchObject({ status: 'activation-staged', to });
      expect(hashPluginDir(installed.plugin.dir).sha256).toBe(installed.sha256);
      expect(await (await fetch(`${host.url}/api/copied-router/version`)).json()).toMatchObject({ version: '0.1.0' });

      // When no runtime serves this host, normal automatic update proceeds and clears staged ledger.
      const nonServingReport = await updateInstalledPlugins({
        roots: [proj],
        automatic: true,
        servingRuntime: { serving: false, pid: null, url: null, supervisor: null },
      });
      expect(row(nonServingReport, 'copied-router')).toMatchObject({ status: 'updated', version: '0.2.0', to });
      expect(record('copied-router').pending_router_activation).toBeNull();
    });

    it('executes explicit/manual transactional router update with owner-approved activation and verifies HTTP route + hashes', async () => {
      const { work, clone } = await linkedRouterClone('tx-home');
      const host = await startRouterHost();
      const from = head(clone);
      const fromSha = hashPluginDir(clone).sha256;
      const to = releaseRouter(work, 'tx-home', '0.2.0');

      // Manual update without --activate on a serving host stages safely instead of breaking live traffic.
      const unactivated = await updateInstalledPlugins({ roots: [proj], servingRuntime: host.runtime });
      expect(row(unactivated, 'tx-home').status).toBe('activation-staged');
      expect(head(clone)).toBe(from);

      let activatedCalls = 0;
      const activated = await updateInstalledPlugins({
        roots: [proj],
        servingRuntime: host.runtime,
        activation: {
          approved: true,
          requireStaged: true,
          routePath: '/api/tx-home/version',
          expectedStatus: 200,
          activate: async (ctx) => {
            activatedCalls += 1;
            expect(ctx).toMatchObject({ id: 'tx-home', fromCommit: from, toCommit: to, fromSha256: fromSha, version: '0.2.0' });
            await host.reload();
            return { ok: true };
          },
        },
      });

      expect(activatedCalls).toBe(1);
      expect(activated).toMatchObject({ updated: 1, staged: 0, failed: 0 });
      const updatedRow = row(activated, 'tx-home');
      expect(updatedRow).toMatchObject({
        status: 'linked-updated',
        activated: true,
        previous_version: '0.1.0',
        version: '0.2.0',
        from,
        to,
        from_sha256: fromSha,
      });
      expect(head(clone)).toBe(to);
      expect(updatedRow.to_sha256).toBe(hashPluginDir(clone).sha256);
      expect(record('tx-home').pending_router_activation).toBeNull();
      expect(record('tx-home').last_router_activation).toMatchObject({
        from_commit: from,
        to_commit: to,
        from_sha256: fromSha,
        to_sha256: updatedRow.to_sha256,
        version: '0.2.0',
      });
      const res = await fetch(`${host.url}/api/tx-home/version`);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ version: '0.2.0' });
    });

    it('rejects a stale activation ledger when upstream moves after staging', async () => {
      const { work, clone } = await linkedRouterClone('stale-ledger');
      const host = await startRouterHost();
      const from = head(clone);
      releaseRouter(work, 'stale-ledger', '0.2.0');

      await updateInstalledPlugins({ roots: [proj], automatic: true, servingRuntime: host.runtime });
      expect(record('stale-ledger').pending_router_activation.to_version).toBe('0.2.0');

      // Upstream moves to 0.3.0 before operator runs the approved activation for 0.2.0.
      releaseRouter(work, 'stale-ledger', '0.3.0');
      let activateCalled = false;
      const report = await updateInstalledPlugins({
        roots: [proj],
        servingRuntime: host.runtime,
        activation: {
          approved: true,
          requireStaged: true,
          routePath: '/api/stale-ledger/version',
          activate: async () => { activateCalled = true; return { ok: true }; },
        },
      });

      expect(activateCalled).toBe(false);
      expect(report.failed).toBe(1);
      expect(row(report, 'stale-ledger')).toMatchObject({
        status: 'failed',
        error: expect.stringContaining('Stale router activation ledger'),
      });
      expect(head(clone)).toBe(from);
      expect((await fetch(`${host.url}/api/stale-ledger/version`)).status).toBe(200);
    });

    it('refuses activation when concurrent checkout changes occur after inspection', async () => {
      const { work, clone } = await linkedRouterClone('concurrent-router');
      const host = await startRouterHost();
      const from = head(clone);
      const to = releaseRouter(work, 'concurrent-router', '0.2.0');

      let activateCalled = false;
      const report = await updateInstalledPlugins({
        roots: [proj],
        servingRuntime: host.runtime,
        check: async () => {
          git(clone, 'fetch', '-q', 'origin', 'main');
          // Simulate a concurrent developer edit landing right after inspection.
          fs.writeFileSync(path.join(clone, 'scratch.txt'), 'concurrent-work');
          return { status: 'linked-behind', ref: clone, behind: 1, from, to };
        },
        activation: {
          approved: true,
          routePath: '/api/concurrent-router/version',
          activate: async () => { activateCalled = true; return { ok: true }; },
        },
      });

      expect(activateCalled).toBe(false);
      expect(report.failed).toBe(1);
      expect(row(report, 'concurrent-router')).toMatchObject({
        status: 'failed',
        error: expect.stringContaining('Concurrent checkout changes detected'),
      });
      expect(head(clone)).toBe(from);
      expect(fs.readFileSync(path.join(clone, 'scratch.txt'), 'utf8')).toBe('concurrent-work');
      expect((await fetch(`${host.url}/api/concurrent-router/version`)).status).toBe(200);
    });

    it('rolls back linked and copied router updates safely when service activation or HTTP route verification fails', async () => {
      const { work, clone } = await linkedRouterClone('rollback-linked');
      const copyWork = path.join(tmp, 'rollback-copied-work');
      fs.mkdirSync(copyWork);
      writeRouterSource(copyWork, 'rollback-copied', '0.1.0');
      git(copyWork, 'init', '-q');
      git(copyWork, 'add', '-A');
      git(copyWork, 'commit', '-q', '-m', '0.1.0');
      const copyRemote = path.join(tmp, 'rollback-copied.git');
      git(tmp, 'clone', '-q', '--bare', copyWork, copyRemote);
      git(copyWork, 'remote', 'add', 'origin', copyRemote);
      git(copyWork, 'push', '-q', '-u', 'origin', 'main');
      const copiedInstalled = await installPlugin(copyRemote, { projectRoot: proj, recompile: false });

      const host = await startRouterHost();
      const linkedFrom = head(clone);
      const linkedFromSha = hashPluginDir(clone).sha256;

      // 1. Service activation itself rejects before reload: linked checkout rolls back preserving router inode/mtime so live server stays 200 (not 503!).
      releaseRouter(work, 'rollback-linked', '0.2.0', { statusCode: 500 });
      const rejectedReport = await updateInstalledPlugins({
        roots: [proj],
        servingRuntime: host.runtime,
        activation: {
          approved: true,
          routePath: '/api/rollback-linked/version',
          activate: async () => ({ ok: false, error: 'systemd unit reload refused' }),
        },
      });
      expect(row(rejectedReport, 'rollback-linked')).toMatchObject({
        status: 'failed',
        rolled_back: true,
        error: expect.stringContaining('systemd unit reload refused'),
      });
      expect(head(clone)).toBe(linkedFrom);
      expect(hashPluginDir(clone).sha256).toBe(linkedFromSha);
      const stillHealthy = await fetch(`${host.url}/api/rollback-linked/version`);
      expect(stillHealthy.status).toBe(200);
      expect(await stillHealthy.json()).toMatchObject({ version: '0.1.0' });

      // 2. Service reloads into broken 500 route on both linked and copied plugins -> HTTP check fails and both roll back cleanly to 0.1.0.
      releaseRouter(copyWork, 'rollback-copied', '0.2.0', { statusCode: 500 });
      let rollbackCalls = 0;
      const failedHttpReport = await updateInstalledPlugins({
        roots: [proj],
        servingRuntime: host.runtime,
        activation: {
          approved: true,
          verifyHttp: async ({ id }) => {
            const res = await fetch(`${host.url}/api/${id}/version`);
            return res.status === 200 ? { ok: true } : { ok: false, error: `${id} answered HTTP ${res.status}` };
          },
          activate: async () => {
            await host.reload();
            return { ok: true };
          },
          rollback: async () => {
            rollbackCalls += 1;
            await host.reload();
          },
        },
      });

      expect(rollbackCalls).toBe(2);
      expect(row(failedHttpReport, 'rollback-linked')).toMatchObject({
        status: 'failed',
        rolled_back: true,
        error: expect.stringContaining('rollback-linked answered HTTP 500'),
      });
      expect(row(failedHttpReport, 'rollback-copied')).toMatchObject({
        status: 'failed',
        rolled_back: true,
        error: expect.stringContaining('rollback-copied answered HTTP 500'),
      });
      expect(head(clone)).toBe(linkedFrom);
      expect(hashPluginDir(clone).sha256).toBe(linkedFromSha);
      expect(hashPluginDir(copiedInstalled.plugin.dir).sha256).toBe(copiedInstalled.sha256);
      expect(record('rollback-copied').version).toBe('0.1.0');
      expect(await (await fetch(`${host.url}/api/rollback-linked/version`)).json()).toMatchObject({ version: '0.1.0' });
      expect(await (await fetch(`${host.url}/api/rollback-copied/version`)).json()).toMatchObject({ version: '0.1.0' });
    });
  });
});
