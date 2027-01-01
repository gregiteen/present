#!/usr/bin/env node
/**
 * System Curator CLI Handler
 * Assistant-Teacher SSSS, Rules, and CLI metadata curator across Present brains and post-preflight receipts.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import {
  RULE_CATEGORIES,
  TEACHER_GRADING_SCHEMA,
  auditCliManifestMetadata,
  buildCuratorDossier,
  buildTeacherGradingPrompt,
  computeConciseSourceHash,
  gradeCuratorDossier,
  wrapCliReturnEnvelope,
} from './capability/index.mjs';

const PLUGIN_ID = 'system-curator';
const VERSION = '0.1.0';
const RULE_CATEGORY_SET = new Set(RULE_CATEGORIES);

function sha256(text) {
  return crypto.createHash('sha256').update(String(text || '')).digest('hex');
}

function globalBrainDir() {
  return path.join(os.homedir(), '.agent', 'skills', 'total-recall');
}

function preflightReceiptDir() {
  return path.join(os.homedir(), '.agent', 'tr-preflight');
}

function curatorStoreDir(brainDir = globalBrainDir()) {
  const dir = path.join(brainDir, 'memory-derived', 'system-curator');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function parseFrontmatterDoc(raw = '', fallbackSlug = '') {
  const match = String(raw || '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return { frontmatterRaw: '', meta: { slug: fallbackSlug, status: 'active' }, body: String(raw || '').trim() };
  }
  const block = match[1];
  const body = match[2].trim();
  const scalar = (key) => {
    const m = block.match(new RegExp(`^${key}\\s*:\\s*["']?([^"'\\r\\n]+)["']?`, 'm'));
    return m?.[1]?.trim() ?? null;
  };
  const tags = [];
  const tagsBlock = block.match(/^tags\s*:\s*\r?\n((?:[ \t]+-\s*.+\r?\n?)*)/m);
  if (tagsBlock) {
    for (const line of tagsBlock[1].split(/\r?\n/)) {
      const item = line.match(/^\s*-\s*["']?([^"'\r\n]+)["']?/);
      if (item?.[1]?.trim()) tags.push(item[1].trim());
    }
  }
  const immutable = /^immutable\s*:\s*true\b/m.test(block);
  const supersededByRaw = scalar('superseded_by');
  const superseded_by = supersededByRaw && supersededByRaw !== 'null' ? supersededByRaw : null;
  const routesToSkillsMatch = block.match(/^routes_to_skills\s*:\s*\[([^\]]*)\]/m);
  const routesToSkills = [];
  if (routesToSkillsMatch) {
    routesToSkills.push(
      ...routesToSkillsMatch[1].split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean),
    );
  } else {
    const routesList = block.match(/^routes_to_skills\s*:\s*\r?\n((?:[ \t]+-\s*.+\r?\n?)*)/m);
    if (routesList) {
      for (const line of routesList[1].split(/\r?\n/)) {
        const item = line.match(/^\s*-\s*["']?([^"'\r\n]+)["']?/);
        if (item?.[1]?.trim()) routesToSkills.push(item[1].trim());
      }
    }
  }

  return {
    frontmatterRaw: block,
    meta: {
      slug: scalar('slug') || fallbackSlug,
      category: scalar('category'),
      title: scalar('title') || fallbackSlug,
      status: scalar('status') || 'active',
      updated_at: scalar('updated') || scalar('timestamp'),
      expires_at: scalar('expires_at'),
      priority: scalar('priority'),
      project: scalar('project'),
      modality: scalar('modality') || 'descriptive',
      immutable,
      superseded_by,
      tags,
      routes_to_skills: routesToSkills,
    },
    body,
  };
}

function loadVaultDocuments(brainDir, layer = 'global') {
  const vaultDir = path.join(brainDir, 'memory-vault');
  if (!fs.existsSync(vaultDir)) return { rules: [], nodes: [], contentHash: sha256('empty') };

  const rules = [];
  const nodes = [];
  const hashes = [];

  for (const catEntry of fs.readdirSync(vaultDir, { withFileTypes: true })) {
    if (!catEntry.isDirectory() || catEntry.name.startsWith('.')) continue;
    const catDir = path.join(vaultDir, catEntry.name);
    for (const fileEntry of fs.readdirSync(catDir, { withFileTypes: true })) {
      if (!fileEntry.isFile() || !fileEntry.name.endsWith('.md')) continue;
      const fullPath = path.join(catDir, fileEntry.name);
      const raw = fs.readFileSync(fullPath, 'utf8');
      const fallbackSlug = fileEntry.name.replace(/\.md$/, '');
      const parsed = parseFrontmatterDoc(raw, fallbackSlug);
      const category = parsed.meta.category || catEntry.name;
      const docHash = sha256(raw);
      hashes.push(`${category}/${parsed.meta.slug}:${docHash}`);

      const doc = {
        slug: parsed.meta.slug,
        title: parsed.meta.title,
        category,
        layer,
        status: parsed.meta.status,
        updated_at: parsed.meta.updated_at,
        expires_at: parsed.meta.expires_at,
        priority: parsed.meta.priority,
        project: parsed.meta.project,
        modality: parsed.meta.modality,
        immutable: parsed.meta.immutable,
        superseded_by: parsed.meta.superseded_by,
        tags: parsed.meta.tags,
        routes_to_skills: parsed.meta.routes_to_skills,
        body: parsed.body,
        filePath: fullPath,
        sha256: docHash,
      };
      nodes.push(doc);

      if (
        RULE_CATEGORY_SET.has(category) &&
        doc.status === 'active' &&
        !doc.superseded_by &&
        !doc.tags.includes('context:policy')
      ) {
        rules.push(doc);
      }
    }
  }

  hashes.sort();
  return {
    rules,
    nodes,
    contentHash: sha256(hashes.join('\n')),
  };
}

function loadInstalledPluginManifests(filterId = null) {
  const pluginsDir = path.join(globalBrainDir(), 'plugins');
  if (!fs.existsSync(pluginsDir)) return [];
  const manifests = [];
  for (const name of fs.readdirSync(pluginsDir).filter((n) => !n.startsWith('.')).sort()) {
    const manifestPath = path.join(pluginsDir, name, 'plugin.json');
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (filterId && parsed.id !== filterId && name !== filterId) continue;
      manifests.push(parsed);
    } catch {
      // skip unreadable manifest
    }
  }
  return manifests;
}

function readPreflightReceipts(limit = 15) {
  const dir = preflightReceiptDir();
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json') && !f.startsWith('skillrules-index-'))
    .map((f) => {
      const full = path.join(dir, f);
      try {
        const stat = fs.statSync(full);
        return { name: f, full, mtimeMs: stat.mtimeMs };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, Math.max(1, limit));

  const receipts = [];
  for (const item of files) {
    try {
      const raw = JSON.parse(fs.readFileSync(item.full, 'utf8'));
      const ruleCount = raw.rules && typeof raw.rules === 'object' ? Object.keys(raw.rules).length : 0;
      receipts.push({
        id: item.name.replace(/\.json$/, ''),
        at: raw.at || new Date(item.mtimeMs).toISOString(),
        repo: raw.repo || null,
        actions: raw.actions || null,
        ready: Boolean(raw.ready),
        rulesVerify: raw.rules_verify || 'unknown',
        ruleCount,
        rulesHash: raw.rules_hash || null,
      });
    } catch {
      // skip malformed receipt
    }
  }
  return receipts;
}

function readSavedAiProfiles() {
  try {
    const raw = execFileSync('present', ['ai-models', 'profile', 'list'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 12000,
    });
    const parsed = JSON.parse(raw);
    const profiles = Array.isArray(parsed?.profiles) ? parsed.profiles : [];
    return {
      assistant: profiles.find((p) => p.key === 'system-curator/assistant') || null,
      teacher: profiles.find((p) => p.key === 'system-curator/teacher') || null,
    };
  } catch {
    return { assistant: null, teacher: null };
  }
}

function invokeTeacherModel(proposals) {
  const store = curatorStoreDir();
  const reqPath = path.join(store, `teacher-infer-req-${Date.now()}.json`);
  const payload = {
    app: 'system-curator',
    use: 'teacher',
    messages: buildTeacherGradingPrompt(proposals),
    schema: TEACHER_GRADING_SCHEMA,
    maxTokens: 4096,
    timeoutMs: 90000,
  };
  fs.writeFileSync(reqPath, JSON.stringify(payload, null, 2));
  try {
    const out = execFileSync('present', ['ai-models', 'infer', '--input', reqPath, '--json'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 95000,
    });
    const parsed = JSON.parse(out);
    const text = parsed?.text ?? parsed?.output ?? parsed?.result;
    const structured =
      parsed?.structured ??
      (typeof text === 'string' ? JSON.parse(text) : text);
    return {
      ok: true,
      model: parsed?.receipt?.model || parsed?.target?.model || parsed?.model || 'system-curator/teacher',
      provider: parsed?.receipt?.provider || parsed?.target?.provider || parsed?.provider || 'ai-models',
      judgments: Array.isArray(structured?.judgments) ? structured.judgments : [],
    };
  } catch (err) {
    return {
      ok: false,
      model: 'deterministic-invariant-verifier',
      provider: 'local-fallback',
      error: err?.message ? String(err.message).split('\n')[0] : 'ai-models infer unavailable',
      judgments: [],
    };
  } finally {
    try { fs.unlinkSync(reqPath); } catch { /* ignore */ }
  }
}

