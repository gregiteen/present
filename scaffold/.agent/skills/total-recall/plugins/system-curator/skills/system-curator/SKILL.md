---
name: system-curator
description: "Assistant-Teacher SSSS, Rules, and CLI metadata curator across Present brains and post-preflight receipts."
version: "0.1.1"
repo_scoped: false
metadata:
  version: "0.1.1"
---

# System Curator (`present system-curator`)

Operate the two-tier **Assistant–Teacher** curation loop across Present brains, post-preflight receipts, SSSS daily discussions, and plugin CLI metadata without blocking `present preflight ack` or pushing telemetry onto Present Home.

## Assistant–Teacher Workflow

1. **Zero-Latency Post-Preflight Triage (`receipts`):**
   - Inspect post-preflight receipts after `present preflight ack` to detect capsules exceeding token budgets, unconcised full-text rules, or un-scoped domain rules.
2. **Assistant Pre-Curation Pass (`scan`):**
   - Runs diff-gated (zero tokens when SSSS vault SHA-256 is unchanged) via `system-curator/assistant` and deterministic structural clustering.
   - Groups near-duplicate rules (`merge:<keeper>`), scopes domain rules to `act:<actions>` or `skill:<id>`, drafts single-sentence ASD-STE100 rewrites, extracts historical incident narratives into SSSS `fact` candidates, triages recent SSSS `daily` and discussion nodes, and audits CLI manifest metadata.
3. **Frontier Teacher Grader & Invariant Verifier (`grade`):**
   - Routes the compact Assistant dossier through `present ai-models infer` (`system-curator/teacher`) plus deterministic `verifyRuleRewrite` invariant gates.
   - Rejects any rewrite that drops explicit negations (`never`, `do not`, `must not`) or omits exact CLI commands, flags, or identifiers.
   - Emits a `present rules sort`-compatible `sort.tsv` plan and `wording.json` map (`--dry-run` by default; `--apply` takes a transactional snapshot before updating `x_context_concise` blocks).
4. **Transactional Rollback (`undo`):**
   - Restores exact pre-transaction SSSS rule markdown files from snapshots.

## ASD-STE100 Rule Grammar Standard

- Write every rule as **one imperative sentence (20–45 tokens)** in active voice: `[Condition/Scope] -> [Imperative Verb] -> [Exact Present CLI Owner / Invariant]`.
- Strip dates, postmortems, and rationale out of rule nodes into SSSS `fact` nodes or owning `SKILL.md` files.
- Cluster and merge overlapping rules before generating concise wording.

## Enriched CLI Metadata & `_meta` Return Envelope Contract

Every plugin subcommand should declare Core `cli-return-context.mjs`-compatible metadata in `plugin.json`—`when_to_use` (`string`), `returns` (`object` with lowercase `safeToken` keys matching `/^[a-z][a-z0-9_-]{0,63}$/`), `mutates_ssss` (`boolean`), `examples` (`string[]`), and `next_commands` (`string[]`)—and return a standardized `_meta` block (`owner`, `command`, `effect`, `duration_ms`, `ssss_revision`, `receipt_sha256`, `warnings`, `returns_contract`, `next_commands`) in `--json` output.

## Commands

- `present system-curator status [--json]` — report System Curator readiness, configured `system-curator/assistant` and `system-curator/teacher` profiles, and curation ledger state.
- `present system-curator receipts [--limit N] [--json]` — inspect post-preflight receipts for over-budget capsules and dirty brains.
- `present system-curator scan [--global | --repo PATH_OR_NAME] [--force] [--json]` — run the Assistant pre-curation pass and save a structured Curation Dossier.
- `present system-curator grade [--dossier ID|latest] [--dry-run] [--apply] [--deterministic] [--json]` — run the Frontier Teacher grader and deterministic invariant verifier; stage `sort.tsv` and `wording.json`, or snapshot and apply concise wordings with `--apply`.
- `present system-curator cli-audit [--plugin ID | --all] [--json]` — audit installed plugin manifests for enriched CLI command metadata and return-contract coverage.
- `present system-curator cli-enrich [--plugin ID | --defaults | --all] [--dry-run] [--apply] [--json]` — preview or transactionally snapshot and enrich `plugin.json` subcommand metadata (`when_to_use`, `returns`, boolean `mutates_ssss`, `examples`, `next_commands`) on clean checkouts.
- `present system-curator daily [--dry-run] [--force] [--json]` — run the scheduled diff-gated post-preflight and SSSS daily discussion sweep.
- `present system-curator undo [--latest | --tx ID] [--json]` — transactionally restore SSSS vault files or plugin manifests from a System Curator snapshot.

## Default installation

Start with `present system-curator receipts` or `present system-curator cli-audit --all` for local inspection. Model-assisted grading requires a configured provider. Keep experimental handoffs separate from production rules and do not change the normal Teacher profile for a study.
