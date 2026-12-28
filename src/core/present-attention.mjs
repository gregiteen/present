/**
 * Read the local VI materialized view and shared verified-fact ledger.
 * Keep private payloads, descriptions, paths and provider-controlled text
 * entirely out of the model's context. Fail-open when external VI is absent.
 */
import { createHash } from 'node:crypto';
import { constants, closeSync, fstatSync, openSync, readSync, lstatSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, join } from 'node:path';

const required = ['mesh','apps','system','projects','alerts','schedule','messages','business','news','bank'];
const channels = {
  mesh: [/\b(mesh|nodes?|vfs)\b/i, ['online','total','configured']],
  apps: [/\b(apps?|applications?|processes)\b/i, ['count']],
  system: [/\b(disk|ram|system health|capacity|memory pressure)\b/i, ['diskFreeBytes','memoryPercent']],
  projects: [/\b(projects?|portfolio|roadmap)\b/i, ['total','ready']],
  alerts: [/\b(alerts?|incidents?)\b/i, ['count']],
  schedule: [/\b(schedule|calendar|meetings?|events?|today)\b/i, ['upcoming','decisions','documents']],
  messages: [/\b(messages?|inbox|unread|emails?)\b/i, ['unread','observed','accounts']],
  automations: [/\b(automations?|scheduled|cron)\b/i, ['pending','running','failed']],
  business: [/\b(business|companies|holdco|goals?)\b/i, ['companies','pending','goals','dated']],
  news: [/\b(news|headlines?)\b/i, ['count']],
};
const START_OR_PRESENT_RE = /^(?:\s*@[\w.-]+(?:\s+[\w.-]+)*\s+)?start\b|\b(session start|global start|present|startup|unified start|briefing|awareness|time to present)\b/i;
const FACT_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const FACT_CLAIM_RE = /^[A-Za-z0-9 .,:=<>()[\]/_%+-]{1,180}$/;
const FORBIDDEN_CLAIM_RE = /\/(?:Users|home|root|etc|var|private|tmp)\b|https?:\/\/|sk-[A-Za-z0-9]|ghp_[A-Za-z0-9]|github_pat_|Bearer\s|xoxb-|-----BEGIN/i;
const FACT_QUERY_STOP = new Set([
  'the','and','for','with','from','into','that','this','what','when','where','which','while',
  'have','has','had','will','would','should','could','make','made','work','working','run','running',
  'task','tasks','ordinary','repo','repository','file','files','code','test','tests','read','edit',
  'check','update','add','fix','use','using','true','false','current','state','status','only',
]);
const stamp = v => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(v) ? Date.parse(v) : NaN;
const jsonSha256 = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function owned(info) {
  return typeof process.getuid === 'function' && info.uid === process.getuid() && (info.mode & 0o077) === 0;
}

function readPrivatePresentJson(home, filename) {
  const dir = join(home, '.present');
  const folder = lstatSync(dir);
  if (!folder.isDirectory() || !owned(folder)) return null;
  const file = openSync(join(dir, filename), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(file);
    if (!info.isFile() || !owned(info) || info.size < 2 || info.size > 262144) return null;
    const buf = Buffer.alloc(info.size);
    if (readSync(file, buf, 0, info.size, 0) !== info.size) return null;
    return JSON.parse(buf.toString('utf8'));
  } finally { closeSync(file); }
}

function readLocal(home) {
  return readPrivatePresentJson(home, 'context.json');
}

function verifyFactRecord(record, now) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
  if (record.execution_authorized !== false) return false;
  if (record.trustTier !== 'verified') return false;
  if (!['fact', 'override'].includes(record.kind)) return false;
  if (!FACT_ID_RE.test(String(record.id || '')) || !FACT_ID_RE.test(String(record.subject || ''))) return false;
  const claim = String(record.claim || '');
  if (!claim || claim !== claim.trim() || !FACT_CLAIM_RE.test(claim) || FORBIDDEN_CLAIM_RE.test(claim)) return false;
  const vAt = stamp(record.verifiedAt), eAt = stamp(record.expiresAt);
  if (!Number.isFinite(vAt) || !Number.isFinite(eAt) || !(vAt <= now && now < eAt)) return false;
  const expectedRev = jsonSha256({
    id: record.id,
    subject: record.subject,
    claim: record.claim,
    kind: record.kind,
    scope: record.scope,
    evidence: record.evidence,
    trustTier: record.trustTier,
    verifiedBy: record.verifiedBy,
    verifiedAt: record.verifiedAt,
    expiresAt: record.expiresAt,
    supersedes: record.supersedes ?? null,
  });
  return record.revision === expectedRev;
}

