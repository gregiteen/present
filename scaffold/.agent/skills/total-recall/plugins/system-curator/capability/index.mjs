/**
 * Standalone capability brick for system-curator.
 * Pure domain logic: Assistant pre-curation dossiers, Frontier Teacher invariant grading,
 * ASD-STE100 single-sentence rule compression, cross-rule duplicate clustering,
 * SSSS daily discussion triage, CLI manifest metadata auditing, and rich _meta return envelopes.
 * Zero host runtime imports and zero ambient process.env reads.
 */

import crypto from 'node:crypto';
import { PRESENT_CMD_RE, normalizeCommandId, normalizeLegacyNaming } from './command-names.mjs';

export const RULE_CATEGORIES = Object.freeze([
  'invariants',
  'preferences',
  'anti-patterns',
]);

export const FINGERPRINT_FIELDS = Object.freeze([
  'body',
  'category',
  'content',
  'expires_at',
  'priority',
  'project',
  'slug',
  'status',
  'superseded_by',
  'tags',
  'title',
]);

export function computeConciseSourceHash(node = {}) {
  const sha = (val) => crypto.createHash('sha256').update(JSON.stringify(val)).digest('hex');
  const fpObj = Object.fromEntries(
    FINGERPRINT_FIELDS
      .filter((key) => node[key] !== undefined && node[key] !== null)
      .map((key) => [key, node[key]]),
  );
  return sha([sha(fpObj), node.modality || 'descriptive', node.immutable === true]);
}

export const CONTEXT_ACTIONS = Object.freeze([
  'read',
  'edit',
  'test',
  'build',
  'publish',
  'deploy',
  'secrets',
  'network',
  'memory',
  'skills',
  'project',
]);

export const ENRICHED_CLI_METADATA_FIELDS = Object.freeze([
  'when_to_use',
  'returns',
  'mutates_ssss',
  'examples',
  'next_commands',
]);

const NEGATION_RE = /\b(?:never|do\s+not|don't|must\s+not|cannot|can't|forbid(?:den)?|prohibit(?:ed)?|refuse|without|zero|no\s+[a-z0-9_-]+|not\s+[a-z0-9_-]+)\b/gi;
const BACKTICK_RE = /`([^`\n]{2,80})`/g;
const CLI_FLAG_RE = /(?:^|[\s`('"[=])(--[a-z][a-z0-9-]{1,48})(?=$|[\s`.,;:)'"=\]])/g;
const NON_CLI_PROSE_FOLLOWERS = new Set([
  'as', 'is', 'are', 'was', 'were', 'be', 'has', 'have', 'had', 'must', 'should', 'can', 'may', 'will',
  'for', 'and', 'or', 'in', 'on', 'at', 'to', 'from', 'with', 'without', 'by', 'of', 'into', 'across',
  'owns', 'owned', 'user', 'users', 'memory', 'core', 'home', 'plugin', 'plugins', 'cli', 'clis',
  'store', 'stores', 'rule', 'rules', 'brain', 'brains', 'vault', 'vaults', 'event', 'events',
  'document', 'documents', 'canonical', 'native', 'state', 'app', 'apps', 'server', 'daemon',
]);
const ATTRIBUTION_TAIL_RE = /\s*\([A-Z][a-z]+,\s*20\d{2}-\d{2}-\d{2}\.?\)\s*$/g;
const INCIDENT_MARKER_RE = /\b(?:202[4-9]-\d{2}-\d{2}|postmortem|incident|fossil|yesterday|earlier\s+session|after\s+\d+\s+retries)\b/i;

const STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'from', 'this', 'into', 'when', 'where',
  'while', 'must', 'always', 'every', 'across', 'through', 'using', 'before',
  'after', 'than', 'rather', 'only', 'also', 'their', 'these', 'those', 'have',
  'has', 'been', 'were', 'are', 'is', 'be', 'to', 'of', 'in', 'on', 'at', 'by',
  'or', 'an', 'a', 'as', 'it', 'its', 'any', 'all', 'each',
]);

