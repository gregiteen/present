---
type: ui-chunk:chunk
plugin: system-curator
id: curation-workbench
title: Assistant-Teacher SSSS and Rules Curation Workbench
description: Run diff-gated Assistant pre-curation scans, Frontier Teacher ASD-STE100 grading, daily sweeps, and transactional snapshot undo.
timestamp: "2027-01-01T02:00:00Z"
intents: [scan rules with assistant curator, grade rules with frontier teacher, run daily ssss discuss curation, undo curation transaction]
surfaces: [page]
panel: home
operations: [scan, grade, daily, undo]
data: ["scan:/dossierId", "grade:/gradeId", "daily:/shortCircuited", "undo:/restored"]
---

<section data-design-component="dossier-ledger">
  <h2>Assistant Scan &amp; Frontier Teacher Grader</h2>
  <p>Cluster duplicate rules, compress verbose instructions into single-sentence ASD-STE100 imperatives, route domain rules to skills, and roll back via snapshot undo.</p>
</section>
