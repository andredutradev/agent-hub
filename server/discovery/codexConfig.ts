import { readFile } from 'node:fs/promises';
import { parse } from 'smol-toml';
import type { Ctx } from '../ctx.js';

type Table = Record<string, unknown>;

const isTable = (v: unknown): v is Table => typeof v === 'object' && v !== null && !Array.isArray(v);

export function codexPlugins(ctx: Ctx): { agent: string; config: string; cache: string; writable: boolean } | null {
  for (const a of ctx.config.agents) {
    if (a.plugins?.kind === 'codex') {
      return { agent: a.id, config: a.plugins.config, cache: a.plugins.cache, writable: a.writable };
    }
  }
  return null;
}

/** Parsed config.toml of the Codex agent; {} when missing, unreadable or invalid. */
export async function readCodexConfig(ctx: Ctx): Promise<Table> {
  const c = codexPlugins(ctx);
  if (!c) return {};
  try {
    return parse(await readFile(c.config, 'utf8')) as Table;
  } catch {
    return {};
  }
}

export function tableAt(cfg: Table, key: string): Table {
  const v = cfg[key];
  return isTable(v) ? v : {};
}

/** Absolute paths from [[skills.config]] entries with enabled = false. */
export async function readCodexDisabledSkills(ctx: Ctx): Promise<string[]> {
  const list = tableAt(await readCodexConfig(ctx), 'skills')['config'];
  if (!Array.isArray(list)) return [];
  return list
    .filter((e): e is Table => isTable(e) && e['enabled'] === false && typeof e['path'] === 'string')
    .map((e) => e['path'] as string);
}