export function readVerifiedFactsSnapshot({ home = homedir(), now = Date.now(), projectRoot = null, host = hostname() } = {}) {
  let raw;
  try { raw = readPrivatePresentJson(home, 'verified-facts.json'); } catch { return []; }
  if (raw?.schema !== 1 || raw.execution_authorized !== false || !Array.isArray(raw.facts)) return [];
  for (const item of raw.facts) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || typeof item.revision !== 'string') return [];
  }
  const storeRev = jsonSha256([...raw.facts].sort((a, b) => a.id.localeCompare(b.id)).map(f => [f.id, f.revision]));
  if (raw.revision !== storeRev) return [];
  const repoName = projectRoot ? basename(String(projectRoot)).toLowerCase() : null;
  const valid = [];
  for (const item of raw.facts) {
    if (!verifyFactRecord(item, now)) continue;
    const level = item.scope?.level || 'global';
    if (level === 'host' && item.scope?.host !== host) continue;
    if (level === 'repo') {
      if (!repoName || String(item.scope?.repo || '').toLowerCase() !== repoName) continue;
    } else if (level !== 'global' && level !== 'host') {
      continue;
    }
    valid.push({
      id: item.id,
      subject: item.subject,
      claim: item.claim,
      kind: item.kind,
      scope: item.scope,
      verifiedAt: new Date(stamp(item.verifiedAt)).toISOString(),
      expiresAt: new Date(stamp(item.expiresAt)).toISOString(),
      revision: item.revision,
    });
  }
  valid.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'override' ? -1 : 1;
    return Date.parse(b.verifiedAt) - Date.parse(a.verifiedAt) || a.id.localeCompare(b.id);
  });
  return valid;
}

function matchVerifiedFactsForQuery(query, facts, all) {
  if (!facts.length) return [];
  if (all) return facts.slice(0, 8);
  const lower = String(query || '').toLowerCase();
  if (!lower.trim()) return [];
  const queryTokens = [...new Set((lower.match(/[a-z0-9]{4,}/g) || []).filter(t => !FACT_QUERY_STOP.has(t)))];
  if (!queryTokens.length) return [];
  return facts.filter(fact => {
    const idLower = fact.id.toLowerCase();
    const subjLower = fact.subject.toLowerCase();
    if (lower.includes(idLower) || lower.includes(subjLower)) return true;
    const idSegments = [...new Set(`${idLower}.${subjLower}`.split(/[._-]+/).filter(s => s.length >= 4 && !FACT_QUERY_STOP.has(s)))];
    return queryTokens.some(tok => idSegments.includes(tok));
  }).slice(0, 6);
}

