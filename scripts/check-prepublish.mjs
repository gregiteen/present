#!/usr/bin/env node
/**
 * Fail-fast prepublishOnly runner (PR-SHIP-FAST-01).
 *
 * Always runs source + release-receipt check and publish-only checks
 * (`check:plugin-versions`, `check:help`, `check:harness-install`).
 * Skips the 4 checks already enforced by `code-quality` (`memory-package`,
 * `dist-freshness`, `ssss-registry`, `scaffold-brain-state`) only when the
 * latest `code-quality` report is clean, non-stale, and matches current HEAD.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CODE_QUALITY_COVERED = [
  { id: 'memory-package', cmd: ['npm', 'run', 'check:package'] },
  { id: 'dist-freshness', cmd: ['npm', 'run', 'check:dist'] },
  { id: 'ssss-registry', cmd: ['npm', 'run', 'check:ssss-registry'] },
  { id: 'scaffold-brain-state', cmd: ['node', 'scripts/check-scaffold-state.mjs'] },
];

const PUBLISH_ONLY_CHECKS = [
  ['node', 'scripts/check-publish-source.mjs'],
  ['npm', 'run', 'check:plugin-versions'],
  ['npm', 'run', 'check:help'],
  ['npm', 'run', 'check:harness-install'],
];

export function hasFreshPassedCodeQuality(root, { readFile = fs.readFileSync, exists = fs.existsSync, getHead = null, env = process.env } = {}) {
  if (env.TR_PREPUBLISH_FORCE_ALL === '1') return false;
  const reportPath = path.join(root, '.agent/skills/code-quality/reports/latest.json');
  if (!exists(reportPath)) return false;
  let report;
  try {
    report = JSON.parse(readFile(reportPath, 'utf8'));
  } catch {
    return false;
  }
  if (!report || report.status !== 'passed' || Number(report.blockingFindings ?? report.findingsCount ?? 1) !== 0) {
    return false;
  }
  const staleFiles = report.staleFiles || report.stale || [];
  if (Array.isArray(staleFiles) && staleFiles.length > 0) return false;
  const ranChecks = new Set(Array.isArray(report.checks) ? report.checks : Array.isArray(report.ran) ? report.ran : []);
  if (CODE_QUALITY_COVERED.some(({ id }) => !ranChecks.has(id))) return false;
  const reportCommit = String(report.head || report.commit || report.revision || '').trim();
  if (!/^[a-f0-9]{7,40}$/i.test(reportCommit)) return false;
  let currentHead = '';
  try {
    currentHead = getHead
      ? String(getHead(root) || '').trim()
      : execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', timeout: 10000 }).trim();
  } catch {
    return false;
  }
  return Boolean(currentHead) && currentHead.startsWith(reportCommit);
}

function runCmd(args, root) {
  const res = spawnSync(args[0], args.slice(1), { cwd: root, stdio: 'inherit', env: process.env });
  if (res.error) throw res.error;
  if (res.status !== 0) process.exit(res.status ?? 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  // 1. Source & release-receipt guard runs first (fail-fast).
  runCmd(PUBLISH_ONLY_CHECKS[0], root);

  // 2. Skip duplicated code-quality gates only if a fresh passed report matches HEAD.
  if (hasFreshPassedCodeQuality(root)) {
    console.log('ℹ️ Skipping 4 checks already passed in fresh code-quality report matching HEAD (memory-package, dist-freshness, ssss-registry, scaffold-brain-state).');
  } else {
    for (const check of CODE_QUALITY_COVERED) {
      runCmd(check.cmd, root);
    }
  }

  // 3. Always run publish-only checks.
  for (const args of PUBLISH_ONLY_CHECKS.slice(1)) {
    runCmd(args, root);
  }
}
