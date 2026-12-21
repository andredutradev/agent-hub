import { describe, expect, it } from 'vitest';
import type { AgentInfo, Cell, CellState, Skill, SkillCopy } from '../server/discovery/types.js';
import {
  batchRequests,
  cellAction,
  filterSkills,
  groupByOrigin,
  hasSharedCopy,
  normPath,
  removeTargets,
  skillOrigin,
  type MatrixFilter,
} from '../web/src/screens/matrix-data.js';

const H = '/h';
const SHARED = `${H}/.agents/skills`;
const CLAUDE = `${H}/.claude/skills`;
const CODEX = `${H}/.codex/skills`;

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
const cell = (states: CellState[], writable = true): Cell => ({ states, copyIds: [], writable });

const claude: AgentInfo = { id: 'claude', name: 'Claude Code', color: '#d97757', writable: true, present: true };
const codex: AgentInfo = { id: 'codex', name: 'Codex', color: '#10a37f', writable: true, present: true };
const copilot: AgentInfo = { id: 'copilot', name: 'GitHub Copilot', color: '#8957e5', writable: false, present: true };
const agents = [claude, codex, copilot];

const skill = (name: string, copies: SkillCopy[], cells: Record<string, Cell>): Skill => ({ name, copies, cells, lockTracked: false });

const uiReview = skill(
  'ui-review',
  [
    copy('a00000000001', 'ui-review', 'shared', SHARED, { frontmatter: { description: 'Revisa interfaces', errors: [] } }),
    copy('a00000000002', 'ui-review', 'claude', CLAUDE, { isLink: true, linkTarget: '../../.agents/skills/ui-review', realPath: `${SHARED}/ui-review` }),
  ],
  { claude: cell(['linked']), codex: cell(['shared']), copilot: cell(['off'], false) },
);
const seo = skill('seo-review', [copy('b00000000001', 'seo-review', 'shared', SHARED)], {
  claude: cell(['off']),
  codex: cell(['disabled']),
  copilot: cell(['off'], false),
});
const graphify = skill(
  'graphify',
  [copy('c00000000001', 'graphify', 'claude', CLAUDE), copy('c00000000002', 'graphify', 'codex', CODEX)],
  { claude: cell(['own', 'variant']), codex: cell(['own', 'variant']), copilot: cell(['off'], false) },
);
const brainstorm = skill(
  'superpowers:brainstorming',
  [copy('d00000000001', 'superpowers:brainstorming', 'claude', `${H}/.claude/plugins/cache/x/skills`, { root: { owner: 'claude', mode: 'read', path: '/p', plugin: 'superpowers' } })],
  { claude: cell(['plugin'], false), codex: cell(['off']), copilot: cell(['off'], false) },
);
const desk = skill(
  'monisystem-desk',
  [
    copy('e00000000001', 'monisystem-desk', 'shared', SHARED, { isLink: true, linkTarget: `${H}/repo/desk`, realPath: `${H}/repo/desk`, external: true }),
    copy('e00000000002', 'monisystem-desk', 'claude', CLAUDE, { isLink: true, linkTarget: `${H}/repo/desk`, realPath: `${H}/repo/desk`, external: true }),
  ],
  { claude: cell(['external']), codex: cell(['external']), copilot: cell(['off'], false) },
);
const broken = skill(
  'gone-skill',
  [copy('f00000000001', 'gone-skill', 'claude', CLAUDE, { isLink: true, linkTarget: '../../.agents/skills/gone-skill', realPath: null })],
  { claude: cell(['broken']), codex: cell(['off']), copilot: cell(['off'], false) },
);
const builtin = skill(
  'ag-docs',
  [copy('g00000000001', 'ag-docs', 'antigravity', `${H}/.gemini/builtin`, { root: { owner: 'antigravity', mode: 'read', path: '/b' } })],
  { claude: cell(['off']), codex: cell(['off']), copilot: cell(['off'], false) },
);
const all = [uiReview, seo, graphify, brainstorm, desk, broken, builtin];

