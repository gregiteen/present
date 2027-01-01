# System Curator (`present system-curator`)

> Assistant-Teacher SSSS, Rules, and CLI metadata curator across Present brains and post-preflight receipts.

## Using this from an agent

Use `present system-curator` whenever you audit post-preflight receipts, pre-curate SSSS rules and daily discussions into Assistant dossiers, grade or compress verbose rules into single-sentence ASD-STE100 imperatives with the Frontier Teacher, or audit plugin CLI manifests for enriched return-contract metadata.

```bash
present system-curator status --json
present system-curator receipts --limit 10 --json
present system-curator scan --global --json
present system-curator grade --dry-run --json
present system-curator cli-audit --all --json
present system-curator daily --dry-run --json
present system-curator undo --latest --json
```

## Architecture

1. **Zero-Latency Post-Preflight Triage (`receipts`)** — Inspects `~/.agent/tr-preflight/*.json` receipts without blocking `present preflight ack`, identifying over-budget capsules and high-density brains.
2. **Diff-Gated Assistant Pre-Curation (`scan`)** — Short-circuits at zero tokens when the SSSS vault SHA-256 is unchanged. Clusters near-duplicate rules (`merge:global:<keeper>`), scopes domain rules to `act:<actions>` or `skill:<id>`, extracts incident narratives into SSSS `fact` candidates, and triages recent SSSS `daily` and discussion nodes.
3. **Frontier Teacher Grader & Invariant Verifier (`grade`)** — Routes compact dossiers through `present ai-models infer` (`system-curator/teacher`) plus deterministic `verifyRuleRewrite` checks that enforce negation polarity (`never`, `do not`) and exact CLI command/flag preservation, emitting `present rules sort`-compatible `sort.tsv` and `wording.json` artifacts.
4. **Enriched CLI Metadata & `_meta` Return Envelope (`cli-audit`)** — Audits `plugin.json` subcommands for `when_to_use`, `returns`, `mutates_ssss`, `examples`, and `next_commands`, and returns a self-describing `_meta` block on every `--json` response.
5. **Isolated Plugin Home (`ui/home.js` + `ui/chunks/*.md`)** — Theme-synced Shadow DOM workbench mounted inside `<ph-plugin-lens>` with zero telemetry pushed onto Present Home.

## Sharing

```bash
present plugin-manager share system-curator
```
