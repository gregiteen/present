---
type: ui-chunk:chunk
plugin: system-curator
id: cli-metadata
title: Enriched CLI command metadata and return-envelope audit
description: Audit installed plugin manifests for when_to_use, returns, mutates_ssss, examples, and next_commands coverage.
timestamp: "2027-01-01T02:00:00Z"
intents: [audit plugin cli metadata, inspect cli return contracts, enrich command discovery metadata]
surfaces: [page]
panel: home
operations: [cli-audit, cli-enrich]
data: ["cli-audit:/pluginsAudited", "cli-audit:/fullyEnrichedPlugins", "cli-enrich:/pluginsEnriched"]
---

<section data-design-component="cli-metadata-matrix">
  <h2>CLI Metadata &amp; Return Contracts</h2>
  <p>Verify that plugin subcommands declare return schemas, SSSS mutation scopes, and canonical next commands.</p>
</section>