describe('cellAction (toggle mapping, R22)', () => {
  it('off activates only when the skill has a shared copy; disabled always; linked and shared deactivate', () => {
    expect(cellAction(cell(['off']), claude, true)).toBe('activate');
    expect(cellAction(cell(['off']), claude, false)).toBeNull();
    expect(cellAction(cell(['disabled']), codex, true)).toBe('activate');
    expect(cellAction(cell(['disabled']), codex, false)).toBe('activate');
    expect(cellAction(cell(['linked']), claude, true)).toBe('deactivate');
    expect(cellAction(cell(['shared']), codex, true)).toBe('deactivate');
  });
  it('own, variant, plugin, external, broken and duplicate never toggle in the matrix', () => {
    for (const s of ['own', 'variant', 'plugin', 'external', 'broken', 'duplicate'] as CellState[]) {
      expect(cellAction(cell([s]), claude, true)).toBeNull();
    }
    expect(cellAction(cell(['shared', 'own', 'duplicate']), codex, true)).toBeNull();
    expect(cellAction(cell(['linked', 'broken']), claude, true)).toBeNull();
  });
  it('needs a writable agent and a writable cell', () => {
    expect(cellAction(cell(['off'], false), claude, true)).toBeNull();
    expect(cellAction(cell(['off']), copilot, true)).toBeNull();
    expect(cellAction(undefined, claude, true)).toBeNull();
  });
});

describe('hasSharedCopy', () => {
  it('a non-plugin copy in ~/.agents/skills (an external link there counts)', () => {
    expect(hasSharedCopy(uiReview)).toBe(true);
    expect(hasSharedCopy(desk)).toBe(true);
    expect(hasSharedCopy(graphify)).toBe(false);
    expect(hasSharedCopy(builtin)).toBe(false);
    expect(hasSharedCopy(brainstorm)).toBe(false);
  });
});

describe('skillOrigin', () => {
  it('plugin, external, shared and own', () => {
    expect(skillOrigin(brainstorm)).toBe('plugin');
    expect(skillOrigin(desk)).toBe('external');
    expect(skillOrigin(uiReview)).toBe('shared');
    expect(skillOrigin(seo)).toBe('shared');
    expect(skillOrigin(graphify)).toBe('own');
    expect(skillOrigin(builtin)).toBe('own');
    expect(skillOrigin(broken)).toBe('own');
  });
});

describe('filterSkills', () => {
  const none: MatrixFilter = { query: '', agent: null, states: [], origins: [] };
  const names = (f: Partial<MatrixFilter>) => filterSkills(all, { ...none, ...f }).map((s) => s.name);

  it('no filter keeps everything in order', () => {
    expect(names({})).toEqual(all.map((s) => s.name));
  });
  it('searches name and description, ignoring case and accents', () => {
    expect(names({ query: 'GRAPH' })).toEqual(['graphify']);
    expect(names({ query: 'revisa' })).toEqual(['ui-review']);
    expect(names({ query: 'révisa interfaces' })).toEqual(['ui-review']);
    expect(names({ query: '  ' })).toHaveLength(all.length);
  });
  it('state filter matches any agent, or only the chosen agent', () => {
    expect(names({ states: ['disabled'] })).toEqual(['seo-review']);
    expect(names({ states: ['linked', 'external'] })).toEqual(['ui-review', 'monisystem-desk']);
    expect(names({ agent: 'claude', states: ['off'] })).toEqual(['seo-review', 'ag-docs']);
    expect(names({ agent: 'codex', states: ['off'] })).toEqual(['superpowers:brainstorming', 'gone-skill', 'ag-docs']);
  });
  it('origin filter', () => {
    expect(names({ origins: ['plugin', 'external'] })).toEqual(['superpowers:brainstorming', 'monisystem-desk']);
  });
  it('filters combine', () => {
    expect(names({ origins: ['shared'], agent: 'claude', states: ['linked'], query: 'ui' })).toEqual(['ui-review']);
    expect(names({ origins: ['shared'], query: 'graph' })).toEqual([]);
  });
});

