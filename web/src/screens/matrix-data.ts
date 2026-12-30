/**
 * Pure logic of the Skills matrix: which cell toggles and how, where a skill comes from, filtering, grouping and
 * the requests a batch sends. No React here, so it is tested on its own.
 */
import { resolvePosix } from '../preview';
import { STATE_ORDER } from '../states';
import type { AgentId, AgentInfo, Cell, CellState, OpRequest, PackageSkill, Skill, SkillCopy } from '../types';

export type Origin = 'shared' | 'own' | 'external' | 'plugin';
export const ORIGIN_ORDER: Origin[] = ['shared', 'own', 'external', 'plugin'];
/** What the origin filter offers: the agent folders' origins, and the library of packages kept outside them. */
export type OriginFilter = Origin | 'packages';
export const ORIGIN_FILTERS: OriginFilter[] = [...ORIGIN_ORDER, 'packages'];
export const ORIGIN_META: Record<OriginFilter, { label: string; group: string }> = {
  shared: { label: 'Compartilhada', group: 'Compartilhadas' },
  own: { label: 'Própria', group: 'Próprias' },
  external: { label: 'Externa', group: 'Externas' },
  plugin: { label: 'De plugin', group: 'De plugins' },
  packages: { label: 'Pacotes', group: 'Pacotes' },
};

export type CellAction = 'activate' | 'deactivate';

/** States the matrix never toggles: their actions live in the skill's detail panel. */
const FIXED: CellState[] = ['own', 'variant', 'plugin', 'external', 'broken', 'duplicate'];

/** The skill has a folder (or link) in ~/.agents/skills that an agent can be linked to. */
export const hasSharedCopy = (skill: Skill) => skill.copies.some((c) => c.root.owner === 'shared' && c.root.plugin === undefined);

/**
 * What the cell's switch does (R22). linked/shared → deactivate; disabled → activate; off → activate only when the
 * skill has a shared copy (otherwise the server could only refuse: badge only). Anything else (own, variant,
 * plugin, external, broken, duplicate) has no switch. Only when the agent and the cell are writable.
 */
export function cellAction(cell: Cell | undefined, agent: AgentInfo, hasShared: boolean): CellAction | null {
  if (!cell || !agent.writable || !cell.writable) return null;
  const s = cell.states;
  if (s.some((x) => FIXED.includes(x))) return null;
  if (s.includes('linked') || s.includes('shared')) return 'deactivate';
  if (s.includes('disabled')) return 'activate';
  if (s.includes('off') && hasShared) return 'activate';
  return null;
}

/** Plugin when every copy comes from a plugin; external when a copy points outside the agent folders; shared when it lives in ~/.agents/skills. */
export function skillOrigin(skill: Skill): Origin {
  if (skill.copies.length > 0 && skill.copies.every((c) => c.root.plugin !== undefined)) return 'plugin';
  const own = skill.copies.filter((c) => c.root.plugin === undefined);
  if (own.some((c) => c.external)) return 'external';
  if (own.some((c) => c.root.owner === 'shared')) return 'shared';
  return 'own';
}

export type SkillsView = 'table' | 'tree';
const VIEW_KEY = 'agent-hub.skills-view';

export function loadView(storage?: Pick<Storage, 'getItem'>): SkillsView {
  try {
    return (storage ?? localStorage).getItem(VIEW_KEY) === 'tree' ? 'tree' : 'table';
  } catch {
    return 'table';
  }
}

export function saveView(v: SkillsView, storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? localStorage).setItem(VIEW_KEY, v);
  } catch {
    /* storage blocked: the view just won't be remembered */
  }
}

/** `agents` empty means every agent. */
export type MatrixFilter = { query: string; agents: AgentId[]; states: CellState[]; origins: OriginFilter[] };
export const EMPTY_FILTER: MatrixFilter = { query: '', agents: [], states: [], origins: [] };

const FILTER_KEY = 'agent-hub.skills-filter';

const known = <T,>(v: unknown, valid: readonly T[]): T[] => (Array.isArray(v) ? valid.filter((x) => v.includes(x)) : []);

/** The filter saved in this browser (localStorage). The search text is not kept; unknown values are dropped. */
export function loadFilter(agentIds: readonly AgentId[], storage?: Pick<Storage, 'getItem'>): MatrixFilter {
  try {
    const v = JSON.parse((storage ?? localStorage).getItem(FILTER_KEY) ?? 'null') as Partial<Record<keyof MatrixFilter, unknown>> | null;
    return {
      query: '',
      agents: known(v?.agents, agentIds),
      states: known(v?.states, STATE_ORDER),
      origins: known(v?.origins, ORIGIN_FILTERS),
    };
  } catch {
    return EMPTY_FILTER;
  }
}

export function saveFilter({ agents, states, origins }: MatrixFilter, storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? localStorage).setItem(FILTER_KEY, JSON.stringify({ agents, states, origins }));
  } catch {
    /* storage blocked: the filter just won't be remembered */
  }
}

/** lower case, no accents, single spaces */
export const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** What the search looks at: the name and every copy's description, folded once per skill. */
const haystacks = new WeakMap<Skill, string>();
function haystack(skill: Skill): string {
  let h = haystacks.get(skill);
  if (h === undefined) {
    h = fold([skill.name, ...skill.copies.map((c) => c.frontmatter.description ?? '')].join(' \n '));
    haystacks.set(skill, h);
  }
  return h;
}

