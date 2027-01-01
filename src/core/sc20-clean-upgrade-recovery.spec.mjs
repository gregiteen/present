import { describe, it, expect, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { DEFAULT_PLUGIN_IDS } from './default-plugins.mjs';
import { PACKAGE_ROOT } from './plugin-loader.mjs';
import { verifyOfficialCatalog } from './official-catalog.mjs';
import { stageHarnessPackage } from '../../scripts/stage-harness-package.mjs';

const tempRoots = [];

function createIsolatedRoot(prefix) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix));
  tempRoots.push(dir);
  return dir;
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function cleanIsolatedEnv(root, prefixBin) {
  const home = path.join(root, 'home');
  const tmp = path.join(root, 'tmp');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(tmp, { recursive: true });
  return {
    HOME: home,
    TMPDIR: tmp,
    PATH: [prefixBin, path.dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(path.delimiter),
    npm_config_cache: path.join(root, 'npm-cache'),
    npm_config_audit: 'false',
    npm_config_fund: 'false',
  };
}

function runStagedCli(binPath, args, { cwd, env, extraEnv = {} }) {
  const res = spawnSync(process.execPath, [binPath, ...args], {
    cwd,
    env: { ...env, TOTAL_RECALL_BIN: binPath, ...extraEnv },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 180_000,
  });
  return {
    status: res.status ?? 1,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
  };
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('PR-SC-20 System Curator 20-default clean install, optional inference, disposable undo, upgrade, and 20-Home verification', () => {
  it('verifies 20 signed catalog defaults, isolated clean-account install, 20-namespace help receipts, zero-credential optional inference, preview, and disposable undo', async () => {
    // 1. Verify signed offline catalog covers all 20 DEFAULT_PLUGIN_IDS with valid Ed25519 signature
    const catalog = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'src', 'core', 'official-catalog.json'), 'utf8'));
    const verified = verifyOfficialCatalog(catalog);
    expect(verified.valid).toBe(true);
    expect(catalog.plugins.map((p) => p.id)).toEqual([...DEFAULT_PLUGIN_IDS]);
    expect(DEFAULT_PLUGIN_IDS).toHaveLength(20);
    expect(DEFAULT_PLUGIN_IDS).toContain('system-curator');

    // 2. Pack and stage isolated clean-account install with zero ambient credentials or AI keys
    const root = createIsolatedRoot('present-sc20-clean-');
    const packOut = execFileSync(
      'npm',
      ['pack', '--silent', '--ignore-scripts', '--pack-destination', root],
      { cwd: PACKAGE_ROOT, encoding: 'utf8' },
    ).trim().split('\n').at(-1);
    const tarball = path.join(root, packOut);
    const prefix = path.join(root, 'prefix');
    await stageHarnessPackage(tarball, path.join(PACKAGE_ROOT, 'node_modules'), prefix);

    const presentBin = path.join(prefix, 'bin', 'present');
    expect(fs.existsSync(presentBin)).toBe(true);
    const env = cleanIsolatedEnv(root, path.join(prefix, 'bin'));
    const projectDir = path.join(root, 'sample-project');
    fs.mkdirSync(projectDir, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: projectDir });

    const initGlobal = runStagedCli(presentBin, ['init', '--yes'], { cwd: projectDir, env });
    expect(initGlobal.status, initGlobal.stderr || initGlobal.stdout).toBe(0);

    const initProj = runStagedCli(presentBin, ['init', '--project', '--yes'], { cwd: projectDir, env });
    expect(initProj.status, initProj.stderr || initProj.stdout).toBe(0);

    // 3. Verify all 20 bundled plugins installed on clean account and sample --help from each namespace
    const globalAgentDir = path.join(env.HOME, '.agent');
    const pluginsDir = path.join(globalAgentDir, 'skills', 'total-recall', 'plugins');
    for (const id of DEFAULT_PLUGIN_IDS) {
      const manifestPath = path.join(pluginsDir, id, 'plugin.json');
      expect(fs.existsSync(manifestPath), `expected ${id} installed on clean account`).toBe(true);
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const cmd = manifest.cli?.command || id;
      const helpRes = runStagedCli(presentBin, [cmd, '--help'], { cwd: projectDir, env });
      expect(helpRes.status, `${cmd} --help failed: ${helpRes.stderr}`).toBe(0);
      expect(helpRes.stdout.trim().length).toBeGreaterThan(0);
    }

    // Verify independent present.cli.return.v1 receipts were written privately in ~/.present/cli-returns
    const returnsDir = path.join(env.HOME, '.present', 'cli-returns');
    expect(fs.existsSync(returnsDir)).toBe(true);
    const returnFiles = fs.readdirSync(returnsDir).filter((f) => f.endsWith('.json'));
    expect(returnFiles.length).toBeGreaterThan(0);
    const sampleReturn = JSON.parse(fs.readFileSync(path.join(returnsDir, returnFiles[0]), 'utf8'));
    expect(sampleReturn.schema).toBe('present.cli.return.v1');
    expect(sampleReturn.exitCode).toBe(0);
    expect(sampleReturn.execution_authorized).toBe(false);

    // Verify legacy stdout stability and error-exit fd3 receipt on staged binary
    const verOff = spawnSync(process.execPath, [presentBin, '--version'], {
      cwd: projectDir,
      env: { ...env, PRESENT_RETURN_CONTEXT: 'off' },
      encoding: 'utf8',
    });
    const verFd3 = spawnSync(process.execPath, [presentBin, '--version'], {
      cwd: projectDir,
      env: { ...env, PRESENT_RETURN_CONTEXT: 'fd3' },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
    });
    expect(verFd3.status).toBe(0);
    expect(verFd3.stdout).toBe(verOff.stdout);
    expect(JSON.parse(verFd3.output[3]).exitCode).toBe(0);
    const errFd3 = spawnSync(process.execPath, [presentBin, 'uninstall', '--hlep'], {
      cwd: projectDir,
      env: { ...env, PRESENT_RETURN_CONTEXT: 'fd3' },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
    });
    expect(errFd3.status).not.toBe(0);
    expect(JSON.parse(errFd3.output[3]).exitCode).toBe(errFd3.status);

    // 4. Verify clean account inspects status, receipts, and CLI coverage without credentials or inference provider
    const statusRes = runStagedCli(presentBin, ['system-curator', 'status', '--json'], { cwd: projectDir, env });
    expect(statusRes.status, statusRes.stderr).toBe(0);
    const statusJson = JSON.parse(statusRes.stdout);
    expect(statusJson.ok).toBe(true);
    expect(statusJson.profiles.optional).toBe(true);
    expect(statusJson.profiles.assistant).toBeNull();
    expect(statusJson.profiles.teacher).toBeNull();
    expect(statusJson.profiles.setupCommands).toEqual(
      expect.arrayContaining([
        expect.stringContaining('present ai-models profile set system-curator/assistant'),
        expect.stringContaining('present ai-models profile set system-curator/teacher'),
      ]),
    );

    const ackRes = runStagedCli(
      presentBin,
      ['preflight', 'ack', '--task', 'Verify clean account receipt audit', '--action', 'read'],
      { cwd: projectDir, env },
    );
    expect(ackRes.status, ackRes.stderr).toBe(0);

    const receiptsRes = runStagedCli(presentBin, ['system-curator', 'receipts', '--json'], { cwd: projectDir, env });
    expect(receiptsRes.status, receiptsRes.stderr).toBe(0);
    const receiptsJson = JSON.parse(receiptsRes.stdout);
    expect(receiptsJson.ok).toBe(true);
    expect(receiptsJson.receiptCount).toBeGreaterThanOrEqual(1);

    const cliAuditRes = runStagedCli(presentBin, ['system-curator', 'cli-audit', '--all', '--json'], { cwd: projectDir, env });
    expect(cliAuditRes.status, cliAuditRes.stderr).toBe(0);
    const cliAuditJson = JSON.parse(cliAuditRes.stdout);
    expect(cliAuditJson.ok).toBe(true);
    expect(cliAuditJson.pluginsAudited).toBe(20);

    // 5. Seed a verbose disposable rule, preview deterministic rewrite (--dry-run), apply, and verify byte-for-byte undo restoration
    const globalVault = path.join(globalAgentDir, 'skills', 'total-recall', 'memory-vault');
    const rulePath = path.join(globalVault, 'invariants', 'disposable-verbose-rule.md');
    fs.mkdirSync(path.dirname(rulePath), { recursive: true });
    fs.writeFileSync(
      rulePath,
      [
        '---',
        'type: memory',
        'slug: disposable-verbose-rule',
        'category: invariants',
        'title: Verbose disposable test directive for clean undo verification',
        'status: active',
        'confidence: 1',
        'importance: 4',
        'modality: must',
        'tags:',
        '  - context:universal',
        'schema_version: 2',
        '---',
        'Every agent across every harness and session must verify the release manifest `--checksum` flag before activating `present preflight stage-local`. Previously on 2026-12-01, an unreviewed staging artifact drifted from the baseline archive during manual rollout.',
        '',
      ].join('\n'),
      'utf8',
    );
    const originalSha = sha256File(rulePath);

    const scanRes = runStagedCli(presentBin, ['system-curator', 'scan', '--global', '--force', '--json'], { cwd: projectDir, env });
    expect(scanRes.status, scanRes.stderr).toBe(0);
    const scanJson = JSON.parse(scanRes.stdout);
    expect(scanJson.ok).toBe(true);
    expect(scanJson.dossierId).toBeTruthy();

    // Preview (--dry-run) leaves vault bytes completely untouched
    const previewRes = runStagedCli(
      presentBin,
      ['system-curator', 'grade', '--dossier', scanJson.dossierId, '--deterministic', '--dry-run', '--json'],
      { cwd: projectDir, env },
    );
    expect(previewRes.status, previewRes.stderr).toBe(0);
    const previewJson = JSON.parse(previewRes.stdout);
    expect(previewJson.ok).toBe(true);
    expect(previewJson.dryRun).toBe(true);
    expect(previewJson.applied).toBe(false);
    expect(sha256File(rulePath)).toBe(originalSha);

    // Apply snapshots and writes verified concise review
    const applyRes = runStagedCli(
      presentBin,
      ['system-curator', 'grade', '--dossier', scanJson.dossierId, '--deterministic', '--apply', '--json'],
      { cwd: projectDir, env },
    );
    expect(applyRes.status, applyRes.stderr).toBe(0);
    const applyJson = JSON.parse(applyRes.stdout);
    expect(applyJson.ok).toBe(true);
    expect(applyJson.applied).toBe(true);
    expect(applyJson.transactionId).toMatch(/^tx-/);
    expect(applyJson.updatedFilesCount).toBeGreaterThanOrEqual(1);
    expect(sha256File(rulePath)).not.toBe(originalSha);
    expect(fs.readFileSync(rulePath, 'utf8')).toContain('x_context_concise:');

    // Undo transactionally restores exact original SHA-256
    const undoRes = runStagedCli(
      presentBin,
      ['system-curator', 'undo', '--tx', applyJson.transactionId, '--json'],
      { cwd: projectDir, env },
    );
    expect(undoRes.status, undoRes.stderr).toBe(0);
    const undoJson = JSON.parse(undoRes.stdout);
    expect(undoJson.ok).toBe(true);
    expect(undoJson.restored).toBe(true);
    expect(undoJson.restoredFilesCount).toBeGreaterThanOrEqual(1);
    expect(sha256File(rulePath)).toBe(originalSha);
  }, 180_000);

  it.runIf(process.env.TR_VERIFY_SC20_FULL === '1')('upgrades a disposable 3.52.47 install to 3.52.48, provisions system-curator #20, preserves vault + legacy records, and verifies post-upgrade receipts', async () => {
    const root = createIsolatedRoot('present-sc20-upgrade-');
    const baselineTarName = execFileSync(
      'npm',
      ['pack', 'total-recall-brain@3.52.47', '--silent', '--pack-destination', root],
      { cwd: root, encoding: 'utf8' },
    ).trim().split('\n').at(-1);
    const candidateTarName = execFileSync(
      'npm',
      ['pack', '--silent', '--ignore-scripts', '--pack-destination', root],
      { cwd: PACKAGE_ROOT, encoding: 'utf8' },
    ).trim().split('\n').at(-1);

    const prefix47 = path.join(root, 'v47');
    const prefix48 = path.join(root, 'v48');
    await stageHarnessPackage(path.join(root, baselineTarName), path.join(PACKAGE_ROOT, 'node_modules'), prefix47);
    await stageHarnessPackage(path.join(root, candidateTarName), path.join(PACKAGE_ROOT, 'node_modules'), prefix48);

    const activeLink = path.join(root, 'active');
    fs.symlinkSync(prefix47, activeLink);
    const activeBin = path.join(activeLink, 'bin', 'present');
    const env = cleanIsolatedEnv(root, path.join(activeLink, 'bin'));
    const projectDir = path.join(root, 'upgrade-project');
    fs.mkdirSync(projectDir, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: projectDir });

    // Initialize on 3.52.47 (19 bundled plugins, before system-curator existed)
    expect(runStagedCli(activeBin, ['init', '--yes'], { cwd: projectDir, env }).status).toBe(0);
    expect(runStagedCli(activeBin, ['init', '--project', '--yes'], { cwd: projectDir, env }).status).toBe(0);
    const globalAgentDir = path.join(env.HOME, '.agent');
    const pluginsDir = path.join(globalAgentDir, 'skills', 'total-recall', 'plugins');
    expect(fs.existsSync(path.join(pluginsDir, 'system-curator', 'plugin.json'))).toBe(false);

    // Store owner memories and legacy Research records before upgrade
    expect(runStagedCli(activeBin, ['remember', 'fact', 'Retained machine fact across 3.52.47 -> 3.52.48 upgrade.', '--global'], { cwd: projectDir, env }).status).toBe(0);
    expect(runStagedCli(activeBin, ['remember', 'fact', 'Retained project fact across 3.52.47 -> 3.52.48 upgrade.', '--project'], { cwd: projectDir, env }).status).toBe(0);
    const legacyResearchFile = path.join(globalAgentDir, 'skills', 'total-recall', 'research-queue.jsonl');
    const legacyPayload = '{"id":"legacy-research-item","status":"retained"}\n';
    fs.writeFileSync(legacyResearchFile, legacyPayload, 'utf8');

    const snapshotDir = (dir, base = dir, acc = new Map()) => {
      if (!fs.existsSync(dir)) return acc;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) snapshotDir(full, base, acc);
        else if (entry.isFile()) {
          const bytes = fs.readFileSync(full);
          acc.set(path.relative(base, full), {
            sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
            bytes,
          });
        }
      }
      return acc;
    };
    const machineVaultDir = path.join(globalAgentDir, 'skills', 'total-recall', 'memory-vault');
    const projectVaultDir = path.join(projectDir, '.agent', 'skills', 'total-recall', 'memory-vault');
    const beforeMachineVault = snapshotDir(machineVaultDir);
    const beforeProjectVault = snapshotDir(projectVaultDir);
    expect(beforeMachineVault.size).toBeGreaterThan(0);
    expect(beforeProjectVault.size).toBeGreaterThan(0);

    // Switch binary to 3.52.48 and run upgrade
    fs.unlinkSync(activeLink);
    fs.symlinkSync(prefix48, activeLink);
    const excludedRoots = JSON.stringify([
      pluginsDir,
      path.join(projectDir, '.agent', 'skills', 'total-recall', 'plugins'),
    ]);
    const upgradeRes = runStagedCli(
      activeBin,
      ['update', '--all-brains', '--apply'],
      { cwd: projectDir, env, extraEnv: { TR_UPDATE_EXCLUDED_ROOTS: excludedRoots } },
    );
    expect(upgradeRes.status, upgradeRes.stderr || upgradeRes.stdout).toBe(0);

    // Verify system-curator #20 arrived on upgrade, vaults survived byte-for-byte, and all 20 bundled plugins are present
    for (const id of DEFAULT_PLUGIN_IDS) {
      expect(fs.existsSync(path.join(pluginsDir, id, 'plugin.json')), `missing ${id} after upgrade`).toBe(true);
    }
    expect(fs.readFileSync(legacyResearchFile, 'utf8')).toBe(legacyPayload);
    const afterMachineVault = snapshotDir(machineVaultDir);
    const afterProjectVault = snapshotDir(projectVaultDir);
    expect(afterMachineVault.has(path.join('system', 'plugins', 'system-curator.md'))).toBe(true);
    const isBundledPluginRecord = (rel) => {
      const normalized = rel.split(path.sep).join('/');
      if (!normalized.startsWith('system/plugins/') || !normalized.endsWith('.md')) return false;
      const pluginId = path.basename(normalized, '.md');
      return DEFAULT_PLUGIN_IDS.includes(pluginId);
    };
    for (const [rel, beforeEntry] of beforeMachineVault) {
      const afterEntry = afterMachineVault.get(rel);
      expect(afterEntry, `machine vault file ${rel} missing after upgrade`).toBeTruthy();
      if (rel.startsWith(`.events${path.sep}`) || rel.startsWith('.events/')) {
        // SSSS event logs are append-only when bundled default plugin upgrades/additions are recorded
        expect(
          afterEntry.bytes.subarray(0, beforeEntry.bytes.length).equals(beforeEntry.bytes),
          `machine vault event log ${rel} was not preserved append-only`,
        ).toBe(true);
      } else if (isBundledPluginRecord(rel)) {
        // Bundled default plugin activation records legitimately advance to 3.52.48 versions
        expect(afterEntry.bytes.length).toBeGreaterThan(0);
      } else {
        expect(afterEntry.sha256, `machine vault file ${rel} mutated during upgrade`).toBe(beforeEntry.sha256);
      }
    }
    for (const [rel, beforeEntry] of beforeProjectVault) {
      const afterEntry = afterProjectVault.get(rel);
      expect(afterEntry, `project vault file ${rel} missing after upgrade`).toBeTruthy();
      if (rel.startsWith(`.events${path.sep}`) || rel.startsWith('.events/')) {
        expect(
          afterEntry.bytes.subarray(0, beforeEntry.bytes.length).equals(beforeEntry.bytes),
          `project vault event log ${rel} was not preserved append-only`,
        ).toBe(true);
      } else if (isBundledPluginRecord(rel)) {
        expect(afterEntry.bytes.length).toBeGreaterThan(0);
      } else {
        expect(afterEntry.sha256, `project vault file ${rel} mutated during upgrade`).toBe(beforeEntry.sha256);
      }
    }

    // Verify post-upgrade preflight receipt and present.cli.return.v1 receipt inspection
    expect(runStagedCli(activeBin, ['preflight', 'ack', '--task', 'Post-upgrade receipt check', '--action', 'read'], { cwd: projectDir, env }).status).toBe(0);
    const postReceipts = runStagedCli(activeBin, ['system-curator', 'receipts', '--json'], { cwd: projectDir, env });
    expect(postReceipts.status, postReceipts.stderr).toBe(0);
    expect(JSON.parse(postReceipts.stdout).receiptCount).toBeGreaterThanOrEqual(1);
    const returnFiles = fs.readdirSync(path.join(env.HOME, '.present', 'cli-returns')).filter((f) => f.endsWith('.json'));
    expect(returnFiles.length).toBeGreaterThan(0);
  }, 240_000);

  it.runIf(process.env.TR_VERIFY_SC20_FULL === '1')('renders all 20 bundled Plugin Homes in Chrome CDP across mobile (390x844) and desktop (1440x900) light/dark viewports', async () => {
    const { createDevPreviewServer } = await import(
      pathToFileURL(
        path.join(PACKAGE_ROOT, 'scaffold', '.agent', 'skills', 'total-recall', 'plugins', 'plugin-manager', 'dev-preview.mjs'),
      ).href
    );
    const browserEnginePath = path.join(
      os.homedir(),
      '.agent',
      'skills',
      'total-recall',
      'plugins',
      'browser',
      'engine-manager.mjs',
    );
    expect(fs.existsSync(browserEnginePath)).toBe(true);
    const { browserManager } = await import(pathToFileURL(browserEnginePath).href);
    const qaRoot = createIsolatedRoot('present-sc20-browser-qa-');
    const qaBrainDir = path.join(qaRoot, 'brain');
    fs.mkdirSync(qaBrainDir, { recursive: true });
    const results = [];

    for (const id of DEFAULT_PLUGIN_IDS) {
      const pluginPath = id === 'skill-manager'
        ? path.join(PACKAGE_ROOT, 'node_modules', 'tr-plugin-skill-manager')
        : path.join(PACKAGE_ROOT, 'scaffold', '.agent', 'skills', 'total-recall', 'plugins', id);
      const server = await createDevPreviewServer({
        pathArg: pluginPath,
        port: 0,
        watch: false,
      });
      try {
        const report = await browserManager.runQaAudit({
          url: server.url,
          watch: false,
          brainDir: qaBrainDir,
        });
        const reach = report.checks?.find((c) => c.id === 'reachable');
        const surface = report.checks?.find((c) => c.id === 'interactive-surface');
        const overflow = report.checks?.find((c) => c.id === 'zero-horizontal-overflow');
        const pw = report.checks?.find((c) => c.id === 'no-password-inputs');

        expect(reach?.ok, `${id} unreachable in Chrome CDP`).toBe(true);
        expect(surface?.ok, `${id} rendered no interactive/shadow surface`).toBe(true);
        expect(overflow?.ok, `${id} had horizontal overflow (${overflow?.maxHorizontalOverflowPx}px)`).toBe(true);
        expect(report.matrix?.length).toBe(4);
        if (id !== 'auth') {
          expect(pw?.ok, `${id} rendered unexpected password input outside Auth`).toBe(true);
        }
        results.push({
          id,
          engine: report.engine,
          shadowHosts: report.shadowHosts,
          interactiveCount: report.interactiveCount,
          maxOverflowPx: overflow?.maxHorizontalOverflowPx ?? 0,
        });
      } finally {
        await server.close();
      }
    }

    expect(results).toHaveLength(20);
  }, 360_000);

  it.runIf(process.env.TR_VERIFY_SC20_FULL === '1')('boots native backend server node src/server/index.mjs cleanly and answers /health + /api/brand', async () => {
    const pkgVersion = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')).version;
    const port = await new Promise((resolve, reject) => {
      const probe = net.createServer();
      probe.once('error', reject);
      probe.listen(0, () => {
        const addr = probe.address();
        const assigned = typeof addr === 'object' && addr ? addr.port : 0;
        probe.close(() => resolve(assigned));
      });
    });
    expect(port).toBeGreaterThan(0);

    const bootRoot = createIsolatedRoot('present-sc20-native-boot-');
    const presentEntry = path.join(PACKAGE_ROOT, 'bin', 'total-recall.mjs');
    const bootEnv = cleanIsolatedEnv(bootRoot, path.dirname(process.execPath));
    expect(runStagedCli(presentEntry, ['init', '--yes'], { cwd: bootRoot, env: bootEnv }).status).toBe(0);

    const httpGetJson = (reqPath) =>
      new Promise((resolve, reject) => {
        const req = http.get({ port, path: reqPath, timeout: 3000 }, (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => { body += chunk; });
          res.on('end', () => {
            try {
              resolve({ statusCode: res.statusCode, json: JSON.parse(body) });
            } catch (err) {
              reject(err);
            }
          });
        });
        req.on('error', reject);
        req.on('timeout', () => { req.destroy(new Error('timeout')); });
      });

    const child = spawn(process.execPath, ['src/server/index.mjs'], {
      cwd: PACKAGE_ROOT,
      env: {
        ...bootEnv,
        PORT: String(port),
        TR_MONITOR_PORT: '0',
        TR_SERVER_PID_FILE: path.join(bootRoot, 'staged-server.pid'),
        DISABLE_DAEMON: 'true',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    try {
      let health = null;
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        if (child.exitCode !== null) {
          throw new Error(`Native server exited prematurely with code ${child.exitCode}`);
        }
        try {
          const res = await httpGetJson('/health');
          if (res.statusCode === 200) {
            health = res.json;
            break;
          }
        } catch {
          // wait for server listen
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      expect(health).toBeTruthy();
      expect(health.version).toBe(pkgVersion);

      const brand = await httpGetJson('/api/brand');
      expect(brand.statusCode).toBe(200);
      expect(brand.json).toBeTruthy();
    } finally {
      if (child.exitCode === null) {
        child.kill('SIGTERM');
        await new Promise((resolve) => {
          const timer = setTimeout(() => {
            try { child.kill('SIGKILL'); } catch {}
            resolve();
          }, 4000);
          child.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    }
  }, 60_000);
});
