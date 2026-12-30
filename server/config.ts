import { readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * `bucketed`: the root holds bucket folders, each marked by a sibling `.bucket-<folder>` file, with the skills one
 * level down (Claude's ~/.claude/skills/synced/<uuid>_<uuid>/<skill>). Only for read roots.
 */
export type SkillRootConfig = { path: string; mode: 'write' | 'read'; exclude?: string[]; bucketed?: boolean };
export type PluginsConfig =
  | { kind: 'claude'; settings: string; installed: string; cache: string }
  | { kind: 'codex'; config: string; cache: string };
export type AgentConfig = {
  id: string;
  name: string;
  color: string;
  writable: boolean;
  readsShared: 'direct' | 'links' | 'none';
  skillRoots: SkillRootConfig[];
  instructions?: string;
  detect?: string;
  plugins?: PluginsConfig;
};
export type AgentsConfig = {
  hubDir: string;
  shared: { skills: string; instructions: string; lock: string; marketplace: string };
  /** Library of skill packages kept out of the agents' folders. Only `playbooks` (inside `root`) is ever written. */
  packages?: { root: string; playbooks: string };
  agents: AgentConfig[];
};

function expand(p: string, home: string): string {
  if (p === '~') return home;
  if (p.startsWith('~/')) return join(home, p.slice(2));
  return p;
}

function insideHome(p: string, home: string): boolean {
  const rel = relative(resolve(home), resolve(p));
  return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
}

function requireInside(p: string, home: string, what: string): void {
  if (!insideHome(p, home)) throw new Error(`${what} outside home: ${p}`);
}

export function loadAgentsConfig(home: string, file: string): AgentsConfig {
  const raw = JSON.parse(readFileSync(file, 'utf8')) as AgentsConfig;
  const x = (p: string) => expand(p, home);

  const hubDir = x(raw.hubDir);
  requireInside(hubDir, home, 'hubDir');
  const shared = {
    skills: x(raw.shared.skills),
    instructions: x(raw.shared.instructions),
    lock: x(raw.shared.lock),
    marketplace: x(raw.shared.marketplace),
  };
  for (const [k, v] of Object.entries(shared)) requireInside(v, home, `shared.${k}`);

  let packages: AgentsConfig['packages'];
  if (raw.packages) {
    packages = { root: x(raw.packages.root), playbooks: x(raw.packages.playbooks) };
    requireInside(packages.root, home, 'packages.root');
    const rel = relative(resolve(packages.root), resolve(packages.playbooks));
    if (rel === '' || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
      throw new Error(`packages.playbooks must be inside packages.root: ${packages.playbooks}`);
    }
  }

  const seen = new Set<string>();
  const agents = raw.agents.map((a): AgentConfig => {
    if (seen.has(a.id)) throw new Error(`duplicate agent id: ${a.id}`);
    seen.add(a.id);
    const skillRoots = a.skillRoots.map((r) => {
      const path = x(r.path);
      if (r.mode === 'write') requireInside(path, home, `write root of ${a.id}`);
      if (r.bucketed && r.mode !== 'read') throw new Error(`bucketed root must be read-only: ${a.id}`);
      return { ...r, path };
    });
    const out: AgentConfig = { ...a, skillRoots };
    if (a.instructions) out.instructions = x(a.instructions);
    if (a.detect) out.detect = x(a.detect);
    if (a.plugins) {
      out.plugins =
        a.plugins.kind === 'claude'
          ? { kind: 'claude', settings: x(a.plugins.settings), installed: x(a.plugins.installed), cache: x(a.plugins.cache) }
          : { kind: 'codex', config: x(a.plugins.config), cache: x(a.plugins.cache) };
    }
    return out;
  });

  return { hubDir, shared, ...(packages ? { packages } : {}), agents };
}
