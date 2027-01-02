import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
import { discoverPlugins } from './src/core/plugin-loader.mjs'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// ── GUARD: heavy suites belong on the sanctioned test machine ────────────────
// The sanctioned test machine is the Mac mini. Since the repos moved onto the
// mini, its own checkout IS the sanctioned environment, so `npm test` here runs
// in place and is the PREFERRED path — there is no snapshot to sync and no
// remote hop to make. This guard therefore only fires on a host whose
// `.agent/skills/code-quality/config.json` still declares remoteNode/remoteRepo
// (a machine that must delegate the load elsewhere, e.g. the old laptop).
// It is inert without that config, and on the mini those keys are absent.
// Escape hatch for a deliberate isolated run: TR_ALLOW_LOCAL_TESTS=1.
{
  const hostRoot = fileURLToPath(new URL('.', import.meta.url))
  const configFile = path.join(hostRoot, '.agent/skills/code-quality/config.json')
  let remoteNode = ''
  let remoteRepo = ''
  try {
    const cfg = JSON.parse(fs.readFileSync(configFile, 'utf8'))
    remoteNode = String(cfg.remoteNode || '')
    remoteRepo = String(cfg.remoteRepo || '')
  } catch {
    // No machine-local gate config: this is not a gated host. Stay inert.
  }

  if (remoteNode && process.env.TR_ALLOW_LOCAL_TESTS !== '1') {
    let onSanctionedNode = false
    try {
      onSanctionedNode = fs.realpathSync(hostRoot).startsWith(fs.realpathSync(remoteRepo))
    } catch {
      onSanctionedNode = false
    }
    if (!onSanctionedNode) {
      console.error(
        '\n❌ REFUSING to run the test suite on this machine.\n' +
          '   This host delegates heavy suites to the sanctioned test node\n' +
          `   ("${remoteNode}") — running them here is what pinned a laptop at load 600+.\n` +
          `   Run it there instead:  total-recall mesh ssh ${remoteNode} "cd ${remoteRepo} && npm test"\n` +
          '   Deliberate local run:  TR_ALLOW_LOCAL_TESTS=1 npm test\n' +
          '   If this machine IS the sanctioned test node, remove remoteNode/remoteRepo\n' +
          '   from .agent/skills/code-quality/config.json — local is then preferred.\n'
      )
      process.exit(1)
    }
  }
}

