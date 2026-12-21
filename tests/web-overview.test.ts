import { describe, expect, it } from 'vitest';
import type { HealthIssue, Inventory, SkillCopy } from '../server/discovery/types.js';
import { agentIdentity } from '../web/src/agents.js';
import { summarizeAgents } from '../web/src/screens/overview-data.js';

const H = '/h';
const copy = (id: string, name: string, owner: string, rootPath: string, extra: Partial<SkillCopy> = {}): SkillCopy => ({
  id,
  name,
  path: `${rootPath}/${name}`,
  isLink: false,
  realPath: `${rootPath}/${name}`,
  root: { owner, mode: 'write', path: rootPath },
  frontmatter: { errors: [] },
  hash: 'x',
  external: false,
  ...extra,
});

const inv: Inventory = {
  agents: [
    { id: 'claude', name: 'Claude Code', color: '#d97757', writable: true, present: true },
    { id: 'codex', name: 'Codex', color: '#10a37f', writable: true, present: true },
    { id: 'copilot', name: 'GitHub Copilot', color: '#8957e5', writable: false, present: false },
  ],
  skills: [
    {
      name: 'a',
      copies: [copy('000000000001', 'a', 'shared', `${H}/.agents/skills`)],
      cells: {
        claude: { states: ['linked'], copyIds: [], writable: true },
        codex: { states: ['shared'], copyIds: [], writable: true },
        copilot: { states: ['off'], copyIds: [], writable: false },
      },
      lockTracked: false,
    },
    {
      name: 'b',
      copies: [copy('000000000002', 'b', 'claude', `${H}/.claude/skills`), copy('000000000003', 'b', 'codex', `${H}/.codex/skills`)],
      cells: {
        claude: { states: ['own', 'variant'], copyIds: [], writable: true },
        codex: { states: ['own', 'variant', 'disabled'], copyIds: [], writable: true },
        copilot: { states: ['off'], copyIds: [], writable: false },
      },
      lockTracked: false,
    },
    {
      name: 'c',
      copies: [],
      cells: {
        claude: { states: ['off'], copyIds: [], writable: true },
        codex: { states: ['disabled'], copyIds: [], writable: true },
        copilot: { states: ['off'], copyIds: [], writable: false },
      },
      lockTracked: false,
    },
  ],
  plugins: [
    { agent: 'claude', id: 'p1', enabled: true, skillCount: 2, togglable: true },
    { agent: 'claude', id: 'p2', enabled: false, skillCount: 1, togglable: true },
    { agent: 'codex', id: 'p3', enabled: true, skillCount: 0, togglable: true },
  ],
  mcp: [],
  instructions: {
    path: `${H}/.agents/AGENTS.md`,
    realPath: `${H}/.agents/AGENTS.md`,
    hash: 'h',
    perAgent: {
      claude: { path: `${H}/.claude/CLAUDE.md`, isLinkToShared: true, exists: true },
      codex: { path: `${H}/.codex/AGENTS.md`, isLinkToShared: false, exists: true },
    },
  },
  generatedAt: '2026-12-21T00:00:00.000Z',
  home: H,
};

const issue = (id: string, severity: HealthIssue['severity'], paths: string[]): HealthIssue => ({
  id,
  kind: 'broken-link',
  severity,
  title: id,
  detail: '',
  paths,
  fixable: false,
});

describe('summarizeAgents', () => {
  const issues = [
    issue('i1', 'error', [`${H}/.claude/skills/x`]),
    issue('i2', 'warn', [`${H}/.claude/settings.json`]),
    issue('i3', 'warn', [`${H}/.codex/AGENTS.md`]),
    issue('i4', 'info', [`${H}/.agents/skills/z`]),
  ];
  const { agents, unassigned } = summarizeAgents(inv, issues);
  const by = (id: string) => agents.find((a) => a.agent.id === id)!;

  it('counts skills per state and visible skills (any state but off/disabled)', () => {
    expect(by('claude').byState).toMatchObject({ linked: 1, own: 1, variant: 1, off: 1 });
    expect(by('claude').visible).toBe(2);
    expect(by('codex').byState).toMatchObject({ shared: 1, own: 1, variant: 1, disabled: 2 });
    expect(by('codex').visible).toBe(2);
    expect(by('copilot').visible).toBe(0);
  });

  it('counts active plugins over installed', () => {
    expect(by('claude').plugins).toEqual({ active: 1, total: 2 });
    expect(by('codex').plugins).toEqual({ active: 1, total: 1 });
    expect(by('copilot').plugins).toEqual({ active: 0, total: 0 });
  });

  it('classifies instructions', () => {
    expect(by('claude').instructions).toBe('shared');
    expect(by('codex').instructions).toBe('own');
    expect(by('copilot').instructions).toBe('none');
  });

  it('assigns health issues to the agent whose folders hold the paths; the rest are unassigned', () => {
    expect(by('claude').alerts).toEqual({ error: 1, warn: 1, info: 0 });
    expect(by('codex').alerts).toEqual({ error: 0, warn: 1, info: 0 });
    expect(unassigned.map((i) => i.id)).toEqual(['i4']);
  });
});

describe('agentIdentity', () => {
  it('has own color and icon for the known agents and a neutral fallback', () => {
    const ids = ['claude', 'codex', 'antigravity', 'copilot'];
    const icons = new Set(ids.map((id) => agentIdentity(id).icon));
    expect(icons.size).toBe(4);
    expect(agentIdentity('claude').color).toBe('#d97757');
    const unknown = agentIdentity('zed', '#123456');
    expect(unknown.color).toBe('#123456');
    expect(agentIdentity('zed').known).toBe(false);
  });
});
