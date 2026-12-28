# Present

Always in the present — current project decisions, portable SSSS memory, compiled task capsules, and composable CLI actions across every coding tool and device.

Install `present-cli` (or `@gregiteen/present`) to get the `present` command, the `prsnt` shorthand alias, and the hook-compatible `total-recall` binary. You can also configure any custom assistant name and CLI alias during onboarding (`present setup`).

[Cloud Portal & Public Docs](https://present.gregiteen.xyz) · [Quickstart & 60-second demo](docs/QUICKSTART.md) · [MIT license](LICENSE) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Architecture](docs/ARCHITECTURE.md) · [SSSS](docs/SSSS.md) · [Support](https://github.com/gregiteen/present/issues)

## Install and use

```sh
npm install -g present-cli
present init --project --yes
prsnt remember decision "The application reads its port from configuration." --slug app-port --project
prsnt recall "application port" --local
present context "Update application configuration" --action read,edit,test
```

Ordinary memory commands work 100% offline without a running HTTP server or external API key. Canonical state is validated SSSS v2 Markdown; vector and lexical search indexes and compiled instruction surfaces are derived artifacts.

Run `present connect --help` to discover coding-client integrations (Claude Code, Codex, Gemini, Antigravity, Obsidian). Before a task, read its complete context capsule and require `ready:true`.

## Discover and compose capabilities

```sh
present --help
prsnt plugin available
prsnt plugin list --json
prsnt plugin library --json
prsnt help "run repository quality checks" --json
prsnt composable-cli --help
```

Present Core packages portable SSSS memory plus **19 MIT-licensed default capability plugins** (`auth`, `ssss`, `mesh`, `openwiki`, `composable-cli`, `meta-harness`, `code-quality`, `security`, `embeddings`, `git`, `automations`, `operator-alerts`, `skill-manager`, `storage`, `project-manager`, `plugin-manager`, `wifi`, `creative-search`, `decision`).

Plugins own their implementations, configuration, credentials, and bespoke Home interfaces. Installed plugins share one host source with per-brain activation. Auth owns encrypted credential storage and session verification.

[Plugin import](docs/plugin-import.md) covers native and foreign manifests, MCP configurations, API specifications, and generic declarations. For standalone capability bricks you want to vendor into another application, inspect `present new --help` and `present plugin vendor --help`.

## Minimal Sheer Surface Workspace & Present Home

The web portal (`https://present.gregiteen.xyz` or `present start` locally) hosts native plugin Homes, **Present Home** (`/present-home/`), and validated SSSS UI blocks. Search the installed block catalog with `present plugin chunks --help`. Decision/Jev selects contextual compositions through the Decision owner with labeled fallbacks when offline.

## Runtime and routing evidence

```sh
present startup check --json
prsnt status --json
present meta-harness route "Review a repository change" --json
```

Runtime health, source tests, package installation, and provider acceptance are verified independently.

## Development

Discover and run the repository's configured quality gates through the Code Quality owner:

```sh
present code-quality --help
present code-quality run --tier full
npm run check:package
npm run check:ssss-registry
npm run check:plugin-versions
npm run check:help
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md) for development standards and vulnerability disclosure.