function resolveTargetBrain(values) {
  if (values.global || !values.repo) {
    return { scope: 'global', brainDir: globalBrainDir(), rootDir: globalBrainDir() };
  }
  const candidate = path.resolve(values.repo);
  const directBrain = path.join(candidate, '.agent', 'skills', 'total-recall');
  if (fs.existsSync(directBrain)) {
    return { scope: path.basename(candidate), brainDir: directBrain, rootDir: candidate };
  }
  const namedRepo = path.join(os.homedir(), 'github', values.repo);
  const namedBrain = path.join(namedRepo, '.agent', 'skills', 'total-recall');
  if (fs.existsSync(namedBrain)) {
    return { scope: path.basename(namedRepo), brainDir: namedBrain, rootDir: namedRepo };
  }
  throw new Error(`No registered SSSS/Present brain found for "${values.repo}"`);
}

function emitOutput(envelope, json, textLines = []) {
  if (process.env.TR_PLUGIN_COMMAND_MODE === 'composable') return { data: envelope };
  if (json) {
    console.log(JSON.stringify(envelope, null, 2));
  } else {
    console.log(textLines.join('\n'));
    if (envelope._meta?.next_commands?.length) {
      console.log(`Next: ${envelope._meta.next_commands[0]}`);
    }
  }
  return envelope;
}

