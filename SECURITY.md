# Security Policy

## Supported Versions

Present (`present-cli` / `@gregiteen/present` / `total-recall-brain`) supports security updates on the latest `3.52.x` minor release line and its 20 bundled MIT default plugins (`DEFAULT_PLUGIN_IDS`).

| Version | Supported |
| --- | --- |
| `3.52.x` (current) | Yes |
| `< 3.52.0` | Upgrade to latest `3.52.x` |

## Security Architecture & Boundaries

1. **Auth-Isolated Secrets:** Credentials, passkeys, personal access tokens, and encrypted `secrets.enc` keys belong exclusively to the bundled `auth` plugin (`present auth secret`). Other plugins declare secret names and never store or prompt for raw secrets outside Auth.
2. **Local-First SSSS Vaults:** Canonical memory vaults are validated SSSS v2 Markdown files stored with owner-only filesystem permissions. Derived vector and lexical indexes contain no credentials.
3. **Commit-Pinned External Plugins (Model A):** External community plugins discovered via `topic:present-plugin` install with `--ignore-scripts`, pin an exact 40-character Git commit SHA, and pass static security scanning before activation.
4. **Fail-Closed Proxy & Session Verification:** Hosted deployments (`https://present.gregiteen.xyz`) enforce HTTPS `Secure` cookies, loopback proxy verification, scoped personal access tokens, and rate-limited sandbox execution.

## Reporting a Vulnerability

Do **not** open a public GitHub issue for suspected security vulnerabilities, credential leaks, or authentication bypasses.

- **GitHub Private Vulnerability Reporting:** Use the **Report a vulnerability** button under the repository's **Security** tab at https://github.com/gregiteen/present/security/advisories/new.
- **Direct Security Contact:** Email `security@gregiteen.xyz` with reproduction steps, affected version, and impact scope. Do not attach live `secrets.enc` files or private memory vaults.

We acknowledge vulnerability reports within 48 hours and publish coordinated fixes and advisories after verification.
