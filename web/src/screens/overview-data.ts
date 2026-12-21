import type { SeverityCount } from '../status';
import type { AgentInfo, CellState, HealthIssue, Inventory } from '../types';

export type InstructionsStatus = 'shared' | 'own' | 'missing' | 'none';
export type { SeverityCount };

export type AgentSummary = {
  agent: AgentInfo;
  /** Skills the agent sees (any state but off/disabled). */
  visible: number;
  /** Skills per state; a skill with two states (own + variant) counts in both. */
  byState: Record<CellState, number>;
  plugins: { active: number; total: number };
  instructions: InstructionsStatus;
  alerts: SeverityCount;
};

const emptyStates = (): Record<CellState, number> => ({
  shared: 0,
  linked: 0,
  own: 0,
  variant: 0,
  plugin: 0,
  external: 0,
  broken: 0,
  duplicate: 0,
  disabled: 0,
  off: 0,
});

const dirOf = (p: string) => p.slice(0, Math.max(p.lastIndexOf('/'), 0));
const within = (p: string, dir: string) => dir !== '' && (p === dir || p.startsWith(dir + '/'));

/**
 * Folders that belong to each agent, learned from the inventory: its skill roots, the folder of its
 * instructions file and its plugins. A folder that also holds the shared instructions (e.g. the home itself)
 * is too broad and is left out.
 */
function agentFolders(inv: Inventory): Map<string, string[]> {
  const shared = dirOf(inv.instructions.path);
  const out = new Map<string, Set<string>>(inv.agents.map((a) => [a.id, new Set<string>()]));
  const add = (agent: string, dir: string | undefined) => {
    if (!dir || within(shared, dir)) return;
    out.get(agent)?.add(dir);
  };
  for (const s of inv.skills) for (const c of s.copies) if (c.root.owner !== 'shared') add(c.root.owner, c.root.path);
  for (const [agent, info] of Object.entries(inv.instructions.perAgent)) add(agent, dirOf(info.path));
  for (const p of inv.plugins) if (p.installPath) add(p.agent, p.installPath);
  return new Map([...out].map(([k, v]) => [k, [...v]]));
}

/**
 * One summary per agent for the overview. Health issues carry no agent: an issue counts for the agent whose
 * folders hold one of its paths; issues in shared folders go to `unassigned`.
 */
export function summarizeAgents(inv: Inventory, issues: HealthIssue[]): { agents: AgentSummary[]; unassigned: HealthIssue[] } {
  const folders = agentFolders(inv);
  const assigned = new Set<string>();
  const agents = inv.agents.map((agent): AgentSummary => {
    const byState = emptyStates();
    let visible = 0;
    for (const s of inv.skills) {
      const states = s.cells[agent.id]?.states ?? ['off'];
      for (const st of states) byState[st] += 1;
      if (states.some((st) => st !== 'off' && st !== 'disabled')) visible += 1;
    }
    const mine = inv.plugins.filter((p) => p.agent === agent.id);
    const instr = inv.instructions.perAgent[agent.id];
    const instructions: InstructionsStatus = !instr ? 'none' : !instr.exists ? 'missing' : instr.isLinkToShared ? 'shared' : 'own';
    const dirs = folders.get(agent.id) ?? [];
    const alerts: SeverityCount = { error: 0, warn: 0, info: 0 };
    for (const i of issues) {
      if (i.paths.some((p) => dirs.some((d) => within(p, d)))) {
        alerts[i.severity] += 1;
        assigned.add(i.id);
      }
    }
    return { agent, visible, byState, plugins: { active: mine.filter((p) => p.enabled).length, total: mine.length }, instructions, alerts };
  });
  return { agents, unassigned: issues.filter((i) => !assigned.has(i.id)) };
}