// Owner repositories are installed ESM packages, outside the host module graph.
const pluginPackages = discoverPlugins(fileURLToPath(new URL('.', import.meta.url)))
  .filter(plugin => plugin.valid)
  .map(plugin => new RegExp('^' + fs.realpathSync(plugin.dir).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/'))

// Bundled plugin owners are loaded from the scaffold by Core server modules
// whenever a brain has no installed copy of its own. Keep those modules native
// ESM too, just like installed plugin roots, so jsdom's asset transformer does
// not rewrite their file URLs: a bundled router that reads import.meta.url then
// fails to import, and its routes silently vanish from the live router.
const bundledPluginsDir = path.join(fileURLToPath(new URL('.', import.meta.url)), 'scaffold/.agent/skills/total-recall/plugins')
const nativeEsmPluginPackages = [
  ...pluginPackages,
  ...(fs.existsSync(bundledPluginsDir)
    ? [new RegExp('^' + fs.realpathSync(bundledPluginsDir).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/')]
    : []),
]

const commonExclude = [
  '**/node_modules/**',
  '**/.agent/**',
  '**/.agents/**',
  '**/.claude/**',
  '**/.cursor/**',
  '**/.gemini/**',
  '**/.codex/**',
  '**/.hermes/**',
  '**/knowledge-catalog/**',
  'scratch/**',
]

const commonEnv = {
  // The secrets store falls back to the host's Keychain entry and
  // ~/.agent/tr.env when TR_SECRETS_PASSWORD is unset. Specs that clear the
  // variable to test the no-password path must not find the machine's real
  // password, so both fallbacks are off for the suite; the specs that cover
  // them inject their own readers or TR_ENV_FILE.
  TR_SECRETS_NO_KEYCHAIN: '1',
  TR_ENV_FILE: '/nonexistent/total-recall-test/tr.env',
}

// Timing-, fs-watcher-, shared-state-, or heavy CLI-spawning specs that must run sequentially.
const serialSpecs = [
  'src/core/throttled-fetch.spec.mjs',
  'src/core/secrets-store.spec.mjs',
  'src/server/memory-app.spec.mjs',
  'src/cli/command.spec.mjs',
  'src/cli/init.spec.mjs',
  'src/cli/remember-brevity.spec.mjs',
  'src/cli/remember.spec.mjs',
  'src/core/lesson-memory.spec.mjs',
  'src/core/plugin-runner.spec.mjs',
  'src/core/plugin-updates.spec.mjs',
  'src/core/post-mortem-lessons.spec.mjs',
  'src/core/skill-config.spec.mjs',
  'src/cli/plugin/create.spec.mjs',
  'src/cli/plugin/list.spec.mjs', // real repeated CLI subprocesses and bundled default repair
  'src/core/plugin-repo-activation.spec.mjs', // real lifecycle and multiple semantic index compiles
  'src/core/context-dispatch.integration.spec.mjs',
  'src/core/sc20-clean-upgrade-recovery.spec.mjs',
]

// Non-frontend spec files that interact with DOM globals (window/document).
const extraJsdomSpecs = [
  'src/core/app-deploy/ui-elements.spec.mjs',
  'src/server/routes/wifi-dashboard.integration.spec.mjs',
]

const sharedServerDeps = {
  external: nativeEsmPluginPackages,
  inline: [/frontend[\/]node_modules/, 'react-router', 'react-router-dom'],
}

export default defineConfig({
  plugins: [react()],
  // The dashboard has its own lockfile; tests must share one React dispatcher.
  resolve: { dedupe: ['react', 'react-dom', 'react-router', 'react-router-dom'] },
  test: {
    // Default 5000ms is too tight for CPU-bound work (scrypt key derivation, module
    // imports doing real init) under contention. Individual slow tests can override this.
    testTimeout: 20000,
    maxWorkers: 4,
    globals: true,
    env: commonEnv,
    coverage: {
      provider: 'v8',
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80,
      }
    },
    // Fast Ship Sequence (PR-SHIP-FAST-01): split into 3 isolated projects so
    // ~500 Node/CLI specs run in parallel without booting jsdom or setupTests.ts,
    // while timing-sensitive specs stay deterministic in `serial`.
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          fileParallelism: true,
          include: ['**/*.{spec,test}.{mjs,js,cjs,ts,tsx}'],
          exclude: [...commonExclude, 'frontend/src/**', ...extraJsdomSpecs, ...serialSpecs],
          setupFiles: ['./scripts/test-memory-root.mjs'],
          server: { deps: sharedServerDeps },
        },
      },
      {
        extends: true,
        test: {
          name: 'frontend',
          environment: 'jsdom',
          fileParallelism: true,
          include: ['frontend/src/**/*.{spec,test}.{ts,tsx,js,jsx}', ...extraJsdomSpecs],
          exclude: [...commonExclude, ...serialSpecs],
          setupFiles: ['./scripts/test-memory-root.mjs', './frontend/src/setupTests.ts'],
          server: { deps: sharedServerDeps },
        },
      },
      {
        extends: true,
        test: {
          name: 'serial',
          environment: 'node',
          fileParallelism: false,
          sequence: { groupOrder: 1 },
          include: serialSpecs,
          exclude: commonExclude,
          setupFiles: ['./scripts/test-memory-root.mjs'],
          server: { deps: sharedServerDeps },
        },
      },
    ],
  },
})
