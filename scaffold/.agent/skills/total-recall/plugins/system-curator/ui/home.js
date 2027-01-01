const LABEL = 'System Curator';
const ID = 'system-curator';

const STYLES = `
:host {
  display: block;
  overscroll-behavior: contain;
  color: var(--ph-obj-ink, #26323d);
  font: 14px/1.5 system-ui, -apple-system, sans-serif;
  padding: 16px;
  box-sizing: border-box;
}
:host([data-theme="dark"]) {
  color: var(--ph-obj-ink, #e5e9ed);
}
* { box-sizing: border-box; }
.header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}
h1 { font-size: 20px; margin: 0; }
h2 { font-size: 15px; margin: 0 0 8px; }
p { margin: 0 0 10px; opacity: 0.88; }
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 290px), 1fr));
  gap: 14px;
}
.panel {
  padding: 14px;
  border-radius: var(--glass-radius-card, 18px);
  background: var(--ph-obj-bg, rgba(180, 190, 200, 0.16));
  border: 1px solid var(--ph-obj-border, rgba(123, 65, 125, 0.28));
  overscroll-behavior: contain;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}
button {
  min-width: 44px;
  min-height: 44px;
  padding: 8px 14px;
  border-radius: var(--glass-radius-button, 12px);
  border: 1px solid rgba(123, 65, 125, 0.45);
  background: #7b417d;
  color: #f7f9fc;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
button.secondary {
  background: transparent;
  color: inherit;
}
button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.setup-banner {
  margin: 0 0 14px;
  padding: 10px 14px;
  border-radius: var(--glass-radius-button, 12px);
  border: 1px solid var(--ph-obj-border, rgba(123, 65, 125, 0.32));
  background: var(--ph-obj-bg, rgba(123, 65, 125, 0.08));
  font-size: 13px;
}
.setup-banner code {
  font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
}
pre {
  margin: 12px 0 0;
  padding: 10px;
  border-radius: 10px;
  background: rgba(20, 24, 31, 0.08);
  max-height: 280px;
  overflow: auto;
  overscroll-behavior: contain;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace;
}
`;

