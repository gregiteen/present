import { installPlugin as install } from '../../core/plugin-distribution.mjs';
import { syncPluginCommands, removePluginCommands } from '../command.mjs';

// Called only while the reviewed source transaction is held, including rollback.
export async function reconcileReviewedInstalledCommands(plugin) {
  removePluginCommands(plugin.id, { global: true, recompile: false });
  const result = syncPluginCommands(plugin.dir, { global: true, recompile: false });
  if (result.skipped.length) throw new Error('Reviewed replacement command ownership conflict: ' + result.skipped.map(c=>c.name).join(', '));
  return result;
}

export async function installPlugin(args = []) {
  // Every plugin installs into the shared folder; `--global` is accepted and changes nothing.
  const isLink = args.includes('--link') || args.includes('-l');
  const values = [];
  let commit, reviewedInstalledSha256, reviewedBundledSha256, expectedBundledSha256;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--commit' || arg.startsWith('--commit=')) {
      const pin = arg === '--commit' ? args[++i] : arg.slice('--commit='.length);
      if (commit !== undefined || !/^[0-9a-f]{40}$/i.test(pin || '')) {
        console.error('Git commit pin must be supplied once as a full 40-character hexadecimal object ID');
        process.exitCode = 1;
        return;
      }
      commit = pin;
    } else if (arg === '--reviewed-installed-sha256' || arg.startsWith('--reviewed-installed-sha256=')) {
      const sha = arg === '--reviewed-installed-sha256' ? args[++i] : arg.slice('--reviewed-installed-sha256='.length);
      if (reviewedInstalledSha256 !== undefined || !/^[a-f0-9]{64}$/.test(sha || '')) {
        console.error('Reviewed installed SHA-256 must be supplied once as 64 lowercase hexadecimal characters');
        process.exitCode = 1;
        return;
      }
      reviewedInstalledSha256 = sha;
    } else if (arg === '--reviewed-bundled-sha256' || arg.startsWith('--reviewed-bundled-sha256=')) {
      const sha = arg.includes('=') ? arg.slice('--reviewed-bundled-sha256='.length) : args[++i];
      if (reviewedBundledSha256 !== undefined || !/^[a-f0-9]{64}$/.test(sha || '')) { console.error('Reviewed bundled SHA-256 must be supplied once as 64 lowercase hexadecimal characters'); process.exitCode = 1; return; }
      reviewedBundledSha256 = sha;
    } else if (arg === '--expected-bundled-sha256' || arg.startsWith('--expected-bundled-sha256=')) {
      const sha = arg.includes('=') ? arg.slice('--expected-bundled-sha256='.length) : args[++i];
      if (expectedBundledSha256 !== undefined || !/^[a-f0-9]{64}$/.test(sha || '')) { console.error('Expected bundled receipt SHA-256 must be supplied once as 64 lowercase hexadecimal characters'); process.exitCode = 1; return; }
      expectedBundledSha256 = sha;
    } else if (!arg.startsWith('-')) values.push(arg);
    else if (!['--replace','--link','-l','--global','-g','--project'].includes(arg)) {
      console.error('Unknown plugin install option: ' + arg);
      process.exitCode = 1;
      return;
    }
  }
  const source = values[0];
  if (values.length > 1) {
    console.error('Supply exactly one plugin source');
    process.exitCode = 1;
    return;
  }

  if (args.includes('--project')) {
    console.error("❌ Plugins are installed only in the shared folder. In a repository, switch one with 'total-recall plugin on|off <id>'.");
    process.exit(1);
  }
  if (!source) {
    console.error('❌ Error: Missing plugin source.');
    console.error('   Usage: total-recall plugin install <bundled-id | share-link | peer:<host>/<id> | git-url | path> [--link] [--commit SHA]\n');
    process.exit(1);
  }

  try {
    const migration = reviewedBundledSha256 !== undefined || expectedBundledSha256 !== undefined;
    const reviewedReplacement = reviewedInstalledSha256 !== undefined;
    const result = await install(source, { projectRoot: process.cwd(), link: isLink, replace:args.includes('--replace'), commit, reviewedInstalledSha256, reviewedBundledSha256, expectedBundledSha256,
      ...(migration ? { finalizeReviewedBundled: async (plugin) => {
        // Rebuild only this owner's generated commands, including on rollback.
        removePluginCommands(plugin.id, { global: true });
        syncPluginCommands(plugin.dir, { global: true });
        const { autoCompileSurfaces } = await import('../../core/auto-compile.mjs');
        if (!await autoCompileSurfaces({ layer: 'global' })) throw new Error('Reviewed bundled migration command/surface compilation failed');
      } } : {}),
      ...(reviewedReplacement ? { finalizeReviewedInstalled: reconcileReviewedInstalledCommands } : {}) });
    const from = result.source.kind === 'peer' ? `peer ${result.source.peer_hostname}` : result.source.kind;
    console.log(`\n✅ Installed '${result.plugin.name}' (id: ${result.plugin.id}, v${result.plugin.version}) from ${from}`);
    console.log(`   Location: ${result.plugin.dir}`);
    console.log(`   sha256:   ${result.sha256}`);
    if(result.previousDirectory)console.log(`   Previous source retained: ${result.previousDirectory}`);
    if (result.dependencies?.installed) {
      console.log(`   Dependencies: installed ${result.dependencies.packages.length} package(s)`);
    } else if (result.dependencies?.reason && !['no package.json', 'no dependencies declared'].includes(result.dependencies.reason)) {
      console.log(`   Dependencies: NOT installed (${result.dependencies.reason})`);
    }
    if (migration || reviewedReplacement) return; // Transaction already synchronized commands and surfaces, or rolled back.
    const cmds = syncPluginCommands(result.plugin.dir, { global: true });
    if (cmds.created.length) console.log(`   Commands: ${cmds.created.map((c) => `total-recall ${c}`).join(', ')}`);
    for (const c of cmds.skipped) console.log(`   Skipped command '${c.name}': ${c.reason}`);
    console.log('');
    if (result.compilation?.ok === false) {
      console.error(`Plugin installed, but inventory/surface compilation failed: ${result.compilation.error}. Run total-recall compile.`);
      process.exitCode = 1;
      return;
    }
    const { autoCompileSurfaces } = await import('../../core/auto-compile.mjs');
    // The plugin landed in the shared folder, so the global layer is the one to compile.
    if (!await autoCompileSurfaces({ layer: 'global' })) process.exitCode = 1;
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  }
}
