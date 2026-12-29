/**
 * brand CLI command — Single-source SSSS brand management.
 *
 * Subcommands:
 *   status   Show the active resolved brand identity for the current brain
 *   set      Write a validated SSSS brand override (`preferences/brand-identity.md`)
 *   reset    Archive the override and restore canonical defaults
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveBrainDir } from './agent-dir.mjs';
import {
  BRAND_VFS_PATH,
  readBrandIdentity,
  resetBrandIdentity,
  resolveCliBrand,
  writeBrandIdentity,
} from '../core/brand-identity.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_TARGET = path.resolve(__dirname, '..', '..', 'bin', 'total-recall.mjs');

const USAGE = `Usage: brand [status|set|reset] [options]

Subcommands:
  status                         Show active resolved brand identity (default)
  set [flags]                    Persist a validated SSSS brand override
    --id <slug>                  Brand identifier (a-z, 0-9, -)
    --name <wordmark>            Lowercase wordmark
    --display <Display Name>     Human-readable display name
    --assistant <Name>           Assistant persona name
    --home <Home Name>           Plugin Home display name (default: "<Display> Home")
    --cli <command>              Primary CLI binary alias (creates symlink when safe)
    --domain <hostname>          Bare domain hostname (empty to clear)
    --tagline <text>             Short description/tagline
    --bin-dir <dir>              Override symlink directory (default: ~/.local/bin)
  reset                          Reset the active brain's brand override to defaults

Options:
  --json                         Emit JSON output
  --help, -h                     Show this help`;

function flag(args, name) {
  const idx = args.indexOf(name);
  if (idx !== -1 && args[idx + 1] !== undefined && !args[idx + 1].startsWith('--')) return args[idx + 1];
  const prefix = `${name}=`;
  const eq = args.find((a) => typeof a === 'string' && a.startsWith(prefix));
  return eq ? eq.slice(prefix.length) : undefined;
}

function ensureCliSymlink(cliCommand, binDir) {
  if (!cliCommand || cliCommand === 'total-recall' || !fs.existsSync(BIN_TARGET)) return null;
  try {
    fs.mkdirSync(binDir, { recursive: true });
    const linkPath = path.join(binDir, cliCommand);
    try {
      const stat = fs.lstatSync(linkPath);
      if (stat.isSymbolicLink()) fs.unlinkSync(linkPath);
      else return null;
    } catch { /* link does not exist yet */ }
    fs.symlinkSync(BIN_TARGET, linkPath);
    return linkPath;
  } catch {
    return null;
  }
}

export default async function run(args = []) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    return;
  }

  const json = args.includes('--json');
  const sub = args[0] && !args[0].startsWith('-') ? args[0] : 'status';
  const brainDir = resolveBrainDir();
  const vaultDir = path.join(brainDir, 'memory-vault');

  if (sub === 'status') {
    const resolved = readBrandIdentity(vaultDir);
    const cli = resolveCliBrand({ vaultDir });
    const out = {
      ok: true,
      brand: { ...resolved.brand, cliCommand: cli.cliCommand },
      override: resolved.override,
      fallback: resolved.fallback,
      ...(resolved.reason ? { reason: resolved.reason } : {}),
      vfsPath: BRAND_VFS_PATH,
      vaultDir,
    };
    if (json) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      console.log(`Active brand: ${out.brand.displayName} (id: ${out.brand.id}, cli: ${out.brand.cliCommand}, home: ${out.brand.homeName})`);
      console.log(`Domain: ${out.brand.domain || '(unset)'}`);
      console.log(`Source: ${out.override ? `SSSS override (${BRAND_VFS_PATH})` : 'canonical default'}`);
    }
    return;
  }

  if (sub === 'set') {
    const patch = {};
    const id = flag(args, '--id');
    const wordmark = flag(args, '--name') ?? flag(args, '--wordmark');
    const displayName = flag(args, '--display');
    const assistantName = flag(args, '--assistant');
    const homeName = flag(args, '--home');
    const cliCommand = flag(args, '--cli');
    const domain = flag(args, '--domain');
    const tagline = flag(args, '--tagline');

    if (id !== undefined) patch.id = id;
    if (wordmark !== undefined) patch.wordmark = wordmark;
    if (displayName !== undefined) patch.displayName = displayName;
    if (assistantName !== undefined) patch.assistantName = assistantName;
    if (homeName !== undefined) patch.homeName = homeName;
    if (cliCommand !== undefined) patch.cliCommand = cliCommand;
    if (domain !== undefined) patch.domain = domain;
    if (tagline !== undefined) patch.tagline = tagline;

    const saved = await writeBrandIdentity(vaultDir, patch, { actor: 'cli' });
    const binDir = flag(args, '--bin-dir') || path.join(os.homedir(), '.local', 'bin');
    const cliLinkPath = patch.cliCommand ? ensureCliSymlink(saved.brand.cliCommand, binDir) : null;
    const out = {
      ok: true,
      brand: saved.brand,
      override: saved.override,
      vfsPath: BRAND_VFS_PATH,
      ...(cliLinkPath ? { cliLinkPath } : {}),
    };
    if (json) console.log(JSON.stringify(out, null, 2));
    else console.log(`Brand updated to "${saved.brand.displayName}" (CLI: ${saved.brand.cliCommand}, home: ${saved.brand.homeName}).`);
    return;
  }

  if (sub === 'reset') {
    const cleared = await resetBrandIdentity(vaultDir, { actor: 'cli' });
    if (json) console.log(JSON.stringify({ ok: true, ...cleared, vfsPath: BRAND_VFS_PATH }, null, 2));
    else console.log(`Brand reset to canonical default ("${cleared.brand.displayName}", CLI: ${cleared.brand.cliCommand}).`);
    return;
  }

  console.error(`Unknown brand subcommand: ${sub}\n\n${USAGE}`);
  process.exitCode = 1;
}
