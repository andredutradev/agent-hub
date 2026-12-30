/** Pure logic of the tree view: who owns each folder on disk, the skills inside it and which agents use them. */
import type { AgentId, AgentInfo, CellState, PackageSkill, Skill, SkillCopy } from '../types';
import { normPath } from './matrix-data';

export type TreeSkill = { skill: Skill; copy: SkillCopy; label: string; state: CellState; usedBy: AgentId[] };
export type TreeFolder = { path: string; plugin?: string; mode: 'write' | 'read'; skills: TreeSkill[] };
export type TreeOwner = { owner: 'shared' | AgentId; count: number; folders: TreeFolder[] };

/** What this copy is on disk, whoever reads it. */
export function copyState(c: SkillCopy): CellState {
  if (c.root.plugin !== undefined) return 'plugin';
  if (c.isLink && c.realPath === null) return 'broken';
  if (c.external) return 'external';
  if (c.root.owner === 'shared') return 'shared';
  return c.isLink ? 'linked' : 'own';
}

/** Agents that load this copy: a folder also through links to it, a link only directly. Off, disabled and broken do not count. */
export function usedBy(skill: Skill, copy: SkillCopy, agents: AgentInfo[]): AgentId[] {
  if (copy.realPath === null) return [];
  const real = normPath(copy.realPath);
  return agents
    .filter((a) => {
      const cell = skill.cells[a.id];
      if (!cell || cell.states.every((s) => s === 'off' || s === 'disabled')) return false;
      if (copy.isLink) return cell.copyIds.includes(copy.id);
      return cell.copyIds.some((id) => {
        const c = skill.copies.find((x) => x.id === id);
        return c !== undefined && c.realPath !== null && normPath(c.realPath) === real;
      });
    })
    .map((a) => a.id);
}

/** Owner → folder → skill. With agents chosen: their folders and the shared one. Empty folders are left out. */
export function buildTree(skills: Skill[], agents: AgentInfo[], chosen: AgentId[]): TreeOwner[] {
  const folders = new Map<string, TreeFolder & { owner: string }>();
  for (const skill of skills) {
    for (const copy of skill.copies) {
      const { owner, path, plugin, mode } = copy.root;
      if (chosen.length && owner !== 'shared' && !chosen.includes(owner)) continue;
      const key = `${owner}\n${path}`;
      let f = folders.get(key);
      if (!f) folders.set(key, (f = { owner, path, mode, skills: [], ...(plugin === undefined ? {} : { plugin }) }));
      // "superpowers:brainstorming" sits in the plugin's own folder: the prefix would only repeat it
      const label = plugin === undefined ? skill.name : skill.name.slice(skill.name.indexOf(':') + 1);
      f.skills.push({ skill, copy, label, state: copyState(copy), usedBy: usedBy(skill, copy, agents) });
    }
  }
  const rank = (f: TreeFolder) => `${f.plugin === undefined ? 0 : 1}${f.plugin ?? ''}\n${f.path}`;
  return ['shared', ...agents.map((a) => a.id)].flatMap((owner) => {
    const own = [...folders.values()].filter((f) => f.owner === owner).sort((a, b) => rank(a).localeCompare(rank(b)));
    if (own.length === 0) return [];
    return [{ owner, count: own.reduce((n, f) => n + f.skills.length, 0), folders: own.map(({ owner: _, ...f }) => f) }];
  });
}

export type PackageFolder = { name: string; skills: PackageSkill[] };

/** Library skills by package, then those a playbook folder keeps for itself. */
export function packageTree(skills: PackageSkill[]): PackageFolder[] {
  const by = new Map<string, PackageFolder & { own: boolean }>();
  for (const s of skills) {
    const name = s.package ?? `playbooks/${s.playbook}`;
    let f = by.get(name);
    if (!f) by.set(name, (f = { name, own: s.package === null, skills: [] }));
    f.skills.push(s);
  }
  return [...by.values()].sort((a, b) => Number(a.own) - Number(b.own) || a.name.localeCompare(b.name)).map(({ own: _, ...f }) => f);
}