function readLedgerState(storeDir) {
  const statePath = path.join(storeDir, 'ledger.json');
  if (!fs.existsSync(statePath)) {
    return { lastContentHashByScope: {}, latestDossierId: null, latestGradeId: null, transactions: [] };
  }
  try {
    return JSON.parse(fs.readFileSync(statePath, 'utf8'));
  } catch {
    return { lastContentHashByScope: {}, latestDossierId: null, latestGradeId: null, transactions: [] };
  }
}

function writeLedgerState(storeDir, state) {
  const statePath = path.join(storeDir, 'ledger.json');
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
}

function upsertConciseReviewBlock(rawMarkdown, bodyHash, directive) {
  const match = String(rawMarkdown || '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return null;
  let fm = match[1];
  const body = match[2];
  const escaped = String(directive || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const conciseYaml = [
    'x_context_concise:',
    `  source_hash: ${bodyHash}`,
    '  verdict: verified',
    `  directive: "${escaped}"`,
  ].join('\n');

  if (/^x_context_concise\s*:/m.test(fm)) {
    fm = fm.replace(/^x_context_concise\s*:\r?\n(?:[ \t]+.+\r?\n?)*/m, `${conciseYaml}\n`);
  } else {
    fm = `${fm.trimEnd()}\n${conciseYaml}`;
  }
  return `---\n${fm.trimEnd()}\n---\n${body}`;
}

async function cmdStatus(args, startedAtMs) {
  const json = args.includes('--json');
  const storeDir = curatorStoreDir();
  const ledger = readLedgerState(storeDir);
  const profiles = readSavedAiProfiles();
  const receipts = readPreflightReceipts(5);
  const warnings = [];
  if (!profiles.assistant) warnings.push('AI Models profile system-curator/assistant is not configured');
  if (!profiles.teacher) warnings.push('AI Models profile system-curator/teacher is not configured');

  const implemented = ['status', 'receipts', 'scan', 'grade', 'cli-audit', 'daily', 'undo'];
  const envelope = wrapCliReturnEnvelope(
    {
      version: VERSION,
      implemented,
      profiles: {
        assistant: profiles.assistant
          ? `${profiles.assistant.primary.provider}:${profiles.assistant.primary.model}`
          : null,
        teacher: profiles.teacher
          ? `${profiles.teacher.primary.provider}:${profiles.teacher.primary.model}`
          : null,
      },
      ledger: {
        latestDossierId: ledger.latestDossierId,
        latestGradeId: ledger.latestGradeId,
        transactionCount: Array.isArray(ledger.transactions) ? ledger.transactions.length : 0,
        recentPreflightReceipts: receipts.length,
      },
    },
    {
      command: 'status',
      effect: 'read',
      startedAtMs,
      warnings,
      returnsContract: { implemented: 'string[]', profiles: 'object', ledger: 'object' },
      nextCommands: ['present system-curator scan --global --json'],
    },
  );

  return emitOutput(envelope, json, [
    `System Curator v${VERSION} (${implemented.length} commands)`,
    `  Assistant profile: ${envelope.profiles.assistant || 'unconfigured (deterministic fallback active)'}`,
    `  Teacher profile:   ${envelope.profiles.teacher || 'unconfigured (deterministic invariant fallback active)'}`,
    `  Latest dossier:    ${ledger.latestDossierId || 'none'}`,
    `  Latest grade:      ${ledger.latestGradeId || 'none'}`,
  ]);
}

async function cmdReceipts(args, startedAtMs) {
  const { values } = parseArgs({
    args,
    options: { limit: { type: 'string' }, json: { type: 'boolean' } },
    strict: false,
  });
  const limit = Number.isFinite(Number(values.limit)) ? Number(values.limit) : 12;
  const receipts = readPreflightReceipts(limit);
  const byRepo = new Map();
  for (const r of receipts) {
    const key = r.repo || 'global';
    if (!byRepo.has(key)) {
      byRepo.set(key, {
        repo: key,
        latestAt: r.at,
        ruleCount: r.ruleCount,
        rulesVerify: r.rulesVerify,
        needsCuration: r.ruleCount > 55 || r.rulesVerify !== 'ok',
      });
    }
  }
  const dirtyBrains = [...byRepo.values()].filter((b) => b.needsCuration);
  const envelope = wrapCliReturnEnvelope(
    {
      receiptCount: receipts.length,
      dirtyBrainCount: dirtyBrains.length,
      dirtyBrains,
      recentReceipts: receipts,
    },
    {
      command: 'receipts',
      effect: 'read',
      startedAtMs,
      returnsContract: { receiptCount: 'number', dirtyBrains: 'object[]', recentReceipts: 'object[]' },
      nextCommands: ['present system-curator scan --global --json'],
    },
  );

  return emitOutput(envelope, Boolean(values.json), [
    `Post-preflight receipts inspected: ${receipts.length} (${dirtyBrains.length} brain(s) flagged for rule compaction)`,
    ...dirtyBrains.slice(0, 6).map((b) => `  - ${b.repo}: ${b.ruleCount} rules served (verify=${b.rulesVerify})`),
  ]);
}

async function cmdScan(args, startedAtMs) {
  const { values } = parseArgs({
    args,
    options: {
      repo: { type: 'string' },
      global: { type: 'boolean' },
      force: { type: 'boolean' },
      json: { type: 'boolean' },
    },
    strict: false,
  });

  const target = resolveTargetBrain(values);
  const storeDir = curatorStoreDir();
  const ledger = readLedgerState(storeDir);
  const vault = loadVaultDocuments(target.brainDir, target.scope);

  if (!values.force && ledger.lastContentHashByScope?.[target.scope] === vault.contentHash && ledger.latestDossierId) {
    const existingPath = path.join(storeDir, `${ledger.latestDossierId}.json`);
    if (fs.existsSync(existingPath)) {
      const cached = JSON.parse(fs.readFileSync(existingPath, 'utf8'));
      const envelope = wrapCliReturnEnvelope(
        {
          dossierId: ledger.latestDossierId,
          scope: target.scope,
          shortCircuited: true,
          contentHash: vault.contentHash,
          metrics: cached.metrics,
          ssssDaily: cached.ssssDaily,
          topProposals: (cached.proposals || []).slice(0, 10),
        },
        {
          command: 'scan',
          effect: 'write',
          startedAtMs,
          ssssRevision: vault.contentHash.slice(0, 16),
          nextCommands: [`present system-curator grade --dossier ${ledger.latestDossierId} --dry-run --json`],
        },
      );
      return emitOutput(envelope, Boolean(values.json), [
        `Assistant scan short-circuited at 0 tokens (unchanged SSSS hash ${vault.contentHash.slice(0, 12)} for ${target.scope}).`,
        `  Active rules: ${cached.metrics.activeRulesCount} · Proposals: ${cached.metrics.proposalsCount}`,
      ]);
    }
  }

  const manifests = target.scope === 'global' ? loadInstalledPluginManifests().slice(0, 25) : [];
  const receipts = readPreflightReceipts(15);
  const dossier = buildCuratorDossier({
    scope: target.scope,
    rules: vault.rules,
    nodes: vault.nodes,
    manifests,
    preflightReceipts: receipts,
    budgetTokens: 7000,
  });

  const dossierId = `dossier-${target.scope}-${Date.now()}`;
  const dossierPath = path.join(storeDir, `${dossierId}.json`);
  fs.writeFileSync(dossierPath, JSON.stringify({ dossierId, contentHash: vault.contentHash, ...dossier }, null, 2));

  ledger.lastContentHashByScope = ledger.lastContentHashByScope || {};
  ledger.lastContentHashByScope[target.scope] = vault.contentHash;
  ledger.latestDossierId = dossierId;
  writeLedgerState(storeDir, ledger);

  const envelope = wrapCliReturnEnvelope(
    {
      dossierId,
      dossierPath,
      scope: target.scope,
      shortCircuited: false,
      contentHash: vault.contentHash,
      metrics: dossier.metrics,
      duplicateClusters: dossier.duplicateClusters.slice(0, 8),
      ssssDaily: dossier.ssssDaily,
      topProposals: dossier.proposals.slice(0, 12).map((p) => ({
        slug: p.slug,
        originalTokens: p.originalTokens,
        candidateTokens: p.candidateTokens,
        savedReadCapsuleTokens: p.savedReadCapsuleTokens,
        destination: p.destination,
        proposedConcise: p.proposedConcise,
      })),
    },
    {
      command: 'scan',
      effect: 'write',
      startedAtMs,
      ssssRevision: vault.contentHash.slice(0, 16),
      receiptSha256: sha256(JSON.stringify(dossier.metrics)),
      returnsContract: { dossierId: 'string', metrics: 'object', topProposals: 'object[]' },
      nextCommands: [`present system-curator grade --dossier ${dossierId} --dry-run --json`],
    },
  );

  return emitOutput(envelope, Boolean(values.json), [
    `Assistant scan saved ${dossierId} (${target.scope})`,
    `  Active rules: ${dossier.metrics.activeRulesCount} (${dossier.metrics.totalActiveRuleTokens} total tokens)`,
    `  Duplicate clusters: ${dossier.metrics.duplicateClusterCount} (${dossier.metrics.duplicateRulesToMerge} mergeable rules)`,
    `  Projected global read capsule: ${dossier.metrics.projectedGlobalReadCapsuleTokens} tokens (saves ~${dossier.metrics.estimatedReadCapsuleTokensSaved} tokens; budget 7000)`,
    `  SSSS daily/discussion items triaged: ${dossier.ssssDaily.recentCount} (${dossier.ssssDaily.schemaIssueCount} schema warnings)`,
  ]);
}

async function cmdGrade(args, startedAtMs) {
  const { values } = parseArgs({
    args,
    options: {
      dossier: { type: 'string' },
      'dry-run': { type: 'boolean' },
      apply: { type: 'boolean' },
      deterministic: { type: 'boolean' },
      json: { type: 'boolean' },
    },
    strict: false,
  });

  const storeDir = curatorStoreDir();
  const ledger = readLedgerState(storeDir);
  const dossierId = !values.dossier || values.dossier === 'latest' ? ledger.latestDossierId : values.dossier;
  if (!dossierId) {
    throw new Error('No dossier found. Run "present system-curator scan --global" first.');
  }
  const dossierPath = path.join(storeDir, `${dossierId}.json`);
  if (!fs.existsSync(dossierPath)) {
    throw new Error(`Dossier "${dossierId}" does not exist in ${storeDir}`);
  }

  const dossier = JSON.parse(fs.readFileSync(dossierPath, 'utf8'));
  let teacherResult = {
    ok: true,
    model: 'deterministic-invariant-verifier',
    provider: 'local',
    judgments: [],
  };

  if (!values.deterministic && Array.isArray(dossier.proposals) && dossier.proposals.length > 0) {
    teacherResult = invokeTeacherModel(dossier.proposals);
  }

  const graded = gradeCuratorDossier(dossier, { teacherJudgments: teacherResult.judgments });
  const gradeId = `grade-${dossier.scope || 'global'}-${Date.now()}`;
  const gradePath = path.join(storeDir, `${gradeId}.json`);
  const sortPlanPath = path.join(storeDir, `${gradeId}-sort.tsv`);
  const wordingPath = path.join(storeDir, `${gradeId}-wording.json`);

  const wordingMap = {};
  for (const item of graded.gradedProposals) {
    if (item.approved && !item.destination.startsWith('merge:')) {
      wordingMap[item.slug] = item.finalConcise;
    }
  }

  fs.writeFileSync(sortPlanPath, `${graded.sortPlanTsv}\n`);
  fs.writeFileSync(wordingPath, JSON.stringify(wordingMap, null, 2));

  let applied = false;
  let transactionId = null;
  let updatedFilesCount = 0;

  if (values.apply && !values['dry-run']) {
    const targetBrain = dossier.scope === 'global'
      ? globalBrainDir()
      : resolveTargetBrain({ repo: dossier.scope }).brainDir;
    const vault = loadVaultDocuments(targetBrain, dossier.scope);
    const ruleBySlug = new Map(vault.rules.map((r) => [r.slug, r]));

    transactionId = `tx-${Date.now()}`;
    const snapshotDir = path.join(storeDir, 'snapshots', transactionId);
    fs.mkdirSync(snapshotDir, { recursive: true });
    const snapshotRecords = [];

    for (const item of graded.gradedProposals) {
      if (!item.approved || item.destination.startsWith('merge:')) continue;
      if (item.finalTokens >= item.originalTokens) continue;
      const ruleDoc = ruleBySlug.get(item.slug);
      if (!ruleDoc || ruleDoc.immutable) continue;

      const originalRaw = fs.readFileSync(ruleDoc.filePath, 'utf8');
      const bodyHash = computeConciseSourceHash(ruleDoc);
      const updatedRaw = upsertConciseReviewBlock(originalRaw, bodyHash, item.finalConcise);
      if (!updatedRaw || updatedRaw === originalRaw) continue;

      const backupFile = path.join(snapshotDir, `${ruleDoc.slug}.md`);
      fs.writeFileSync(backupFile, originalRaw);
      fs.writeFileSync(ruleDoc.filePath, updatedRaw);
      snapshotRecords.push({ slug: ruleDoc.slug, targetPath: ruleDoc.filePath, backupFile });
      updatedFilesCount++;
    }

    ledger.transactions = Array.isArray(ledger.transactions) ? ledger.transactions : [];
    ledger.transactions.push({
      transactionId,
      gradeId,
      dossierId,
      at: new Date().toISOString(),
      updatedFilesCount,
      records: snapshotRecords,
    });
    applied = true;
  }

  fs.writeFileSync(
    gradePath,
    JSON.stringify(
      {
        gradeId,
        dossierId,
        applied,
        transactionId,
        teacherModelUsed: `${teacherResult.provider}:${teacherResult.model}`,
        sortPlanPath,
        wordingPath,
        ...graded,
      },
      null,
      2,
    ),
  );

  ledger.latestGradeId = gradeId;
  writeLedgerState(storeDir, ledger);

  const warnings = [];
  if (!teacherResult.ok && teacherResult.error) {
    warnings.push(`Frontier Teacher model fell back to deterministic invariant verifier: ${teacherResult.error}`);
  }

  const sampleComparisons = graded.gradedProposals
    .filter((p) => p.approved)
    .slice(0, 10)
    .map((p) => ({
      slug: p.slug,
      destination: p.destination,
      originalTokens: p.originalTokens,
      finalTokens: p.finalTokens,
      teacherReviewed: p.teacherReviewed,
      finalConcise: p.finalConcise,
    }));

  const envelope = wrapCliReturnEnvelope(
    {
      gradeId,
      dossierId,
      applied,
      dryRun: !applied,
      transactionId,
      updatedFilesCount,
      teacherModelUsed: `${teacherResult.provider}:${teacherResult.model}`,
      summary: graded.summary,
      sortPlanPath,
      wordingPath,
      sampleComparisons,
    },
    {
      command: 'grade',
      effect: 'write',
      startedAtMs,
      receiptSha256: sha256(graded.sortPlanTsv),
      warnings,
      returnsContract: { gradeId: 'string', summary: 'object', sortPlanPath: 'string', sampleComparisons: 'object[]' },
      nextCommands: applied
        ? ['present compile', `present system-curator undo --tx ${transactionId} --json`]
        : [`present rules sort "${sortPlanPath}" --wording "${wordingPath}" --global`],
    },
  );

  return emitOutput(envelope, Boolean(values.json), [
    `Frontier Teacher grade ${gradeId} (${applied ? `APPLIED ${updatedFilesCount} rule concise reviews` : 'DRY-RUN'})`,
    `  Grader used:       ${envelope.teacherModelUsed}`,
    `  Proposals graded:  ${graded.summary.totalReviewed} (${graded.summary.approvedCount} approved, ${graded.summary.rewrittenByTeacherCount} rewritten by Teacher, ${graded.summary.rejectedCount} rejected by invariant gate)`,
    `  Verified savings:  ~${graded.summary.verifiedReadCapsuleTokensSaved} read-capsule tokens`,
    `  Staged sort plan:  ${sortPlanPath}`,
    `  Staged wordings:   ${wordingPath}`,
  ]);
}

async function cmdCliAudit(args, startedAtMs) {
  const { values } = parseArgs({
    args,
    options: { plugin: { type: 'string' }, all: { type: 'boolean' }, json: { type: 'boolean' } },
    strict: false,
  });

  const targetId = values.all ? null : (values.plugin || PLUGIN_ID);
  const manifests = targetId === PLUGIN_ID && !values.all
    ? [JSON.parse(fs.readFileSync(new URL('./plugin.json', import.meta.url), 'utf8'))]
    : loadInstalledPluginManifests(targetId);

  const reports = manifests.map((m) => auditCliManifestMetadata(m));
  const fullyEnrichedPlugins = reports.filter((r) => r.findings.length === 0).length;

  const envelope = wrapCliReturnEnvelope(
    {
      pluginsAudited: reports.length,
      fullyEnrichedPlugins,
      reports,
    },
    {
      command: 'cli-audit',
      effect: 'read',
      startedAtMs,
      returnsContract: { pluginsAudited: 'number', fullyEnrichedPlugins: 'number', reports: 'object[]' },
      nextCommands: ['present plugin-manager refresh'],
    },
  );

  return emitOutput(envelope, Boolean(values.json), [
    `CLI Metadata Audit: ${fullyEnrichedPlugins}/${reports.length} plugin(s) declare full return & next-command metadata`,
    ...reports.slice(0, 12).map((r) => `  - ${r.pluginId}: ${r.fullyEnriched}/${r.totalSubcommands} subcommands enriched (${Math.round(r.coverageRatio * 100)}%)`),
  ]);
}

async function cmdDaily(args, startedAtMs) {
  const json = args.includes('--json');
  const force = args.includes('--force');
  const scanRes = await cmdScan(
    ['--global', ...(force ? ['--force'] : []), '--json'],
    startedAtMs,
  );
  const scanData = scanRes?.data ?? scanRes;
  if (scanData.shortCircuited && !force) {
    return scanRes;
  }
  return cmdGrade(
    ['--dossier', scanData.dossierId, '--dry-run', ...(json ? ['--json'] : [])],
    startedAtMs,
  );
}

async function cmdUndo(args, startedAtMs) {
  const { values } = parseArgs({
    args,
    options: { tx: { type: 'string' }, latest: { type: 'boolean' }, json: { type: 'boolean' } },
    strict: false,
  });

  const storeDir = curatorStoreDir();
  const ledger = readLedgerState(storeDir);
  const txs = Array.isArray(ledger.transactions) ? ledger.transactions : [];
  if (!txs.length) {
    const emptyEnv = wrapCliReturnEnvelope(
      { restored: false, transactionId: null, restoredFilesCount: 0, message: 'No applied transactions in ledger' },
      { command: 'undo', effect: 'write', startedAtMs, nextCommands: ['present system-curator status --json'] },
    );
    return emitOutput(emptyEnv, Boolean(values.json), ['System Curator undo: no applied transactions recorded.']);
  }

  const txRecord = values.tx
    ? txs.find((t) => t.transactionId === values.tx)
    : txs[txs.length - 1];

  if (!txRecord) {
    throw new Error(`Transaction "${values.tx}" not found in System Curator ledger`);
  }

  let restoredFilesCount = 0;
  for (const rec of Array.isArray(txRecord.records) ? txRecord.records : []) {
    if (fs.existsSync(rec.backupFile)) {
      fs.copyFileSync(rec.backupFile, rec.targetPath);
      restoredFilesCount++;
    }
  }

  txRecord.rolledBackAt = new Date().toISOString();
  writeLedgerState(storeDir, ledger);

  const envelope = wrapCliReturnEnvelope(
    {
      restored: true,
      transactionId: txRecord.transactionId,
      restoredFilesCount,
    },
    {
      command: 'undo',
      effect: 'write',
      startedAtMs,
      returnsContract: { restored: 'boolean', transactionId: 'string', restoredFilesCount: 'number' },
      nextCommands: ['present compile'],
    },
  );

  return emitOutput(envelope, Boolean(values.json), [
    `Rolled back transaction ${txRecord.transactionId} (${restoredFilesCount} SSSS rule file(s) restored).`,
  ]);
}

const IMPLEMENTED = {
  status: cmdStatus,
  receipts: cmdReceipts,
  scan: cmdScan,
  grade: cmdGrade,
  'cli-audit': cmdCliAudit,
  daily: cmdDaily,
  undo: cmdUndo,
};

export async function run(argv = []) {
  const startedAtMs = Date.now();
  const args = Array.isArray(argv) ? argv.slice(3) : [];
  const sub = args[0] || 'status';
  const wantsHelp = args.includes('--help') || args.includes('-h');

  if (wantsHelp || sub === 'help') {
    console.log(`System Curator v${VERSION}

Usage: present system-curator <subcommand> [options]

Subcommands:
  status      Report readiness, AI Models assistant/teacher profiles, and curation ledger
  receipts    Inspect post-preflight receipts for over-budget capsules and dirty brains
  scan        Run Assistant pre-curation pass (--global or --repo <name|path>)
  grade       Run Frontier Teacher grader & invariant verifier (--dry-run default, --apply snapshots)
  cli-audit   Audit plugin manifests for rich CLI return contracts and next-command metadata
  daily       Execute diff-gated post-preflight + SSSS daily discussion sweep
  undo        Transactionally roll back an applied curation transaction (--latest or --tx <id>)

Options:
  --json      Emit self-describing JSON with _meta return contract
  --help, -h  Show this help`);
    return;
  }

  if (IMPLEMENTED[sub]) {
    try {
      return await IMPLEMENTED[sub](args.slice(1), startedAtMs);
    } catch (error) {
      if (process.env.TR_PLUGIN_COMMAND_MODE === 'composable') throw error;
      process.exitCode = 1;
      if (args.includes('--json')) {
        console.log(JSON.stringify({ ok: false, plugin: PLUGIN_ID, command: sub, error: error.message }));
      } else {
        console.error(`System Curator (${sub}): ${error.message}`);
      }
      return;
    }
  }

  console.error(`System Curator: "${sub}" is not implemented. Run 'present system-curator --help' for available subcommands.`);
  process.exitCode = 2;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run(['node', 'present', 'system-curator', ...process.argv.slice(2)]);
}

export default run;