const SKILL_KEYWORDS = Object.freeze([
  { skill: 'domains', patterns: [/\bsmtp2go\b/i, /\bmailcow\b/i, /\bdkim\b/i, /\bdmarc\b/i, /\bmx\b/i, /\bregistrar\b/i, /\bwhois\b/i, /\bcatch-?all\b/i] },
  { skill: 'plugin', patterns: [/\bplugin-manager\b/i, /\bplugin\.json\b/i, /\bplugin-releases\b/i, /\bplugin\s+replacements\b/i, /\bplugin\s+copies\b/i] },
  { skill: 'ssss', patterns: [/\b@gregiteen\/ssss-cli\b/i, /\bssss\s+new\b/i, /\bx_portability\b/i, /\btenant_private\b/i, /\bpatch\s+kernel\b/i, /\bssss\s+export\b/i] },
  { skill: 'skill-manager', patterns: [/\bskill-manager\b/i, /\bskills\.sh\b/i, /\brepo-expert\b/i, /\bskill\s+roots?\b/i] },
  { skill: 'code-quality', patterns: [/\bcode-quality\b/i, /\bvitest\b/i, /\bquality\s+gates?\b/i] },
  { skill: 'git', patterns: [/\.git\b/i, /\bworktrees?\b/i, /\bgit\s+push\b/i, /\bgit\s+commit\b/i] },
  { skill: 'mesh', patterns: [/\bheadscale\b/i, /\bmesh\s+nodes?\b/i, /\bmesh\s+exec\b/i] },
  { skill: 'automations', patterns: [/\bautomations\s+plugin\b/i, /\bcron\b/i, /\blaunchd\b/i, /\bcalendar\s+occurrence\b/i] },
  { skill: 'design', patterns: [/\bdesign\.md\b/i, /\bcyberpunk\b/i, /\bbrain-shaped\b/i, /\banalyze\s+and\s+improve\b/i] },
  { skill: 'operator-alerts', patterns: [/\boperator-alerts\b/i, /\balert\s+responder\b/i] },
  { skill: 'meta-harness', patterns: [/\bmetaharness\b/i, /\bmeta-harness\b/i, /\bcli-agents\b/i] },
]);

const ACTION_KEYWORDS = Object.freeze([
  { action: 'secrets', patterns: [/\bsecrets\.enc\b/i, /\bnpm_token\b/i, /\bapi\s+key\b/i, /\bcredential/i, /\boauth\b/i, /\bpassword/i] },
  { action: 'publish', patterns: [/\bpublish/i, /\bnpm\b/i, /\bvisibility\b/i, /\bopen\s+source\b/i, /\blicense\b/i] },
  { action: 'deploy', patterns: [/\bdeploy/i, /\bdroplet\b/i, /\bpm2\b/i, /\brollout\b/i, /\bzero\s+downtime\b/i, /\bsystemd\b/i] },
  { action: 'test', patterns: [/\bvitest\b/i, /\btest\s+suites?\b/i, /\bquality\s+gates?\b/i, /\brendered\s+screenshots\b/i] },
  { action: 'skills', patterns: [/\bskill\.md\b/i, /\bskill-review\b/i, /\bskill-manager\b/i] },
  { action: 'memory', patterns: [/\bvault\b/i, /\bremember\b/i, /\brecall\b/i, /\brule-review\b/i, /\bconcise\b/i] },
  { action: 'project', patterns: [/\bproject-manager\b/i, /\btracker\b/i, /\b5-doc/i, /\baction\s+log\b/i] },
  { action: 'network', patterns: [/\bheadscale\b/i, /\bssh\b/i, /\bdns\b/i, /\bhttp\b/i, /\bsmtp/i] },
  { action: 'edit', patterns: [/\bcommit\b/i, /\bcheckout\b/i, /\bwrite_to_file\b/i, /\brefactor/i, /\bcode\s+edits?\b/i] },
]);

export function describeCapability() {
  return {
    id: 'system-curator',
    name: 'System Curator',
    version: '0.1.0',
    description: 'Assistant-Teacher SSSS, Rules, and CLI metadata curator across Present brains and post-preflight receipts.',
    stages: ['receipts', 'assistant-scan', 'teacher-grade', 'cli-metadata-audit', 'transactional-apply-or-undo'],
  };
}

export function createClient({ fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('fetchImpl must be a function');
  }
  return {
    describe: describeCapability,
    fetchImpl,
    estimateRuleTokens,
    extractProtectedSpans,
    verifyRuleRewrite,
    compressRuleDeterministic,
    clusterNearDuplicateRules,
    inferRulePlacement,
    triageSsssDailyNodes,
    auditCliManifestMetadata,
    enrichCliManifestMetadata,
    wrapCliReturnEnvelope,
    buildCuratorDossier,
    gradeCuratorDossier,
  };
}

export function estimateRuleTokens(text = '') {
  const clean = String(text || '').trim();
  if (!clean) return 0;
  const words = clean.split(/\s+/).filter(Boolean).length;
  const byChars = Math.ceil(clean.length / 4);
  const byWords = Math.ceil(words * 1.35);
  return Math.max(1, Math.round((byChars + byWords) / 2));
}

