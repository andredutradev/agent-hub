import { describe, expect, it } from 'vitest';
import type { AgentInfo, CellState, Skill, SkillCopy } from '../server/discovery/types.js';
import type { PackageSkill } from '../web/src/types.js';
import { buildTree, copyState, packageTree, usedBy } from '../web/src/screens/tree-data.js';
import { STATE_GROUPS, STATE_META, STATE_ORDER } from '../web/src/states.js';

const SHARED = '/h/.agents/skills';
const CLAUDE = '/h/.claude/skills';
const agent = (id: string): AgentInfo => ({ id, name: id, color: '#000000', writable: true, present: true });
const agents = [agent('claude'), agent('codex')];
const copy = (id: string, owner: string, root: string, name: string, extra: Partial<SkillCopy> = {}): SkillCopy => ({
  id, name, path: `${root}/${name}`, isLink: false, realPath: `${root}/${name}`,
  root: { owner, mode: 'write', path: root }, frontmatter: { errors: [] }, hash: 'x', external: false, ...extra,
});
const skill = (name: string, copies: SkillCopy[], cells: Record<string, [CellState[], string[]]>): Skill => ({
  name, copies, lockTracked: false,
  cells: Object.fromEntries(Object.entries(cells).map(([a, [states, copyIds]]) => [a, { states, copyIds, writable: true }])),
});

const link = copy('l', 'claude', CLAUDE, 'ui', { isLink: true, realPath: `${SHARED}/ui` });
const ui = skill('ui', [copy('s', 'shared', SHARED, 'ui'), link], { claude: [['linked'], ['l']], codex: [['shared'], ['s']] });
const seo = skill('seo', [copy('e', 'shared', SHARED, 'seo')], { claude: [['off'], []], codex: [['disabled'], ['e']] });
const plug = (id: string, owner: string, p: string, name: string) =>
  skill(`${p}:${name}`, [copy(id, owner, `/cache/${p}/skills`, `${p}:${name}`, { root: { owner, mode: 'read', path: `/cache/${p}/skills`, plugin: p } })], {
    [owner]: [['plugin'], [id]],
  });
const all = [ui, seo, plug('z', 'claude', 'zeta', 'one'), plug('a', 'claude', 'alfa', 'two'), plug('c', 'codex', 'pdf', 'pdf')];

describe('tree view', () => {
  it('owner → folder → skill, shared first, plugins after the agent folder and without the repeated prefix', () => {
    const t = buildTree(all, agents, []);
    expect(t.map((o) => [o.owner, o.count, o.folders.map((f) => f.plugin ?? f.path)])).toEqual([
      ['shared', 2, [SHARED]],
      ['claude', 3, [CLAUDE, 'alfa', 'zeta']],
      ['codex', 1, ['pdf']],
    ]);
    expect(t[1]!.folders[1]!.skills.map((s) => s.label)).toEqual(['two']);
  });
  it('chosen agents keep their folders and the shared one', () => {
    expect(buildTree(all, agents, ['codex']).map((o) => o.owner)).toEqual(['shared', 'codex']);
    expect(buildTree([], agents, [])).toEqual([]);
  });
  it('a shared folder is used directly and through links; disabled and off do not count', () => {
    expect(usedBy(ui, ui.copies[0]!, agents)).toEqual(['claude', 'codex']);
    expect(usedBy(ui, link, agents)).toEqual(['claude']);
    expect(usedBy(seo, seo.copies[0]!, agents)).toEqual([]);
    expect(usedBy(ui, { ...link, realPath: null }, agents)).toEqual([]);
  });
  it('names what each copy is on disk', () => {
    expect(copyState(ui.copies[0]!)).toBe('shared');
    expect(copyState(link)).toBe('linked');
    expect(copyState({ ...link, realPath: null })).toBe('broken');
    expect(copyState({ ...link, external: true })).toBe('external');
    expect(copyState(copy('o', 'claude', CLAUDE, 'own'))).toBe('own');
    expect(copyState(all[2]!.copies[0]!)).toBe('plugin');
  });
});

it('the guide explains every state once, in a group that exists', () => {
  const groups = STATE_GROUPS.map((g) => g.id);
  expect([...STATE_ORDER].sort()).toEqual(Object.keys(STATE_META).sort());
  for (const s of STATE_ORDER) {
    expect(groups).toContain(STATE_META[s].group);
    expect(STATE_META[s].detail.length).toBeGreaterThan(STATE_META[s].hint.length);
  }
});

describe('packages in the tree', () => {
  const lib = (id: string, pkg: string | null, playbook?: string): PackageSkill => ({
    id, name: id, package: pkg, ...(playbook === undefined ? {} : { playbook }),
    copy: copy(id, 'packages', `/h/dev/skill-packages/${pkg ?? `playbooks/${playbook}`}/skills`, id),
  });
  it('one folder per package, then the playbooks that keep skills of their own', () => {
    const t = packageTree([lib('b', 'dev/ecc'), lib('x', null, 'vendas'), lib('a', 'design/taste'), lib('c', 'dev/ecc')]);
    expect(t.map((f) => [f.name, f.skills.map((s) => s.id)])).toEqual([
      ['design/taste', ['a']],
      ['dev/ecc', ['b', 'c']],
      ['playbooks/vendas', ['x']],
    ]);
    expect(packageTree([])).toEqual([]);
  });
});