describe('groupByOrigin', () => {
  it('groups in fixed order, skips empty groups, keeps row order', () => {
    const g = groupByOrigin(all);
    expect(g.map((x) => x.origin)).toEqual(['shared', 'own', 'external', 'plugin']);
    expect(g[0]!.skills.map((s) => s.name)).toEqual(['ui-review', 'seo-review']);
    expect(g[1]!.skills.map((s) => s.name)).toEqual(['graphify', 'gone-skill', 'ag-docs']);
    expect(groupByOrigin([graphify]).map((x) => x.origin)).toEqual(['own']);
  });
});

describe('removeTargets', () => {
  it('a shared folder alone: the server unlinks the links that depend on it', () => {
    expect(removeTargets(uiReview, agents)).toEqual(['a00000000001']);
  });
  it('own copies in every writable agent', () => {
    expect(removeTargets(graphify, agents)).toEqual(['c00000000001', 'c00000000002']);
  });
  it('links that do not depend on another target go too (external, broken)', () => {
    expect(removeTargets(desk, agents)).toEqual(['e00000000001', 'e00000000002']);
    expect(removeTargets(broken, agents)).toEqual(['f00000000001']);
  });
  it('a link that differs only in case or Unicode form still depends on its target (same rule as the server)', () => {
    const nfd = 'cafe\u0301';
    const s = skill(
      'Café',
      [
        copy('i00000000001', 'Café', 'shared', SHARED, { path: `${SHARED}/Caf\u00e9`, realPath: `${SHARED}/Caf\u00e9` }),
        copy('i00000000002', 'Café', 'claude', CLAUDE, { isLink: true, linkTarget: `../../.agents/skills/${nfd}`, realPath: `${SHARED.toUpperCase()}/${nfd}` }),
        copy('i00000000003', 'Café', 'codex', CODEX, { isLink: true, linkTarget: `${SHARED}/CAF\u00c9`, realPath: `${SHARED}/CAF\u00c9` }),
      ],
      {},
    );
    expect(removeTargets(s, agents)).toEqual(['i00000000001']);
    expect(normPath(`/A/Cafe\u0301`)).toBe(normPath('/a/caf\u00e9'));
  });
  it('nothing in read-only, plugin or read-only-agent folders', () => {
    expect(removeTargets(brainstorm, agents)).toEqual([]);
    expect(removeTargets(builtin, agents)).toEqual([]);
    const cop = skill('x', [copy('h00000000001', 'x', 'copilot', '/c')], {});
    expect(removeTargets(cop, agents)).toEqual([]);
  });
});

describe('batchRequests', () => {
  it('activate takes only rows whose cell would activate in that agent', () => {
    const r = batchRequests('activate', [uiReview, seo, graphify, builtin], 'claude', agents);
    expect(r.requests).toEqual([{ op: 'activate', skill: 'seo-review', agent: 'claude' }]);
    expect(r.skipped).toEqual(['ui-review', 'graphify', 'ag-docs']);
  });
  it('deactivate', () => {
    const r = batchRequests('deactivate', [uiReview, seo], 'codex', agents);
    expect(r.requests).toEqual([{ op: 'deactivate', skill: 'ui-review', agent: 'codex' }]);
    expect(r.skipped).toEqual(['seo-review']);
  });
  it('remove builds one request per target copy, in one list', () => {
    const r = batchRequests('remove', [uiReview, graphify, brainstorm], null, agents);
    expect(r.requests).toEqual([
      { op: 'remove', copyId: 'a00000000001' },
      { op: 'remove', copyId: 'c00000000001' },
      { op: 'remove', copyId: 'c00000000002' },
    ]);
    expect(r.skipped).toEqual(['superpowers:brainstorming']);
  });
});
