import { lstat, readFile, realpath } from 'node:fs/promises';
import type { Ctx } from '../ctx.js';
import { hashFile } from './hash.js';
import { scanRoots } from './scan.js';
import {
  pluginSkillCopies,
  readClaudePlugins,
  readCodexDisabledSkills,
  readCodexPlugins,
  readMcpServers,
} from './plugins.js';
import type {
  AgentInfo,
  Cell,
  CellState,
  InstructionsInfo,
  Inventory,
  Skill,
  SkillCopy,
} from './types.js';

const norm = (p: string) => p.normalize('NFC').toLowerCase();

async function exists(p: string): Promise<boolean> {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
}

async function realOrNull(p: string): Promise<string | null> {
  try {
    return await realpath(p);
  } catch {
    return null;
  }
}

async function disabledSet(ctx: Ctx): Promise<Set<string>> {
  const out = new Set<string>();
  for (const p of await readCodexDisabledSkills(ctx)) {
    out.add(norm((await realOrNull(p)) ?? p));
  }
  return out;
}

async function lockNames(ctx: Ctx): Promise<Set<string>> {
  try {
    const v: unknown = JSON.parse(await readFile(ctx.config.shared.lock, 'utf8'));
    const skills = typeof v === 'object' && v !== null ? (v as Record<string, unknown>)['skills'] : undefined;
    if (typeof skills === 'object' && skills !== null && !Array.isArray(skills)) return new Set(Object.keys(skills));
  } catch {
    // missing or invalid
  }
  return new Set();
}

export async function instructionsInfo(ctx: Ctx): Promise<InstructionsInfo> {
  const path = ctx.config.shared.instructions;
  const realPath = await realOrNull(path);
  let hash: string | null = null;
  if (realPath) {
    try {
      hash = await hashFile(realPath);
    } catch {
      hash = null;
    }
  }
  const perAgent: InstructionsInfo['perAgent'] = {};
  for (const a of ctx.config.agents) {
    if (!a.instructions) continue;
    let isLink = false;
    let ex = false;
    try {
      isLink = (await lstat(a.instructions)).isSymbolicLink();
      ex = true;
    } catch {
      // missing
    }
    const real = isLink ? await realOrNull(a.instructions) : null;
    perAgent[a.id] = { path: a.instructions, exists: ex, isLinkToShared: isLink && realPath !== null && real === realPath };
  }
  return { path, realPath, hash, perAgent };
}

function differs(a: SkillCopy, b: SkillCopy): boolean {
  return typeof a.hash === 'string' && typeof b.hash === 'string' && a.hash !== 'too-large' && b.hash !== 'too-large' && a.hash !== b.hash;
}

export async function buildInventory(ctx: Ctx): Promise<Inventory> {
  const plugins = [...(await readClaudePlugins(ctx)), ...(await readCodexPlugins(ctx))];
  const copies = [...(await scanRoots(ctx)), ...(await pluginSkillCopies(ctx, plugins))];
  const disabled = await disabledSet(ctx);
  const locked = await lockNames(ctx);

  const byName = new Map<string, SkillCopy[]>();
  for (const c of copies) {
    const list = byName.get(c.name) ?? [];
    list.push(c);
    byName.set(c.name, list);
  }

  const skills: Skill[] = [];
  for (const name of [...byName.keys()].sort()) {
    const group = byName.get(name)!;
    const cells: Record<string, Cell> = {};
    for (const agent of ctx.config.agents) {
      const codex = agent.plugins?.kind === 'codex';
      const visible: SkillCopy[] = [];
      const disabledCopies: SkillCopy[] = [];
      for (const c of group) {
        const own = c.root.owner === agent.id;
        const sharedDirect = c.root.owner === 'shared' && agent.readsShared === 'direct';
        if (!own && !sharedDirect) continue;
        if (codex && c.realPath !== null && disabled.has(norm(`${c.realPath}/SKILL.md`))) {
          disabledCopies.push(c);
        } else visible.push(c);
      }
      const states: CellState[] = [];
      const add = (s: CellState) => {
        if (!states.includes(s)) states.push(s);
      };
      for (const c of visible) {
        if (c.root.plugin) add('plugin');
        else if (c.root.owner === 'shared') add(c.external ? 'external' : 'shared');
        else if (c.isLink) add(c.realPath === null ? 'broken' : c.external ? 'external' : 'linked');
        else {
          add('own');
          if (group.some((o) => o !== c && !o.root.plugin && differs(c, o))) add('variant');
        }
      }
      const reals = new Set(visible.map((c) => c.realPath).filter((r): r is string => r !== null));
      if (reals.size >= 2) add('duplicate');
      if (disabledCopies.length > 0) add('disabled');
      if (states.length === 0) add('off');
      const all = [...visible, ...disabledCopies];
      const writable = agent.writable && !(all.length > 0 && all.every((c) => c.root.plugin !== undefined || c.root.mode === 'read'));
      cells[agent.id] = { states, copyIds: all.map((c) => c.id), writable };
    }
    skills.push({ name, copies: group, cells, lockTracked: locked.has(name) });
  }

  const agents: AgentInfo[] = [];
  for (const a of ctx.config.agents) {
    const probes = [...a.skillRoots.map((r) => r.path), ...(a.instructions ? [a.instructions] : []), ...(a.detect ? [a.detect] : [])];
    let present = false;
    for (const p of probes) {
      if (await exists(p)) {
        present = true;
        break;
      }
    }
    agents.push({ id: a.id, name: a.name, color: a.color, writable: a.writable, present });
  }

  return {
    agents,
    skills,
    plugins,
    mcp: await readMcpServers(ctx),
    instructions: await instructionsInfo(ctx),
    generatedAt: ctx.now().toISOString(),
    home: ctx.home,
  };
}