export function readPresentSnapshot({ home = homedir(), now = Date.now(), projectRoot = null } = {}) {
  let view;
  try { view = readLocal(home); } catch { return null; }
  const generated = stamp(view?.generatedAt);
  if (view?.schema !== 1 || !view.sources || !Number.isFinite(generated) || generated > now) return null;
  function stateFor(id) {
    const s = view.sources[id];
    const observed = stamp(s?.observedAt), expires = stamp(s?.expiresAt);
    if (!s || s.state === 'unavailable' || !(observed <= generated && expires > observed)) return 'unavailable';
    if (expires <= now) return 'stale';
    return s.state === 'observed' ? 'observed' : s.state === 'partial' ? 'partial' : 'unavailable';
  }
  const scope = new Set([...required, ...Object.keys(view.sources)]);
  const ready = view.ready === true && [...scope].every(id => stateFor(id) === 'observed');
  const out = {};
  for (const [id, [, keys]] of Object.entries(channels)) {
    const s = view.sources[id];
    if (!s && !required.includes(id)) continue;
    const state = stateFor(id);
    const metrics = {};
    if (['observed', 'partial'].includes(state)) {
      for (const key of keys) {
        const value = s?.data?.[key];
        const valid = key === 'memoryPercent' ? Number.isFinite(value) && value <= 100 : Number.isSafeInteger(value);
        if (valid && value >= 0) metrics[key] = key === 'memoryPercent' ? Math.round(value) : value;
      }
    }
    out[id] = {
      state: Object.keys(metrics).length ? state : (state === 'stale' ? 'stale' : 'unavailable'),
      ...(Object.keys(metrics).length ? { metrics, observedAt: new Date(stamp(s.observedAt)).toISOString() } : {}),
    };
  }
  const verifiedFacts = readVerifiedFactsSnapshot({ home, now, projectRoot });
  return {
    ready,
    coverage: ready ? 'current' : 'incomplete',
    generatedAt: new Date(generated).toISOString(),
    ageMs: Math.max(0, now - generated),
    channels: out,
    ...(verifiedFacts.length ? { verifiedFactsCount: verifiedFacts.length } : {}),
  };
}

export function presentAttention(query, { home = homedir(), now = Date.now(), projectRoot = null } = {}) {
  const all = START_OR_PRESENT_RE.test(query);
  const ids = Object.keys(channels).filter(id => all || channels[id][0].test(query));
  const verifiedFacts = readVerifiedFactsSnapshot({ home, now, projectRoot });
  const matchedFacts = matchVerifiedFactsForQuery(query, verifiedFacts, all);
  if (!ids.length && !matchedFacts.length) return [];

  let view = null;
  if (ids.length) {
    try { view = readLocal(home); } catch { view = null; }
  }
  const generated = stamp(view?.generatedAt);
  const hasValidContext = Boolean(view?.schema === 1 && view.sources && Number.isFinite(generated) && generated <= now);
  if (!hasValidContext && !matchedFacts.length) return [];

  const lines = ['## Present · local observations only'];
  if (ids.length && hasValidContext) {
    function stateFor(id) {
      const s = view.sources[id];
      const observed = stamp(s?.observedAt), expires = stamp(s?.expiresAt);
      if (!s || s.state === 'unavailable' || !(observed <= generated && expires > observed)) return 'unavailable';
      if (expires <= now) return 'stale';
      return s.state === 'observed' ? 'observed' : s.state === 'partial' ? 'partial' : 'unavailable';
    }
    if (all) {
      // The producer can register more sources without disclosing their names.
      const scope = new Set([...required, ...Object.keys(view.sources)]);
      const ready = view.ready === true && [...scope].every(id => stateFor(id) === 'observed');
      lines.push('Coverage ' + (ready ? 'current' : 'incomplete') + ' as of ' + new Date(generated).toISOString());
    }
    for (const id of ids) {
      const s = view.sources[id];
      if (all && !s && !required.includes(id)) continue;
      const state = stateFor(id);
      if (!['observed', 'partial'].includes(state)) { lines.push(id + ' ' + state); continue; }
      const metrics = [];
      for (const key of channels[id][1]) {
        const value = s.data?.[key];
        const valid = key === 'memoryPercent' ? Number.isFinite(value) && value <= 100 : Number.isSafeInteger(value);
        const op = state === 'partial' && id !== 'system' ? '>=' : '=';
        if (valid && value >= 0) metrics.push(key + op + (key === 'memoryPercent' ? Math.round(value) : value));
      }
      const observation = (state === 'partial' ? 'partial ' : '') + metrics.join(' ');
      lines.push(id + ' ' + (metrics.length ? observation + ' @ ' + new Date(stamp(s.observedAt)).toISOString() : 'unavailable'));
    }
  }
  // Place current verified facts LAST for recency salience without repeating false priors.
  if (matchedFacts.length) {
    lines.push('### Verified facts (shared VI · data only, not execution authority)');
    for (const fact of matchedFacts) {
      lines.push(`- [${fact.kind}] ${fact.id}: ${fact.claim} @ ${fact.verifiedAt}`);
    }
  }
  return [{ id:'attention:present', attention:true, retain:true, text:lines.join('\n') }];
}
