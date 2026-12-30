import path from 'node:path';

/** Paths from normalized Edit/Write calls, including native multi-file patch payloads. */
export function skillWritePaths(call, payload) {
  if (call?.tool !== 'write') return [];
  const cwd = typeof call.cwd === 'string' && call.cwd ? call.cwd : process.cwd();
  const file = typeof call.path === 'string' && call.path ? [call.path] : [];
  const input = payload?.tool_input ?? payload?.toolInput;
  const patch = typeof input === 'string' ? input : input?.input ?? input?.patch ?? input?.command;
  if (typeof patch === 'string' && patch.startsWith('*** Begin Patch')) {
    for (const match of patch.matchAll(/^\*\*\* (?:Add File:|Update File:|Delete File:|Move to:) (.+?)\r?$/gm)) file.push(match[1]);
  }
  return [...new Set(file.map(target => path.resolve(cwd, target)))];
}

/** Ask the owner for a synchronous gate verdict before the native adapter emits its response. */
export async function skillWriteDecision(paths, projectRoot) {
  if (!paths.length) return null;
  const fix = 'present skill-manager --help';
  try {
    const { getPlugin } = await import('./plugin-loader.mjs');
    const plugin = getPlugin('skill-manager', projectRoot);
    if (!plugin?.manifest.runtime?.modules?.['write-guard']) {
      const skillTarget = paths.find(target => /(?:^|\/)SKILL\.md$/i.test(String(target || '').replace(/\\/g, '/')));
      if (skillTarget) {
        return {
          allow: false,
          message: `Direct edits to ${path.basename(skillTarget)} are blocked: Skill Manager's write-guard module is not declared or loaded. Use \`present skill-manager\` instead of editing SKILL.md directly.`,
          commands: { export: fix },
        };
      }
      return null;
    }
    const { loadPluginModule } = await import('./plugin-runtime.mjs');
    const { checkWrite } = await loadPluginModule('skill-manager', 'write-guard', { projectRoot });
    for (const target of paths) {
      const result = await checkWrite({ path: target });
      if (result?.allow === false) return result;
      if (result?.allow !== true) throw new Error('Skill Manager returned an invalid write decision');
    }
    return { allow: true };
  } catch (error) {
    return { allow: false, message: `Skill Manager could not check this write: ${error.message}`, commands: { export: fix } };
  }
}