/** The skill's cells in the chosen agents, or in every agent when none is chosen. */
export const cellsOf = (skill: Skill, agents: AgentId[]): (Cell | undefined)[] =>
  agents.length ? agents.map((a) => skill.cells[a]) : Object.values(skill.cells);

/** One of the chosen agents sees the skill, or could: a shared copy can be turned on. */
export const concernsAgents = (skill: Skill, agents: AgentId[]): boolean =>
  agents.length === 0 || hasSharedCopy(skill) || cellsOf(skill, agents).some((c) => c?.states.some((st) => st !== 'off'));

/**
 * Search (name and description), agents, state (in one of the chosen agents, or in any agent), origin. Empty parts
 * match all. A state filter decides alone which rows concern the agents, so "Inativa" can list what they don't see.
 * Keeps the order it was given.
 */
export function filterSkills(skills: Skill[], f: MatrixFilter): Skill[] {
  const q = fold(f.query);
  const terms = q ? q.split(' ') : [];
  return skills.filter((s) => {
    if (f.origins.length && !f.origins.includes(skillOrigin(s))) return false;
    if (f.states.length) {
      if (!cellsOf(s, f.agents).some((c) => c?.states.some((st) => f.states.includes(st)))) return false;
    } else if (!concernsAgents(s, f.agents)) return false;
    if (terms.length) {
      const h = haystack(s);
      if (!terms.every((t) => h.includes(t))) return false;
    }
    return true;
  });
}

/**
 * Library skills for the same filter. A state filter leaves them out: states describe the agents' folders, and a
 * package skill in use already shows there as "Externa".
 */
export function filterPackages(skills: PackageSkill[], f: MatrixFilter): PackageSkill[] {
  if (f.states.length || (f.origins.length && !f.origins.includes('packages'))) return [];
  const q = fold(f.query);
  if (!q) return skills;
  const terms = q.split(' ');
  return skills.filter((s) => {
    const h = fold([s.name, s.description ?? '', s.package ?? s.playbook ?? ''].join(' \n '));
    return terms.every((t) => h.includes(t));
  });
}

export type OriginGroup = { origin: Origin; skills: Skill[] };

export function groupByOrigin(skills: Skill[]): OriginGroup[] {
  const by = new Map<Origin, Skill[]>(ORIGIN_ORDER.map((o) => [o, []]));
  for (const s of skills) by.get(skillOrigin(s))!.push(s);
  return ORIGIN_ORDER.filter((o) => by.get(o)!.length > 0).map((origin) => ({ origin, skills: by.get(origin)! }));
}

const ownerWritable = (c: SkillCopy, agents: AgentInfo[]) =>
  c.root.owner === 'shared' || agents.some((a) => a.id === c.root.owner && a.writable);

/** Path comparison of the server (planLinks `samePath`): NFC and lower case, since macOS volumes ignore both. */
export const normPath = (p: string) => p.normalize('NFC').toLowerCase();
const samePath = (a: string | null, b: string | null) => a !== null && b !== null && normPath(a) === normPath(b);

/** Same rule as the server: a link depends on a folder it resolves to, or on the link it points at. */
function dependsOn(c: SkillCopy, t: SkillCopy): boolean {
  if (!c.isLink || c.id === t.id) return false;
  if (!t.isLink) return samePath(c.realPath, t.realPath);
  if (c.linkTarget === undefined) return false;
  const dir = c.path.slice(0, c.path.lastIndexOf('/')) || '/';
  return samePath(resolvePosix(dir, c.linkTarget), t.path);
}

/**
 * Copies "Remover" sends to the trash for a whole skill: every copy in a writable folder, except links that
 * depend on another of them (the server unlinks those along with their target in the same operation).
 */
export function removeTargets(skill: Skill, agents: AgentInfo[]): string[] {
  const cands = skill.copies.filter((c) => c.root.plugin === undefined && c.root.mode === 'write' && ownerWritable(c, agents));
  return cands.filter((c) => !cands.some((t) => dependsOn(c, t))).map((c) => c.id);
}

export type BatchKind = 'activate' | 'deactivate' | 'remove';

/** One requests[] for the whole selection (one plan, one undo). Rows the action does not apply to are `skipped`. */
export function batchRequests(
  kind: BatchKind,
  skills: Skill[],
  agentId: AgentId | null,
  agents: AgentInfo[],
): { requests: OpRequest[]; skipped: string[] } {
  const requests: OpRequest[] = [];
  const skipped: string[] = [];
  const agent = agents.find((a) => a.id === agentId);
  for (const s of skills) {
    if (kind === 'remove') {
      const ids = removeTargets(s, agents);
      if (ids.length === 0) skipped.push(s.name);
      for (const copyId of ids) requests.push({ op: 'remove', copyId });
    } else if (agent && cellAction(s.cells[agent.id], agent, hasSharedCopy(s)) === kind) {
      requests.push({ op: kind, skill: s.name, agent: agent.id });
    } else {
      skipped.push(s.name);
    }
  }
  return { requests, skipped };
}