function stripRuleMarkdownHeader(raw = '') {
  return String(raw || '')
    .replace(/^---[\s\S]*?---\s*/m, '')
    .replace(/^#+\s+.*$/gm, ' ')
    .replace(ATTRIBUTION_TAIL_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractProtectedSpans(text = '') {
  const source = String(text || '');
  const negations = new Set();
  const identifiers = new Set();

  for (const match of source.matchAll(NEGATION_RE)) {
    negations.add(match[0].toLowerCase().replace(/\s+/g, ' ').trim());
  }
  for (const match of source.matchAll(BACKTICK_RE)) {
    const token = match[1].trim();
    if (token && !token.includes('\n')) identifiers.add(token);
  }
  for (const match of source.matchAll(CLI_FLAG_RE)) {
    identifiers.add(match[1].trim());
  }
  for (const match of source.matchAll(PRESENT_CMD_RE)) {
    const verb = match[1].trim().toLowerCase();
    if (verb && !NON_CLI_PROSE_FOLLOWERS.has(verb)) identifiers.add(verb);
  }

  return {
    hasNegation: negations.size > 0,
    negations: [...negations],
    identifiers: [...identifiers].slice(0, 16),
    hasIncidentNarrative: INCIDENT_MARKER_RE.test(source),
  };
}

export function compressRuleDeterministic(rule = {}) {
  const body = stripRuleMarkdownHeader(rule.body ?? rule.text ?? '');
  if (!body) return { concise: '', extractedFact: null };

  const spans = extractProtectedSpans(body);
  let extractedFact = null;

  const sentences = body
    .split(/(?<=[.!?])\s+(?=[A-Z`\[(])/)
    .map((s) => s.trim())
    .filter(Boolean);

  const imperativeSentences = [];
  const narrativeSentences = [];

  for (const sentence of sentences) {
    const isPureHistory =
      /\b(?:202[4-9]-\d{2}-\d{2}|previously|historically|was\s+caused\s+by|because\s+pm2|for\s+example\b)/i.test(sentence) &&
      !/\b(?:never|must|always|use|run|keep|verify|fix|treat|prefer|route|place|stop)\b/i.test(sentence);
    if (isPureHistory && sentences.length > 1) {
      narrativeSentences.push(sentence);
    } else {
      imperativeSentences.push(sentence);
    }
  }

  if (narrativeSentences.length > 0) {
    extractedFact = narrativeSentences.join(' ');
  }

  let working = normalizeLegacyNaming((imperativeSentences.length ? imperativeSentences : sentences).join(' '))
    .replace(/\bEvery\s+agent\s+across\s+every\s+harness\s+and\s+session\s+must\s+/gi, '')
    .replace(/\bOn\s+every\s+approved\s+execution\s+turn,\s+every\s+agent\s+must\s+/gi, 'On approved execution turns, ')
    .replace(/\bFor\s+every\s+task\s+in\s+every\s+harness,\s+/gi, '')
    .replace(/\bUse\s+the\s+main\s+Total\s+Recall\s+skill\s+for\s+every\s+task\s+in\s+every\s+session;\s*/gi, '')
    .replace(/\s*\(e\.g\.,[^)]{1,90}\)/g, '')
    .replace(/\s*\(for\s+example,[^)]{1,90}\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Re-attach any protected backtick or flag identifier that was inside an example parenthetical
  const afterSpans = extractProtectedSpans(working);
  const missingIds = spans.identifiers.filter(
    (id) => !working.toLowerCase().includes(id.toLowerCase()) && !afterSpans.identifiers.includes(id),
  );
  if (missingIds.length > 0 && missingIds.length <= 4) {
    working = `${working.replace(/[.]+$/, '')} (${missingIds.join(', ')}).`;
  }

  return {
    concise: working,
    extractedFact,
  };
}

export function verifyRuleRewrite(originalText = '', candidateText = '') {
  const cleanOriginal = stripRuleMarkdownHeader(originalText);
  const cleanCandidate = String(candidateText || '').replace(/\s+/g, ' ').trim();
  const issues = [];

  if (!cleanCandidate) {
    return {
      approved: false,
      grade: 'reject',
      originalTokens: estimateRuleTokens(cleanOriginal),
      candidateTokens: 0,
      savedTokens: 0,
      issues: ['candidate rewrite is empty'],
      missingIdentifiers: [],
    };
  }

  const origSpans = extractProtectedSpans(cleanOriginal);
  const candSpans = extractProtectedSpans(cleanCandidate);

  if (origSpans.hasNegation && !candSpans.hasNegation) {
    issues.push('lost explicit negation/prohibition polarity from source rule');
  }

  const lowerCandidate = cleanCandidate.toLowerCase();
  const criticalIdentifiers = origSpans.identifiers.filter((id) => {
    if (id.startsWith('--')) return true;
    if (id.includes('/') || id.includes('.')) return true;
    return /^[a-z0-9_-]{3,40}$/i.test(id);
  });

  const missingIdentifiers = criticalIdentifiers.filter((id) => {
    const normalized = normalizeCommandId(id);
    const bare = normalized.replace(/^present\s+/, '');
    return (
      !lowerCandidate.includes(id.toLowerCase()) &&
      !lowerCandidate.includes(normalized) &&
      !(id.includes(' ') && lowerCandidate.includes(bare))
    );
  });

  if (missingIdentifiers.length > 0) {
    issues.push(`dropped critical identifiers: ${missingIdentifiers.slice(0, 5).join(', ')}`);
  }

  const originalTokens = estimateRuleTokens(cleanOriginal);
  const candidateTokens = estimateRuleTokens(cleanCandidate);
  if (originalTokens > 45 && candidateTokens > originalTokens) {
    issues.push(`candidate (${candidateTokens} tok) exceeds source (${originalTokens} tok)`);
  }

  const approved = issues.length === 0;
  return {
    approved,
    grade: approved ? (candidateTokens < originalTokens ? 'approve' : 'keep-original') : 'reject',
    originalTokens,
    candidateTokens,
    savedTokens: Math.max(0, originalTokens - candidateTokens),
    issues,
    missingIdentifiers,
  };
}

function tokenizeForSimilarity(text = '') {
  return new Set(
    stripRuleMarkdownHeader(text)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOPWORDS.has(w)),
  );
}

export function clusterNearDuplicateRules(rules = [], { threshold = 0.36 } = {}) {
  const prepared = rules.map((r) => ({
    slug: r.slug,
    layer: r.layer || 'global',
    category: r.category || 'invariants',
    immutable: Boolean(r.immutable),
    tokens: estimateRuleTokens(r.body || r.text || ''),
    words: tokenizeForSimilarity(`${r.title || ''} ${r.body || r.text || ''}`),
    body: stripRuleMarkdownHeader(r.body || r.text || ''),
  }));

  const clusters = [];
  const assigned = new Set();

  for (let i = 0; i < prepared.length; i++) {
    const a = prepared[i];
    if (!a.slug || assigned.has(a.slug) || a.words.size < 4) continue;
    const members = [a];

    for (let j = i + 1; j < prepared.length; j++) {
      const b = prepared[j];
      if (!b.slug || assigned.has(b.slug) || b.words.size < 4) continue;
      let overlap = 0;
      for (const w of a.words) {
        if (b.words.has(w)) overlap++;
      }
      const dice = (a.words.size + b.words.size) > 0
        ? (2 * overlap) / (a.words.size + b.words.size)
        : 0;
      if (dice >= threshold) {
        members.push({ ...b, similarity: Number(dice.toFixed(3)) });
      }
    }

    if (members.length > 1) {
      members.sort((x, y) => (Number(y.immutable) - Number(x.immutable)) || (y.tokens - x.tokens));
      const keeper = members[0];
      for (const m of members) assigned.add(m.slug);
      const mergedTokensSaved = members.slice(1).reduce((sum, m) => sum + m.tokens, 0);
      clusters.push({
        keeperSlug: keeper.slug,
        memberSlugs: members.map((m) => m.slug),
        similarityMax: Math.max(...members.slice(1).map((m) => m.similarity || threshold)),
        estimatedTokensSaved: mergedTokensSaved,
        sortDirectives: members.slice(1).map((m) => `${m.slug}\tmerge:${keeper.layer}:${keeper.slug}`),
      });
    }
  }

  return clusters.sort((a, b) => b.estimatedTokensSaved - a.estimatedTokensSaved);
}

export function inferRulePlacement(rule = {}) {
  const text = `${rule.slug || ''} ${rule.title || ''} ${rule.body || rule.text || ''}`;
  const tags = Array.isArray(rule.tags) ? rule.tags : [];
  const existingSkills = Array.isArray(rule.routes_to_skills) ? rule.routes_to_skills.filter(Boolean) : [];

  if (existingSkills.length > 0) {
    return {
      destination: `skill:${existingSkills.join(',')}`,
      reason: 'already routed via routes_to_skills',
      alreadyScoped: true,
    };
  }

  const existingActions = tags
    .filter((t) => typeof t === 'string' && t.startsWith('context:action:'))
    .map((t) => t.slice('context:action:'.length))
    .filter((a) => CONTEXT_ACTIONS.includes(a));

  if (existingActions.length > 0) {
    return {
      destination: `act:${existingActions.join(',')}`,
      reason: 'already carries explicit context:action tags',
      alreadyScoped: true,
    };
  }

  const matchedSkills = SKILL_KEYWORDS.filter((entry) => entry.patterns.some((re) => re.test(text)));
  if (matchedSkills.length === 1 && !(rule.immutable && tags.includes('context:universal'))) {
    return {
      destination: `skill:${matchedSkills[0].skill}`,
      reason: `single-domain rule matched ${matchedSkills[0].skill} skill vocabulary`,
      alreadyScoped: false,
    };
  }
  if (matchedSkills.length === 2 && !tags.includes('context:universal')) {
    return {
      destination: `skill:${matchedSkills.map((m) => m.skill).join(',')}`,
      reason: `domain rule matched [${matchedSkills.map((m) => m.skill).join(', ')}] skills`,
      alreadyScoped: false,
    };
  }

  const matchedActions = [];
  for (const entry of ACTION_KEYWORDS) {
    if (entry.patterns.some((re) => re.test(text))) {
      matchedActions.push(entry.action);
    }
  }

  if (matchedActions.length > 0 && matchedActions.length <= 3 && !rule.immutable) {
    const unique = [...new Set(matchedActions)];
    return {
      destination: `act:${unique.join(',')}`,
      reason: `action-specific vocabulary matched [${unique.join(', ')}]`,
      alreadyScoped: false,
    };
  }

  if (
    extractProtectedSpans(text).hasIncidentNarrative &&
    !/\b(?:never|must|always|use|run)\b/i.test(text)
  ) {
    return {
      destination: 'fact',
      reason: 'historical observation without an active imperative',
      alreadyScoped: false,
    };
  }

  return {
    destination: 'core',
    reason: 'universal session-wide operating invariant',
    alreadyScoped: true,
  };
}

export function triageSsssDailyNodes(nodes = [], { nowMs = Date.now(), windowHours = 48 } = {}) {
  const cutoff = nowMs - windowHours * 3600_000;
  const recent = [];
  const schemaIssues = [];
  const classifications = {
    promote_to_rule: [],
    route_to_skill: [],
    pm_tracker_followup: [],
    clean_fact: [],
  };

  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const slug = node.slug || '(missing-slug)';
    if (!node.category || !node.status) {
      schemaIssues.push({ slug, missing: [!node.category && 'category', !node.status && 'status'].filter(Boolean) });
    }
    const ts = node.updated_at ? Date.parse(node.updated_at) : (node.timestamp ? Date.parse(node.timestamp) : NaN);
    const isRecent = Number.isFinite(ts) && ts >= cutoff;
    if (!isRecent && node.category !== 'discussions') continue;

    recent.push(slug);
    const body = String(node.body || '');
    if (RULE_CATEGORIES.includes(node.category)) continue;

    if (/\b(?:TODO|FIXME|blocker|next\s+step|pending\s+verification)\b/i.test(body)) {
      classifications.pm_tracker_followup.push({ slug, category: node.category });
    } else if (/\b(?:SKILL\.md|skill-manager|workflow)\b/i.test(body)) {
      classifications.route_to_skill.push({ slug, category: node.category });
    } else if (/\b(?:must\s+always|never\s+allow|standing\s+rule|invariant)\b/i.test(body)) {
      classifications.promote_to_rule.push({ slug, category: node.category });
    } else {
      classifications.clean_fact.push({ slug, category: node.category });
    }
  }

  return {
    windowHours,
    recentCount: recent.length,
    schemaIssueCount: schemaIssues.length,
    schemaIssues: schemaIssues.slice(0, 25),
    classifications,
  };
}

const SAFE_RETURN_KEY_RE = /^[a-z][a-z0-9_-]{0,63}$/;

function sanitizeReturnsObject(rawReturns, cliCmd, sub) {
  if (rawReturns && typeof rawReturns === 'object' && !Array.isArray(rawReturns)) {
    const entries = [];
    for (const [rawKey, val] of Object.entries(rawReturns)) {
      const cleanKey = String(rawKey)
        .replace(/^_+/, '')
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .toLowerCase();
      if (SAFE_RETURN_KEY_RE.test(cleanKey)) {
        entries.push([cleanKey, typeof val === 'string' && val.trim() ? val.trim() : String(val)]);
      }
    }
    if (entries.length > 0) return Object.fromEntries(entries);
  }
  if (sub?.output === 'text') {
    return { output: `text output for ${cliCmd} ${sub?.name || 'command'}` };
  }
  return {
    ok: 'boolean',
    ...(sub?.name === 'status'
      ? { status: `${cliCmd} readiness and capability state` }
      : { result: `${sub?.output || 'json'} payload for ${cliCmd} ${sub?.name || 'command'}` }),
    meta: 'owner, effect, duration_ms, warnings, and next_commands',
  };
}

function buildSubcommandExample(cliCmd, sub) {
  const reqArgs = (Array.isArray(sub?.args) ? sub.args : [])
    .filter((a) => a && a.required === true && !a.secret)
    .map((a) => {
      const placeholder = `<${String(a.name || 'value').replace(/[^a-zA-Z0-9_-]/g, '') || 'value'}>`;
      if (typeof a.flag === 'string' && a.flag.trim()) {
        return a.type === 'boolean' ? a.flag.trim() : `${a.flag.trim()} ${placeholder}`;
      }
      return placeholder;
    });
  const suffix = sub?.output === 'text' ? '' : ' --json';
  const argPart = reqArgs.length ? ` ${reqArgs.join(' ')}` : '';
  return `present ${cliCmd} ${sub.name}${argPart}${suffix}`;
}

function buildNextCommands(cliCmd, sub, allSubcommands = []) {
  const siblings = allSubcommands.filter(
    (s) => s && typeof s.name === 'string' && s.name !== sub.name && !['on', 'off'].includes(s.name) && !s.hidden,
  );
  const fmt = (target) => `present ${cliCmd} ${target.name}${target.output === 'text' ? '' : ' --json'}`;

  if (sub.name === 'status') {
    const readPeers = siblings.filter((s) => (s.effect || 'read') === 'read').slice(0, 2);
    if (readPeers.length > 0) return readPeers.map(fmt);
    if (siblings.length > 0) return [fmt(siblings[0])];
    return [`present ${cliCmd} --help`];
  }

  const verifyPeer = siblings.find((s) =>
    ['status', 'verify', 'report', 'list', 'show', 'check'].includes(s.name) && (s.effect || 'read') === 'read',
  );
  if (verifyPeer) return [fmt(verifyPeer)];
  return [`present ${cliCmd} --help`];
}

function proposeSubcommandMetadata(manifest, sub, allSubcommands) {
  const pluginId = manifest?.id || 'unknown';
  const cliCmd = manifest?.cli?.command || pluginId;
  const effect = sub?.effect || 'read';

  const whenToUse =
    typeof sub?.when_to_use === 'string' && sub.when_to_use.trim()
      ? sub.when_to_use.trim()
      : (typeof sub?.description === 'string' && sub.description.trim()
          ? `${sub.description.trim().replace(/[.]+$/, '')}.`
          : `Run ${cliCmd} ${sub?.name || 'command'} when this operation is needed.`);

  const mutatesSsss =
    typeof sub?.mutates_ssss === 'boolean'
      ? sub.mutates_ssss
      : (Array.isArray(sub?.mutates_ssss) ? sub.mutates_ssss.length > 0 : effect !== 'read');

  const returns = sanitizeReturnsObject(sub?.returns, cliCmd, sub);

  const examples =
    Array.isArray(sub?.examples) && sub.examples.length > 0 && sub.examples.every((e) => typeof e === 'string' && e.trim())
      ? sub.examples
      : [buildSubcommandExample(cliCmd, sub)];

  const nextCommands =
    Array.isArray(sub?.next_commands) && sub.next_commands.length > 0 && sub.next_commands.every((e) => typeof e === 'string' && e.trim())
      ? sub.next_commands
      : buildNextCommands(cliCmd, sub, allSubcommands);

  return {
    when_to_use: whenToUse,
    returns,
    mutates_ssss: mutatesSsss,
    examples,
    next_commands: nextCommands,
  };
}

function isFieldValidOnSubcommand(sub, field) {
  const val = sub?.[field];
  if (field === 'mutates_ssss') return typeof val === 'boolean';
  if (field === 'returns') {
    if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
    const keys = Object.keys(val);
    return keys.length > 0 && keys.every((k) => SAFE_RETURN_KEY_RE.test(k));
  }
  if (field === 'examples' || field === 'next_commands') {
    return Array.isArray(val) && val.length > 0 && val.every((x) => typeof x === 'string' && x.trim().length > 0);
  }
  return typeof val === 'string' && val.trim().length > 0;
}

export function auditCliManifestMetadata(manifest = {}) {
  const pluginId = manifest?.id || 'unknown';
  const subcommands = Array.isArray(manifest?.cli?.subcommands) ? manifest.cli.subcommands : [];
  const findings = [];
  let fullyEnriched = 0;

  for (const sub of subcommands) {
    if (!sub || typeof sub.name !== 'string') continue;
    const missing = ENRICHED_CLI_METADATA_FIELDS.filter((field) => !isFieldValidOnSubcommand(sub, field));

    if (missing.length === 0) {
      fullyEnriched++;
      continue;
    }

    findings.push({
      subcommand: sub.name,
      effect: sub.effect || 'read',
      missing,
      proposedPatch: proposeSubcommandMetadata(manifest, sub, subcommands),
    });
  }

  return {
    pluginId,
    totalSubcommands: subcommands.length,
    fullyEnriched,
    coverageRatio: subcommands.length ? Number((fullyEnriched / subcommands.length).toFixed(3)) : 1,
    findings,
  };
}

export function enrichCliManifestMetadata(manifest = {}) {
  const cloned = JSON.parse(JSON.stringify(manifest || {}));
  const subcommands = Array.isArray(cloned?.cli?.subcommands) ? cloned.cli.subcommands : [];
  let enrichedSubcommands = 0;

  for (let i = 0; i < subcommands.length; i++) {
    const sub = subcommands[i];
    if (!sub || typeof sub.name !== 'string') continue;
    const missing = ENRICHED_CLI_METADATA_FIELDS.filter((field) => !isFieldValidOnSubcommand(sub, field));
    if (missing.length === 0) continue;

    const patch = proposeSubcommandMetadata(cloned, sub, subcommands);
    subcommands[i] = {
      ...sub,
      ...patch,
    };
    enrichedSubcommands++;
  }

  return {
    pluginId: cloned?.id || 'unknown',
    changed: enrichedSubcommands > 0,
    enrichedSubcommands,
    totalSubcommands: subcommands.length,
    manifest: cloned,
  };
}

export function wrapCliReturnEnvelope(data = {}, {
  plugin = 'system-curator',
  command = 'status',
  effect = 'read',
  startedAtMs = Date.now(),
  ssssRevision = null,
  receiptSha256 = null,
  warnings = [],
  returnsContract = {},
  nextCommands = [],
} = {}) {
  return {
    ok: data?.ok !== false,
    plugin,
    command,
    ...data,
    _meta: {
      schema_version: 1,
      owner: plugin,
      command: `present ${plugin} ${command}`,
      effect,
      duration_ms: Math.max(0, Date.now() - startedAtMs),
      ssss_revision: ssssRevision,
      receipt_sha256: receiptSha256,
      warnings,
      returns_contract: returnsContract,
      next_commands: nextCommands,
    },
  };
}

export function buildCuratorDossier({
  scope = 'global',
  rules = [],
  nodes = [],
  manifests = [],
  preflightReceipts = [],
  budgetTokens = 7000,
} = {}) {
  const activeRules = rules.filter((r) => !r.status || r.status === 'active');
  const duplicateClusters = clusterNearDuplicateRules(activeRules);
  const mergedAwaySlugs = new Set(duplicateClusters.flatMap((c) => c.memberSlugs.slice(1)));

  const proposals = [];
  let totalOriginalTokens = 0;
  let totalProjectedReadTokens = 0;

  for (const rule of activeRules) {
    const origText = stripRuleMarkdownHeader(rule.body || rule.text || '');
    const origTokens = estimateRuleTokens(origText);
    totalOriginalTokens += origTokens;

    const placement = inferRulePlacement(rule);
    const compressed = compressRuleDeterministic(rule);
    const check = verifyRuleRewrite(origText, compressed.concise);
    const effectiveConciseTokens = check.approved ? check.candidateTokens : origTokens;
    const isMergedDuplicate = mergedAwaySlugs.has(rule.slug);

    const staysInReadCapsule =
      !isMergedDuplicate &&
      (placement.destination === 'core' || placement.destination.includes('read'));

    if (staysInReadCapsule) {
      totalProjectedReadTokens += effectiveConciseTokens;
    }

    if (
      isMergedDuplicate ||
      !placement.alreadyScoped ||
      (check.approved && check.savedTokens >= 8) ||
      compressed.extractedFact
    ) {
      const cluster = duplicateClusters.find((c) => c.memberSlugs.slice(1).includes(rule.slug));
      proposals.push({
        slug: rule.slug,
        layer: rule.layer || scope,
        category: rule.category || 'invariants',
        originalTokens: origTokens,
        candidateTokens: isMergedDuplicate ? 0 : effectiveConciseTokens,
        savedReadCapsuleTokens: staysInReadCapsule
          ? Math.max(0, origTokens - effectiveConciseTokens)
          : origTokens,
        destination: isMergedDuplicate
          ? `merge:${rule.layer || 'global'}:${cluster.keeperSlug}`
          : placement.destination,
        placementReason: isMergedDuplicate
          ? `near-duplicate of ${cluster.keeperSlug}`
          : placement.reason,
        originalText: origText,
        proposedConcise: compressed.concise,
        extractedFact: compressed.extractedFact,
        invariantCheck: check,
      });
    }
  }

  proposals.sort((a, b) => b.savedReadCapsuleTokens - a.savedReadCapsuleTokens);

  const ssssDaily = triageSsssDailyNodes(nodes);
  const cliAudits = manifests.map((m) => auditCliManifestMetadata(m));

  return {
    schemaVersion: 1,
    scope,
    generatedAt: new Date().toISOString(),
    budgetTokens,
    preflightReceiptSummary: {
      count: preflightReceipts.length,
      overBudgetCount: preflightReceipts.filter((r) => Number(r.tokens || 0) > budgetTokens).length,
    },
    metrics: {
      activeRulesCount: activeRules.length,
      duplicateClusterCount: duplicateClusters.length,
      duplicateRulesToMerge: mergedAwaySlugs.size,
      proposalsCount: proposals.length,
      totalActiveRuleTokens: totalOriginalTokens,
      projectedGlobalReadCapsuleTokens: totalProjectedReadTokens,
      estimatedReadCapsuleTokensSaved: Math.max(0, totalOriginalTokens - totalProjectedReadTokens),
      withinReadBudget: totalProjectedReadTokens <= budgetTokens,
    },
    duplicateClusters,
    proposals,
    ssssDaily,
    cliAudits,
  };
}

export function gradeCuratorDossier(dossier = {}, { teacherJudgments = [] } = {}) {
  const overrideMap = new Map(
    (Array.isArray(teacherJudgments) ? teacherJudgments : [])
      .filter((j) => j && typeof j.slug === 'string')
      .map((j) => [j.slug, j]),
  );

  const gradedProposals = [];
  const sortLines = [];
  let approvedCount = 0;
  let rewrittenByTeacherCount = 0;
  let rejectedCount = 0;
  let verifiedTokensSaved = 0;

  for (const item of Array.isArray(dossier.proposals) ? dossier.proposals : []) {
    const teacher = overrideMap.get(item.slug);
    const candidateText =
      teacher && typeof teacher.concise === 'string' && teacher.concise.trim()
        ? teacher.concise.trim()
        : item.proposedConcise;
    const destination =
      teacher && typeof teacher.destination === 'string' && teacher.destination.trim()
        ? teacher.destination.trim()
        : item.destination;

    const invariant = verifyRuleRewrite(item.originalText, candidateText);
    const teacherRejected = teacher?.decision === 'reject';
    const approved = !teacherRejected && (destination.startsWith('merge:') || invariant.approved);

    if (approved) {
      approvedCount++;
      if (teacher?.concise && teacher.concise.trim() !== item.proposedConcise) {
        rewrittenByTeacherCount++;
      }
      const leavesReadCapsule =
        destination.startsWith('merge:') ||
        destination.startsWith('skill:') ||
        (destination.startsWith('act:') && !destination.includes('read')) ||
        destination === 'fact';
      const saved = leavesReadCapsule ? item.originalTokens : invariant.savedTokens;
      verifiedTokensSaved += saved;

      if (destination && destination !== 'core') {
        sortLines.push(`${item.slug}\t${destination}`);
      }
    } else {
      rejectedCount++;
    }

    gradedProposals.push({
      slug: item.slug,
      layer: item.layer,
      approved,
      teacherReviewed: Boolean(teacher),
      teacherNotes: teacher?.reason || null,
      destination,
      originalTokens: item.originalTokens,
      finalTokens: destination.startsWith('merge:')
        ? 0
        : (approved ? invariant.candidateTokens : item.originalTokens),
      finalConcise: approved ? candidateText : item.originalText,
      extractedFact: teacher?.extractedFact ?? item.extractedFact ?? null,
      invariantIssues: invariant.issues,
    });
  }

  return {
    schemaVersion: 1,
    scope: dossier.scope || 'global',
    gradedAt: new Date().toISOString(),
    summary: {
      totalReviewed: gradedProposals.length,
      approvedCount,
      rewrittenByTeacherCount,
      rejectedCount,
      verifiedReadCapsuleTokensSaved: verifiedTokensSaved,
      projectedPostGradeReadTokens: Math.max(
        0,
        Number(dossier?.metrics?.totalActiveRuleTokens || 0) - verifiedTokensSaved,
      ),
    },
    sortPlanTsv: sortLines.join('\n'),
    gradedProposals,
  };
}

export const TEACHER_GRADING_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['judgments'],
  properties: {
    judgments: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['slug', 'decision', 'destination', 'concise', 'reason'],
        properties: {
          slug: { type: 'string' },
          decision: { type: 'string', enum: ['approve', 'rewrite', 'reject'] },
          destination: { type: 'string' },
          concise: { type: 'string' },
          reason: { type: 'string' },
        },
      },
    },
  },
});

export function buildTeacherGradingPrompt(proposals = []) {
  const slice = proposals.slice(0, 18).map((p) => {
    const spans = extractProtectedSpans(p.originalText || '');
    return {
      slug: p.slug,
      originalTokens: p.originalTokens,
      proposedDestination: p.destination,
      mustPreserveNegation: spans.hasNegation,
      requiredIdentifiers: spans.identifiers,
      originalText: p.originalText,
      assistantDraft: p.proposedConcise,
    };
  });

  return [
    {
      role: 'system',
      content:
        'You are the Present Frontier Teacher Rule Grader. Review the Assistant pre-curation proposals. ' +
        'Rewrite verbose rules into ONE crisp ASD-STE100 imperative sentence (20-50 tokens) using active voice and "present" CLI naming, stripping incident history and rationale. ' +
        'HARD INVARIANTS: (1) When mustPreserveNegation is true, keep an explicit negation word ("never", "do not", "no", "without"). ' +
        '(2) Include EVERY string listed in requiredIdentifiers verbatim inside concise (normalizing the former CLI name to "present" is allowed). ' +
        '(3) Confirm or improve destination ("core", "act:<actions>", "skill:<skill-id>", "merge:global:<keeper>", or "fact"). ' +
        'Return strict JSON matching the schema.',
    },
    {
      role: 'user',
      content: JSON.stringify({ proposals: slice }),
    },
  ];
}