class SystemCuratorHome extends HTMLElement {
  #host;
  #epoch = 0;
  #unsubScope;
  #unsubTheme;

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
  }

  set host(value) {
    this.#cleanup();
    this.#host = value;
    this.#epoch++;
    if (this.isConnected) {
      this.#bindHost();
      this.render();
    }
  }

  get host() {
    return this.#host;
  }

  #applyTheme(themeValue) {
    const mode = typeof themeValue === 'string'
      ? themeValue
      : (themeValue?.mode || themeValue?.colorScheme || 'light');
    this.setAttribute('data-theme', mode === 'dark' ? 'dark' : 'light');
  }

  #bindHost() {
    const surface = this.#host?.surface;
    if (surface?.theme) {
      try { this.#applyTheme(surface.theme()); } catch { /* ignore */ }
    }
    if (surface?.onThemeChange) {
      this.#unsubTheme = surface.onThemeChange((nextTheme) => this.#applyTheme(nextTheme));
    }
    if (this.#host?.onScopeChange) {
      this.#unsubScope = this.#host.onScopeChange(() => {
        this.#epoch++;
        if (this.isConnected) this.render();
      });
    }
  }

  #cleanup() {
    this.#unsubScope?.();
    this.#unsubTheme?.();
    this.#unsubScope = undefined;
    this.#unsubTheme = undefined;
  }

  connectedCallback() {
    this.#bindHost();
    this.render();
  }

  disconnectedCallback() {
    this.#epoch++;
    this.#cleanup();
  }

  #allowsOperation(command) {
    const ops = this.#host?.operations;
    if (!Array.isArray(ops)) return true;
    return ops.includes(command);
  }

  #updateProfileBanner(statusPayload) {
    const banner = this.shadowRoot?.querySelector('#profile-banner');
    if (!banner) return;
    const profiles = statusPayload?.profiles || statusPayload?.result?.profiles;
    if (!profiles) return;
    const missing = [];
    if (!profiles.assistant) missing.push('system-curator/assistant');
    if (!profiles.teacher) missing.push('system-curator/teacher');
    if (!missing.length) {
      banner.innerHTML = `<strong>Optional AI Models connected:</strong> Assistant <code>${profiles.assistant}</code> · Teacher <code>${profiles.teacher}</code>.`;
      return;
    }
    const cmds = Array.isArray(profiles.setupCommands) && profiles.setupCommands.length
      ? profiles.setupCommands.join(' · ')
      : 'present ai-models profile set system-curator/assistant --primary <provider:model>';
    banner.innerHTML = `<strong>Offline inspection ready (AI Models optional):</strong> Missing <code>${missing.join(', ')}</code>. Receipts, CLI metadata audits, and deterministic invariant checks run without credentials. Optional setup: <code>${cmds.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code>`;
  }

  async #invoke(command, args, outputEl, buttonEl) {
    const epoch = ++this.#epoch;
    if (!this.#host?.run) {
      outputEl.textContent = 'Host command bridge unavailable.';
      return;
    }
    if (!this.#allowsOperation(command)) {
      outputEl.textContent = `Operation "${command}" is terminal-only in this read-only Home scope.`;
      return;
    }
    if (buttonEl) buttonEl.disabled = true;
    outputEl.textContent = `Running ${command}…`;
    try {
      const response = await this.#host.run(command, [...args, '--json']);
      if (epoch !== this.#epoch || !this.isConnected) return;
      const raw = response?.data ?? response?.output ?? response;
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (command === 'status') this.#updateProfileBanner(parsed);
      outputEl.textContent = JSON.stringify(parsed, null, 2);
    } catch (err) {
      if (epoch === this.#epoch && this.isConnected) {
        outputEl.textContent = `Command failed: ${err?.message || 'unavailable'}`;
      }
    } finally {
      if (buttonEl && this.isConnected && this.#allowsOperation(command)) buttonEl.disabled = false;
    }
  }

  render() {
    const root = this.shadowRoot;
    root.innerHTML = `
      <style>${STYLES}</style>
      <header class="header">
        <div>
          <h1>${LABEL}</h1>
          <p>Inspect receipts and audit CLI metadata locally. Preview rule changes with a configured model before applying them.</p>
        </div>
        <button id="btn-status" type="button">Check Status</button>
      </header>
      <div id="profile-banner" class="setup-banner" role="note">
        <strong>Offline inspection ready (AI Models optional):</strong> Receipts and CLI metadata audits work with zero inference credentials. Click <strong>Check Status</strong> to inspect configured <code>system-curator/assistant</code> and <code>system-curator/teacher</code> profiles.
      </div>
      <div class="grid">
        <section class="panel">
          <h2>1. Post-Preflight Receipts</h2>
          <p>Inspect recent preflight receipts for over-budget capsules and rule density.</p>
          <div class="actions">
            <button id="btn-receipts" type="button">Inspect Receipts</button>
            <button id="btn-daily" class="secondary" type="button">Daily Sweep (Dry-Run)</button>
          </div>
          <pre id="out-receipts" role="status" aria-live="polite">Receipts not yet queried.</pre>
        </section>
        <section class="panel">
          <h2>2. Assistant Scan &amp; Teacher Grade</h2>
          <p>Cluster duplicate rules, compress into ASD-STE100 single sentences, and stage verified sort plans.</p>
          <div class="actions">
            <button id="btn-scan" type="button">Assistant Scan (Global)</button>
            <button id="btn-grade" type="button">Teacher Grade (Dry-Run)</button>
            <button id="btn-undo" class="secondary" type="button">Undo Latest</button>
          </div>
          <pre id="out-curation" role="status" aria-live="polite">No curation dossier run in this view.</pre>
        </section>
        <section class="panel">
          <h2>3. CLI Metadata &amp; Return Contracts</h2>
          <p>Audit plugin manifests for return schemas, SSSS mutation scopes, and next-command guidance.</p>
          <div class="actions">
            <button id="btn-cli-self" type="button">Audit System Curator</button>
            <button id="btn-cli-all" class="secondary" type="button">Audit All Plugins</button>
            <button id="btn-cli-enrich" class="secondary" type="button">Enrich Defaults (Dry-Run)</button>
          </div>
          <pre id="out-cli" role="status" aria-live="polite">CLI metadata audit not yet run.</pre>
        </section>
      </div>
    `;

    const outReceipts = root.querySelector('#out-receipts');
    const outCuration = root.querySelector('#out-curation');
    const outCli = root.querySelector('#out-cli');

    const bindBtn = (selector, cmd, args, out) => {
      const btn = root.querySelector(selector);
      if (!btn) return;
      if (!this.#allowsOperation(cmd)) {
        btn.disabled = true;
        btn.title = `Run "present system-curator ${cmd}" in terminal (write operations disabled in read-only Home scope)`;
        return;
      }
      btn.addEventListener('click', () => this.#invoke(cmd, args, out, btn));
    };

    bindBtn('#btn-status', 'status', [], outReceipts);
    bindBtn('#btn-receipts', 'receipts', ['--limit', '10'], outReceipts);
    bindBtn('#btn-daily', 'daily', ['--dry-run'], outCuration);
    bindBtn('#btn-scan', 'scan', ['--global'], outCuration);
    bindBtn('#btn-grade', 'grade', ['--dry-run'], outCuration);
    bindBtn('#btn-undo', 'undo', ['--latest'], outCuration);
    bindBtn('#btn-cli-self', 'cli-audit', ['--plugin', ID], outCli);
    bindBtn('#btn-cli-all', 'cli-audit', ['--all'], outCli);
    bindBtn('#btn-cli-enrich', 'cli-enrich', ['--defaults', '--dry-run'], outCli);
  }
}

if (!customElements.get('tr-system-curator-home')) {
  customElements.define('tr-system-curator-home', SystemCuratorHome);
}
