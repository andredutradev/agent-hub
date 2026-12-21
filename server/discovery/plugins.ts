import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Ctx } from '../ctx.js';
import { maskSecrets } from '../security/redact.js';
import { PathPolicy } from '../security/paths.js';
import { codexPlugins, readCodexConfig, tableAt } from './codexConfig.js';
import { buildCopy } from './scan.js';
import type { McpInfo, PluginInfo, SkillCopy } from './types.js';

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

async function readJson(path: string): Promise<Json> {
  try {
    const v: unknown = JSON.parse(await readFile(path, 'utf8'));
    return isObj(v) ? v : {};
  } catch {
    return {};
  }
}

async function skillDirs(installPath: string | undefined): Promise<string[]> {
  if (!installPath) return [];
  const root = join(installPath, 'skills');
  let names: string[];
  try {
    names = await readdir(root);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const n of names.sort()) {
    if (n.startsWith('.')) continue;
    try {
      if ((await stat(join(root, n, 'SKILL.md'))).isFile()) out.push(n);
    } catch {
      // no SKILL.md
    }
  }
  return out;
}

async function withCount(p: Omit<PluginInfo, 'skillCount'>): Promise<PluginInfo> {
  return { ...p, skillCount: (await skillDirs(p.installPath)).length };
}

export async function readClaudePlugins(ctx: Ctx): Promise<PluginInfo[]> {
  const agent = ctx.config.agents.find((a) => a.plugins?.kind === 'claude');
  if (!agent || agent.plugins?.kind !== 'claude') return [];
  const enabledMap = tableOf(await readJson(agent.plugins.settings), 'enabledPlugins');
  const installed = tableOf(await readJson(agent.plugins.installed), 'plugins');
  const ids = [...new Set([...Object.keys(enabledMap), ...Object.keys(installed)])].sort();
  const out: PluginInfo[] = [];
  for (const id of ids) {
    const first = Array.isArray(installed[id]) ? (installed[id] as unknown[])[0] : undefined;
    const entry = isObj(first) ? first : {};
    out.push(
      await withCount({
        agent: agent.id,
        id,
        enabled: enabledMap[id] === true,
        ...(typeof entry['version'] === 'string' ? { version: entry['version'] } : {}),
        ...(typeof entry['installPath'] === 'string' ? { installPath: entry['installPath'] } : {}),
        togglable: agent.writable,
      }),
    );
  }
  return out;
}

function tableOf(o: Json, key: string): Json {
  const v = o[key];
  return isObj(v) ? v : {};
}

async function latestVersionDir(dir: string): Promise<{ path: string; version: string } | null> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return null;
  }
  let best: { path: string; version: string; mtime: number } | null = null;
  for (const n of names) {
    if (n.startsWith('.')) continue;
    try {
      const st = await stat(join(dir, n));
      if (st.isDirectory() && (!best || st.mtimeMs > best.mtime)) best = { path: join(dir, n), version: n, mtime: st.mtimeMs };
    } catch {
      // vanished
    }
  }
  return best ? { path: best.path, version: best.version } : null;
}

export async function readCodexPlugins(ctx: Ctx): Promise<PluginInfo[]> {
  const c = codexPlugins(ctx);
  if (!c) return [];
  const table = tableAt(await readCodexConfig(ctx), 'plugins');
  const out: PluginInfo[] = [];
  for (const id of Object.keys(table).sort()) {
    const [name, mkt] = id.split('@');
    const entry = table[id];
    const latest = name && mkt ? await latestVersionDir(join(c.cache, mkt, name)) : null;
    out.push(
      await withCount({
        agent: c.agent,
        id,
        enabled: isObj(entry) && entry['enabled'] === true,
        ...(latest ? { version: latest.version, installPath: latest.path } : {}),
        togglable: c.writable,
      }),
    );
  }
  return out;
}

export async function pluginSkillCopies(ctx: Ctx, plugins: PluginInfo[]): Promise<SkillCopy[]> {
  const policy = new PathPolicy(ctx);
  const out: SkillCopy[] = [];
  for (const p of plugins) {
    if (!p.enabled || !p.installPath) continue;
    const root = { owner: p.agent, mode: 'read' as const, path: join(p.installPath, 'skills'), plugin: p.id };
    const pluginName = p.id.split('@')[0]!;
    for (const dir of await skillDirs(p.installPath)) {
      const copy = await buildCopy(join(root.path, dir), `${pluginName}:${dir}`, root, policy);
      if (!copy) continue;
      // the plugin cache is its own root, so only links leaving it count as external
      if (!copy.isLink) copy.external = false;
      out.push(copy);
    }
  }
  return out;
}

function commandOf(v: unknown): string | undefined {
  if (!isObj(v) || typeof v['command'] !== 'string') return undefined;
  const args = Array.isArray(v['args']) ? v['args'].filter((a): a is string => typeof a === 'string') : [];
  return maskSecrets([v['command'], ...args].join(' '));
}

export async function readMcpServers(ctx: Ctx): Promise<McpInfo[]> {
  const out: McpInfo[] = [];
  const claude = ctx.config.agents.find((a) => a.plugins?.kind === 'claude');
  if (claude) {
    const servers = tableOf(await readJson(join(ctx.home, '.claude.json')), 'mcpServers');
    for (const name of Object.keys(servers).sort()) {
      const command = commandOf(servers[name]);
      out.push({ agent: claude.id, name, ...(command !== undefined ? { command } : {}) });
    }
  }
  const codex = codexPlugins(ctx);
  if (codex) {
    const servers = tableAt(await readCodexConfig(ctx), 'mcp_servers');
    for (const name of Object.keys(servers).sort()) {
      const command = commandOf(servers[name]);
      out.push({ agent: codex.agent, name, ...(command !== undefined ? { command } : {}) });
    }
  }
  return out;
}

export { readCodexDisabledSkills } from './codexConfig.js';
