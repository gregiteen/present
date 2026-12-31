import express from 'express';
import { buildFleetSnapshot, isFleetRule, authoritySetting, MACHINE_TAG } from '../../core/scoped-rule-fleet.mjs';
import { getNodes } from '../../core/vault-cache.mjs';
import { loadNodes } from '../../core/vault.mjs';
import { observedMemorySource } from '../../core/vault-files.mjs';
import { writeNodeValidatedAsync } from '../../core/validated-write.mjs';
import { resolveContradiction, withRuleSaveLock } from '../../core/rule-contradiction.mjs';
import { logger } from '../../core/logger.mjs';
import { resolveAllVaultsFromQuery, VAULT_DIR, globalBrainDir } from './_shared.mjs';
import { requireAuth, requireScope } from '../auth.mjs';

import path from 'node:path';

export const rulesRouter = express.Router();

/** Rule categories that surface on the Agent Rules page / instruction compiler. */
const RULE_CATEGORIES = new Set(['invariants', 'preferences', 'anti-patterns', 'corrections']);

function serializeRule(node, scope) {
  const importanceRaw = Number(node.importance);
  const importance = Number.isFinite(importanceRaw)
    ? Math.min(5, Math.max(0, Math.round(importanceRaw)))
    : 0;
  const body =
    typeof node.body === 'string'
      ? node.body
      : typeof node.content === 'string'
        ? node.content
        : '';
  return {
    slug: node.slug,
    category: node.category === 'corrections' ? 'anti-patterns' : node.category,
    title: node.title || node.slug || 'Untitled rule',
    status: node.status || 'active',
    importance,
    body,
    scope,
    ...(scope==='global'&&isFleetRule(node)?{policyScope:'present-global',editable:node.status==='active'&&node.priority!=='absolute'&&node.immutable!==true}
      :scope==='global'&&node.tags?.includes(MACHINE_TAG)?{policyScope:'machine'}:{}),
  };
}

rulesRouter.get('/api/rules', requireAuth, requireScope('memory:read'), (req, res) => {
  try {
    // Scoped by req.query.brain / x-total-recall-brain header, same as memory/graph —
    // this used to always merge the global vault with getBothBrains()'s cwd-detected
    // project brain, ignoring whichever brain the user had selected in the UI.
    const vaultDirs = resolveAllVaultsFromQuery(req, { strict: true });
    const globalVaultKey = path.resolve(VAULT_DIR);
    const rules = [];
    const seenVaults = new Set();

    for (const vaultDir of vaultDirs) {
      const vaultKey = path.resolve(vaultDir);
      if (seenVaults.has(vaultKey)) continue;
      seenVaults.add(vaultKey);

      let nodes = [];
      try {
        nodes = getNodes(vaultDir) || [];
      } catch (err) {
        logger.warn('rules', 'Failed to load vault nodes', { vaultDir, error: err.message });
        continue;
      }

      const scope = vaultKey === globalVaultKey ? 'global' : 'project';
      for (const n of nodes) {
        if (!RULE_CATEGORIES.has(n.category)) continue;
        // Prefer active rules first in natural order; archived still included for restore UI
        rules.push(serializeRule(n, scope));
      }
    }

    res.json({ rules, count: rules.length });
  } catch (err) {
    if (err.status === 404) return res.status(404).json({ error: 'Selected brain is unavailable' });
    logger.error('rules', 'GET /api/rules failed', { error: err.message, stack: err.stack });
    res.status(500).json({ error: 'Failed to load agent rules', message: err.message });
  }
});

// A per-project or tenant server must never become the Present-global owner.
// The configured global server alone may address the canonical global vault.
function fleetVault() {
  if(!globalBrainDir || authoritySetting(globalBrainDir).mode!=='local' || path.resolve(VAULT_DIR)!==path.resolve(globalBrainDir,'memory-vault')) throw Error('Not the global authority');
  return VAULT_DIR;
}
// The fleet projection is read-only and deliberately ignores brain selection.
rulesRouter.get('/api/rules/present-global', requireAuth, requireScope('memory:read'), (_req,res)=>{
  try { res.set('Cache-Control','no-store').json(buildFleetSnapshot(loadNodes(fleetVault()))); }
  catch { res.status(503).json({error:'Present-global rule projection unavailable'}); }
});

/** Scope-preserving edit of an existing non-immutable fleet rule. The normal
 * rule review and canonical document CAS remain mandatory; never accepts
 * caller-supplied review/approval or an arbitrary vault, tag, path or scope. */
rulesRouter.patch('/api/rules/present-global/:slug', requireAuth, requireScope('memory:write'), async (req,res)=>{
  const {slug}=req.params, input=req.body;
  if(!input || Object.keys(input).sort().join(',')!=='body,expectedRevision' || !/^[a-f0-9]{64}$/.test(input.expectedRevision||'')
      || typeof input.body!=='string' || !input.body.trim() || input.body.length>100000 || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/.test(slug)) return res.status(400).json({error:'Invalid scoped edit'});
  try {
    const vault=fleetVault();
    const outcome=await withRuleSaveLock([vault],async()=>{
      const nodes=loadNodes(vault);
      if(buildFleetSnapshot(nodes).revision!==input.expectedRevision)return {status:409,error:'Authority revision changed; refresh before editing'};
      const matches=nodes.filter(n=>n.slug===slug&&isFleetRule(n));
      if(matches.length!==1)return {status:404,error:'Present-global rule unavailable'};
      const old=matches[0];
      if(old.status!=='active' || old.immutable===true || old.priority==='absolute')return {status:403,error:'Only active non-immutable rules can be edited here; use normal owner review'};
      if(old.body===input.body)return {status:200,unchanged:true};
      const observed=observedMemorySource(old);
      if(!observed?.documentHash || !old._filePath)return {status:409,error:'Canonical rule bytes unverified'};
      const candidate={...old,body:input.body,updated:new Date().toISOString()};
      const review=await resolveContradiction(candidate,{vaultDir:vault,globalVaultDir:vault,projectRoot:path.dirname(vault)});
      if(review.action!=='active'||review.archives?.length)return {status:409,error:'Owner rule review did not approve this revision'};
      if(buildFleetSnapshot(loadNodes(vault)).revision!==input.expectedRevision)return {status:409,error:'Authority revision changed during review'};
      delete candidate.x_contradicts; delete candidate.x_rule_review; delete candidate.x_review_hold;
      const result=await writeNodeValidatedAsync(candidate,vault,{path:path.relative(vault,old._filePath).split(path.sep).join('/'),expectedBeforeHash:'sha256:'+observed.documentHash});
      return result.success?{status:200,unchanged:false}:{status:409,error:'Canonical validation or compare-and-swap failed'};
    });
    res.status(outcome.status).json({ok:outcome.status===200,...(outcome.error?{error:outcome.error}:{unchanged:outcome.unchanged})});
  }catch{res.status(503).json({ok:false,error:'Owner rule edit could not be confirmed'});}
});
