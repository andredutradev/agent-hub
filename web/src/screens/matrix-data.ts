/**
 * Pure logic of the Skills matrix: which cell toggles and how, where a skill comes from, filtering, grouping and
 * the requests a batch sends. No React here, so it is tested on its own.
 */
import { resolvePosix } from '../preview';
import type { AgentId, AgentInfo, Cell, CellState, OpRequest, Skill, SkillCopy } from '../types';

export type Origin = 'shared' | 'own' | 'external' | 'plugin';
export const ORIGIN_ORDER: Origin[] = ['shared', 'own', 'external', 'plugin'];
export const ORIGIN_META: Record<Origin, { label: string; group: string }> = {
  shared: { label: 'Compartilhada', group: 'Compartilhadas' },
  own: { label: 'Própria', group: 'Próprias' },
  external: { label: 'Externa', group: 'Externas' },
  plugin: { label: 'De plugin', group: 'De plugins' },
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

export type MatrixFilter = { query: string; agent: AgentId | null; states: CellState[]; origins: Origin[] };
export const EMPTY_FILTER: MatrixFilter = { query: '', agent: null, states: [], origins: [] };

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

/**
 * Search (name and description), state (in the chosen agent, or in any agent), origin. Empty parts match all.
 * Keeps the order it was given.
 */
export function filterSkills(skills: Skill[], f: MatrixFilter): Skill[] {
  const q = fold(f.query);
  const terms = q ? q.split(' ') : [];
  return skills.filter((s) => {
    if (f.origins.length && !f.origins.includes(skillOrigin(s))) return false;
    if (f.states.length) {
      const cells = f.agent ? [s.cells[f.agent]] : Object.values(s.cells);
      if (!cells.some((c) => c?.states.some((st) => f.states.includes(st)))) return false;
    }
    if (terms.length) {
      const h = haystack(s);
      if (!terms.every((t) => h.includes(t))) return false;
    }
    return true;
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
