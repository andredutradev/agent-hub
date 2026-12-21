import { sep } from 'node:path';
import { watch } from 'chokidar';
import type { Ctx } from './ctx.js';

export const DEBOUNCE_MS = 300;

/** What the panel shows: skill roots, instruction files and the two config files. */
export function watchedPaths(ctx: Ctx): string[] {
  const out = new Set<string>([ctx.config.shared.skills, ctx.config.shared.instructions]);
  for (const a of ctx.config.agents) {
    for (const r of a.skillRoots) out.add(r.path);
    if (a.instructions) out.add(a.instructions);
    if (a.plugins?.kind === 'claude') out.add(a.plugins.settings);
    if (a.plugins?.kind === 'codex') out.add(a.plugins.config);
  }
  return [...out];
}

/**
 * Calls `onChange` (debounced) when anything the inventory depends on changes. Never follows links and never
 * descends deep (big folders inside skills must not cost a watch each); the app's own folder is ignored.
 */
export function startWatcher(ctx: Ctx, onChange: () => void): { close(): Promise<void> } {
  const hub = ctx.hubDir;
  let timer: NodeJS.Timeout | undefined;
  const watcher = watch(watchedPaths(ctx), {
    followSymlinks: false,
    depth: 2,
    ignoreInitial: true,
    ignored: (p: string) => p === hub || p.startsWith(hub + sep),
  });
  watcher.on('all', () => {
    clearTimeout(timer);
    timer = setTimeout(onChange, DEBOUNCE_MS);
  });
  watcher.on('error', () => {
    /* a root that vanished or is unreadable: the next scan shows it */
  });
  return {
    async close() {
      clearTimeout(timer);
      await watcher.close();
    },
  };
}
