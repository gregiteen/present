---
type: ui-chunk:chunk
plugin: system-curator
id: overview
title: System Curator status and post-preflight receipts
description: Inspect Assistant and Teacher AI Models profiles, preflight capsule receipt pressure, and undoable curation transactions.
timestamp: "2027-01-01T02:00:00Z"
intents: [check system curator status, inspect post-preflight receipts, review capsule token bloat]
surfaces: [page]
panel: home
operations: [status, receipts]
data: ["status:/ok", "status:/profiles", "receipts:/receiptCount"]
---

<section data-design-component="status-card">
  <h2>System Curator Readiness &amp; Preflight Receipts</h2>
  <p>Monitor post-preflight token receipts, Assistant and Frontier Teacher profile bindings, and diff-gated SSSS curation state.</p>
</section>
