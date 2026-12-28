# Contributing to Present

Thank you for contributing to **Present** (`present-cli` / `prsnt`) and its MIT-licensed open-core ecosystem.

## Architecture Principles

1. **Core vs. Capability Plugins:** Present Core owns portable SSSS memory, instruction capsule compilation, preflight safety hooks, and generic plugin loading. Product features, external integrations, and bespoke Home interfaces belong in standalone capability plugins (`plugin.json` + `DESIGN.md` + `ui/home.js`).
2. **SSSS VFS Persistence:** Persist application and plugin state through validated SSSS VFS envelopes rather than ad-hoc unvalidated files. Preserve existing user memory vaults byte-for-byte on install and upgrade.
3. **Credential Isolation:** Route all API keys, OAuth tokens, and secrets through `present auth secret`. Never render password or key-paste forms outside the `auth` plugin.
4. **Structured CLI Contracts:** Every CLI subcommand must support `--help` without side effects, emit structured JSON under `--json`, and declare its `effect` (`read`, `write`, `destructive`, `send`).

## Local Development & Verification

1. Clone the repository and initialize project instructions:
   ```sh
   present init --project --yes
   ```
2. Run focused Vitest unit and integration specs for touched modules:
   ```sh
   npx vitest run src/core/brand-identity.spec.mjs
   ```
3. Verify frontend TypeScript and production bundle freshness when editing `frontend/`:
   ```sh
   npm --prefix frontend run build
   npm run check:dist
   ```
4. Before submitting a pull request, run the package and help audits:
   ```sh
   npm run check:package
   npm run check:ssss-registry
   npm run check:help
   ```

## License

By contributing to this repository, you agree that your contributions will be licensed under the [MIT License](LICENSE).
