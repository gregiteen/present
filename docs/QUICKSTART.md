# Present — Quickstart & 60-Second Fresh-Session Demo

Install **Present** once and verify that a fresh coding session remembers your project decisions with source and timestamp, honors corrections, and keeps separate projects isolated.

- **Web & Cloud Portal:** [https://present.gregiteen.xyz](https://present.gregiteen.xyz)
- **License:** [MIT](../LICENSE)
- **Support & bug reports:** [GitHub Issues](https://github.com/gregiteen/present/issues)

---

## 1. Install (one command)

```sh
npm install -g present-cli
```

This installs `present`, the `prsnt` shorthand alias, and the hook-compatible `total-recall` binary (all 20 MIT-licensed core plugins are bundled offline; no external server or API key is required for local memory).

---

## 2. 60-Second Fresh-Session Demo

### 0–10 s — Initialize your project brain

```sh
mkdir demo-project && cd demo-project
present init --project --yes
```

Verify project selection:

```sh
prsnt status --json
```

### 10–25 s — Save a project decision

```sh
prsnt remember decision "Use the staging dataset for all integration tests; never touch production data." --slug test-dataset --title "Integration test dataset" --project
```

Read it back immediately with its source path and timestamp:

```sh
prsnt recall "staging dataset" --local
```

### 25–45 s — Start a fresh session and recall it

Open a new terminal or coding-agent session in `demo-project` (zero prior conversation history) and ask:

```sh
prsnt recall "which dataset can integration tests use" --local
```

Present returns the exact saved decision with its canonical SSSS file path and timestamp.

### 45–60 s — Apply a correction and verify project isolation

Correct the decision in place:

```sh
prsnt edit test-dataset "Integration tests now use the sandbox-v2 dataset (replaces staging)." --project
prsnt recall "which dataset can integration tests use" --local
```

Confirm a separate project cannot see `demo-project`'s private memory:

```sh
mkdir ../other-project && cd ../other-project
present init --project --yes
prsnt recall "sandbox-v2" --local   # returns no matches from demo-project
```

---

## 3. Connect your coding tool

```sh
present connect --help
present connect claude-code   # or codex, gemini, antigravity, obsidian
```

## 4. Explore the web portal (optional)

```sh
present start
```

Open the printed local URL (or your hosted Cloud Portal at `https://present.gregiteen.xyz`) to inspect your memory vault, rules, Present Home, and the 20 bundled plugin Homes. Credentials and API keys are managed exclusively in **Auth & Secrets** (`present auth secret --help`).

## Inspect a CLI return

The shared CLI keeps stdout compatible with scripts. Each normal exit produces a separate `present.cli.return.v1` receipt. On an initialized account with a private `~/.present` directory, the local cache uses 64 slots in `~/.present/cli-returns`. Look up the child PID modulo 64 and verify the full PID and completion time. A later invocation can replace a slot. For concurrent jobs, capture a dedicated descriptor instead.

```sh
PRESENT_RETURN_CONTEXT=fd3 present --version 3>receipt.json
```

Use `stderr` for a diagnostic line or `off` to disable receipts. A missing cache or an unsupported permission model never blocks a command. A process killed before its exit handler cannot emit a receipt.

Read declared effect, operation, response fields and metadata gaps from the resolved plugin manifest. Exit status records process completion only. System Monitor capacity expires after three minutes. Mesh reachability follows the local projection lifetime. Delivery counters describe the last distribution attempt for up to five minutes. They do not guarantee current peer state. No network query or new authorization occurs. Receipts omit command arguments, stdout, peer identities, fact text and credentials.
