---
palette:
  background: "#eef1f3"
  surface: "#ffffff"
  border: "#a9b1b9"
  text: "#26323d"
  muted: "#4f5d6b"
  primary: "#7b417d"
  accent: "#d1a1e6"
components:
  status-card: Scoped, accessible System Curator workbench card with 44px minimum touch targets.
  dossier-ledger: Assistant pre-curation dossier and Frontier Teacher invariant grading review surface.
  cli-metadata-matrix: Plugin subcommand return-contract and metadata coverage inspector.
---
# System Curator Design System

System Curator renders an accessible, high-contrast Plugin Home inside `<ph-plugin-lens>`, inheriting `--ph-*` surface tokens via `host.surface` and keeping all curation telemetry strictly inside its own Home (`ui/home.js`) with zero writes to Present Home.
