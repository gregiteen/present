# Present — Quickstart & 60-Second Fresh-Session Demo

Install Present once and verify that a fresh coding session remembers your project decisions with source and timestamp, honors corrections, and keeps separate projects isolated.

- **License:** [MIT](../LICENSE)
- **Support & bug reports:** [GitHub Issues](https://github.com/gregiteen/total-recall/issues)

---

## 1. Install (one command)

```sh
npm install -g total-recall-brain
```

This installs both `present` and `total-recall` commands (all 19 MIT-licensed core plugins are bundled offline; no external server or API key is required for local memory).

---

## 2. 60-Second Fresh-Session Demo

### 0–10 s — Initialize your project brain

```sh
mkdir demo-project && cd demo-project
present init --project --yes
```

Verify project selection:

```sh
present status --json
```

### 10–25 s — Save a project decision

```sh
present remember decision "Use the staging dataset for all integration tests; never touch production data." --slug test-dataset --title "Integration test dataset" --project
```

Read it back immediately with its source path and timestamp:

```sh
present recall "staging dataset" --local
```

### 25–45 s — Start a fresh session and recall it

Open a new terminal or coding-agent session in `demo-project` (zero prior conversation history) and ask:

```sh
present recall "which dataset can integration tests use" --local
```

Present returns the exact saved decision with its canonical SSSS file path and timestamp.

### 45–60 s — Apply a correction and verify project isolation

Correct the decision in place:

```sh
present edit test-dataset "Integration tests now use the sandbox-v2 dataset (replaces staging)." --project
present recall "which dataset can integration tests use" --local
```

Confirm a separate project cannot see `demo-project`'s private memory:

```sh
mkdir ../other-project && cd ../other-project
present init --project --yes
present recall "sandbox-v2" --local   # returns no matches from demo-project
```

---

## 3. Connect your coding tool

```sh
present connect --help
present connect claude-code   # or codex, cursor, windsurf, obsidian
```

## 4. Explore the web dashboard (optional)

```sh
present start
```

Open the printed local URL in your browser to inspect your memory vault, rules, and the 19 bundled plugin Homes. Credentials and API keys are managed exclusively in **Auth & Secrets** (`present auth secret --help`).
