import { describe, expect, it } from 'vitest';
import type { Board, CanvasTab, Catalog, Cell, DraftFolder, Inventory, PackageSkill, PlaybookRef, SkillCopy } from '../web/src/types';
import {
  activeSkills,
  areaRect,
  arrangeTab,
  cluster,
  connect,
  disconnect,
  folderStatus,
  followers,
  hide,
  indexCatalog,
  libraryModel,
  mergeRefs,
  neighbours,
  removeSkills,
  rings,
  show,
  slug,
  syncDrafts,
  tabModel,
  usesOf,
  type BoardModel,
} from '../web/src/screens/packages/canvas-data';

const skill = (id: string, pkg: string | null, name = id): PackageSkill => ({
  id,
  name,
  package: pkg,
  copy: { id, name, path: `/lib/${pkg}/${id}`, isLink: false, realPath: `/lib/${pkg}/${id}`, root: { owner: 'packages', mode: 'read', path: '/lib' }, frontmatter: { errors: [] }, hash: null, external: false },
});
const range = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p}${i}`);

function catalog(playbooks: { name: string; refs: PlaybookRef[] }[] = []): Catalog {
  const big = range(329, 'big');
  const taste = range(17, 't');
  const skills = [skill('unslop', 'design/unslop'), ...taste.map((i) => skill(i, 'design/taste')), ...big.map((i) => skill(i, 'dev/ecc'))];
  return {
    root: '/lib',
    present: true,
    groups: ['design', 'dev'],
    packages: [
      { id: 'design/taste', group: 'design', name: 'taste', skillIds: taste },
      { id: 'design/unslop', group: 'design', name: 'unslop', skillIds: ['unslop'] },
      { id: 'design/vazio', group: 'design', name: 'vazio', skillIds: [] },
      { id: 'dev/ecc', group: 'dev', name: 'ecc', skillIds: big },
    ],
    skills,
    playbooks: playbooks.map((p) => ({ ...p, title: p.name, description: '', editable: true, hash: 'h' })),
  };
}
const ref = (id: string, skillId: string | null = id): PlaybookRef => ({ id, name: id, skillId });
const empty: Board = { positions: {}, shown: [] };
const r = (...ids: string[]) => ids.map((id) => ({ id, name: id }));
const folder = (id: string, refs: string[] = [], extra: Partial<DraftFolder> = {}): DraftFolder => ({ id, name: id, description: '', refs: r(...refs), playbook: null, base: [], ...extra });
const tab = (folders: DraftFolder[], board = empty): CanvasTab => ({ id: 't', name: 'T', board, folders });

/** Pairs of nodes drawn on top of each other. */
function overlaps(m: BoardModel): string[] {
  const size = (k: string) => (k === 'skill' ? { w: 128, h: 46 } : { w: 208, h: 60 });
  const out: string[] = [];
  m.nodes.forEach((a, i) => {
    for (const b of m.nodes.slice(i + 1)) {
      const [sa, sb] = [size(a.kind), size(b.kind)];
      if (Math.abs(a.pos.x - b.pos.x) * 2 < sa.w + sb.w && Math.abs(a.pos.y - b.pos.y) * 2 < sa.h + sb.h) out.push(`${a.id} × ${b.id}`);
    }
  });
  return out;
}

describe('library board', () => {
  it('starts with closed objects, one area per group, nothing overlapping', () => {
    const m = libraryModel(indexCatalog(catalog([{ name: 'pb', refs: [ref('unslop')] }])), empty);
    expect(m.nodes.map((n) => n.id)).toEqual(['pkg:design/taste', 'pkg:design/unslop', 'pkg:design/vazio', 'pkg:dev/ecc', 'pb:pb']);
    expect(m.areas.map((a) => a.label)).toEqual(['design', 'dev', 'playbooks']);
    expect(m.edges).toEqual([]);
    expect(overlaps(m)).toEqual([]);
  });

  it('links a shown skill to its package and to the playbooks that use it', () => {
    const m = libraryModel(indexCatalog(catalog([{ name: 'pb', refs: [ref('unslop'), ref('t3')] }])), show(empty, r('unslop')));
    expect(m.edges.map((e) => [e.source, e.target])).toEqual([['pkg:design/unslop', 'skill:unslop'], ['pb:pb', 'skill:unslop']]);
    expect(m.nodes.find((n) => n.id === 'pb:pb')).toMatchObject({ total: 2, visible: 1 });
  });

  it('shows every skill at once without any overlap', () => {
    const cat = catalog();
    const m = libraryModel(indexCatalog(cat), show(empty, cat.skills));
    expect(m.nodes).toHaveLength(4 + 347);
    expect(overlaps(m)).toEqual([]);
  });

  it('keeps the others in place when one more package is shown', () => {
    const ix = indexCatalog(catalog());
    const before = libraryModel(ix, show(empty, r('unslop', 't1')));
    const after = libraryModel(ix, show(empty, r('unslop', 't1', 't2', ...range(30, 'big'))));
    for (const n of before.nodes) expect(after.nodes.find((x) => x.id === n.id)!.pos).toEqual(n.pos);
  });

  it('puts a new package in a free place, leaving a placed board as it was', () => {
    const cat = catalog();
    const placed = libraryModel(indexCatalog(cat), empty);
    const board = { ...empty, positions: Object.fromEntries(placed.nodes.map((n) => [n.id, n.pos])) };
    cat.packages.unshift({ id: 'design/novo', group: 'design', name: 'novo', skillIds: [] });
    const m = libraryModel(indexCatalog(cat), board);
    for (const n of placed.nodes) expect(m.nodes.find((x) => x.id === n.id)!.pos).toEqual(n.pos);
    expect(overlaps(m)).toEqual([]);
  });

  it('keeps node and place of a skill moved into a playbook folder; a lost one is marked', () => {
    const cat = catalog([{ name: 'pb', refs: [ref('velho', 'inner'), ref('sumiu', null)] }]);
    cat.skills.push({ ...skill('inner', null, 'nome-novo'), playbook: 'pb' });
    const m = libraryModel(indexCatalog(cat), { positions: { 'skill:velho': { x: 5, y: 6 } }, shown: r('velho', 'sumiu') });
    expect(m.nodes.find((n) => n.id === 'skill:velho')).toMatchObject({ label: 'nome-novo', pos: { x: 5, y: 6 } });
    expect(m.nodes.find((n) => n.id === 'skill:sumiu')).toMatchObject({ skill: null, label: 'sumiu' });
    expect(m.edges.map((e) => e.target)).toEqual(['skill:velho', 'skill:sumiu']);
  });

  it('forgets the place of a hidden skill', () => {
    const b = hide({ positions: { 'skill:a': { x: 1, y: 1 }, 'pkg:x': { x: 2, y: 2 } }, shown: r('a', 'b') }, ['a']);
    expect(b).toEqual({ positions: { 'pkg:x': { x: 2, y: 2 } }, shown: r('b') });
  });
});

describe('work tab', () => {
  const ix = indexCatalog(catalog());

  it('draws each folder, its skills and a skill shared by two folders once', () => {
    const m = tabModel(ix, tab([folder('a', ['unslop', 't1']), folder('b', ['unslop'])], show(empty, r('t2'))));
    expect(m.nodes.map((n) => n.id).sort()).toEqual(['folder:a', 'folder:b', 'skill:t1', 'skill:t2', 'skill:unslop']);
    expect(m.edges).toHaveLength(3);
    expect(overlaps(m)).toEqual([]);
  });

  it('connects once, disconnects leaving the skill, and removes it everywhere', () => {
    let t = connect(tab([folder('a'), folder('b')]), 'a', r('unslop'));
    t = connect(connect(t, 'a', r('unslop')), 'b', r('unslop'));
    expect(t.folders.map((f) => f.refs.length)).toEqual([1, 1]);
    t = disconnect(t, 'a', 'unslop');
    expect([t.folders[0]!.refs.length, t.board.shown.length]).toEqual([0, 1]);
    t = removeSkills(t, ['unslop']);
    expect([t.folders[1]!.refs.length, t.board.shown.length]).toEqual([0, 0]);
  });

  it('arranges without overlap', () => {
    const t = tab([folder('a', range(12, 't')), folder('b', ['t0', 't1', 'unslop']), folder('c')], show(empty, r('big1', 'big2')));
    const positions = arrangeTab(t);
    const m = tabModel(ix, { ...t, board: { ...t.board, positions } });
    expect(Object.keys(positions).sort()).toEqual(m.nodes.map((n) => n.id).sort());
    expect(overlaps(m)).toEqual([]);
  });
});

describe('drafts and the disk', () => {
  it('merges both sides: outside changes come in, unsaved ones stay', () => {
    expect(mergeRefs(['a', 'b'], r('a', 'c'), r('a', 'b', 'd')).map((x) => x.id)).toEqual(['a', 'd', 'c']);
    expect(mergeRefs([], r('a'), r('a')).map((x) => x.id)).toEqual(['a']);
    expect(mergeRefs(['a'], r('a'), []).map((x) => x.id)).toEqual([]);
  });

  it('goes draft → saved → changed → gone', () => {
    const cat = (refs: string[]) => indexCatalog(catalog([{ name: 'a', refs: refs.map((x) => ref(x)) }]));
    const state = (f: DraftFolder) => ({ rev: 1, library: empty, tabs: [tab([f])] });
    const f = folder('a', ['unslop']);
    expect(folderStatus(f, cat([]))).toBe('draft');
    const saved = syncDrafts(state({ ...f, playbook: 'a' }), cat(['unslop'])).tabs[0]!.folders[0]!;
    expect(folderStatus(saved, cat(['unslop']))).toBe('saved');
    const changed = connect(tab([saved]), 'a', r('t1')).folders[0]!;
    expect(folderStatus(changed, cat(['unslop']))).toBe('changed');
    // the save reached the disk: draft and base meet again
    expect(folderStatus(syncDrafts(state(changed), cat(['unslop', 't1'])).tabs[0]!.folders[0]!, cat(['unslop', 't1']))).toBe('saved');
    expect(folderStatus(saved, indexCatalog(catalog()))).toBe('gone');
  });

  it('returns the same state when nothing changed', () => {
    const ix = indexCatalog(catalog([{ name: 'a', refs: [ref('unslop')] }]));
    const once = syncDrafts({ rev: 1, library: empty, tabs: [tab([folder('a', ['unslop'], { playbook: 'a' })])] }, ix);
    expect(syncDrafts(once, ix)).toBe(once);
  });
});

describe('moving and highlighting', () => {
  const ix = indexCatalog(catalog([{ name: 'pb', refs: [ref('unslop')] }]));
  const m = libraryModel(ix, show(empty, r('unslop', 't1')));
  it('a package carries its skills, an area everything in it, a playbook nothing it shares', () => {
    expect(followers(m, 'pkg:design/unslop')).toEqual(['skill:unslop']);
    expect(followers(m, 'area:design')).toContain('skill:t1');
    expect(followers(m, 'pb:pb')).toEqual([]);
    expect(followers(m, 'skill:unslop')).toEqual([]);
  });
  it('highlights what is one line away', () => {
    expect([...neighbours(m, 'skill:unslop')].sort()).toEqual(['pb:pb', 'pkg:design/unslop', 'skill:unslop']);
  });
  it('frames every member', () => {
    expect(areaRect([{ kind: 'package', pos: { x: 0, y: 0 } }])).toEqual({ x: -124, y: -78, w: 248, h: 128 });
  });
});

describe('geometry', () => {
  it('gives as many distinct places as asked', () => {
    for (const n of [0, 1, 2, 9, 40, 329]) for (const hollow of [true, false]) expect(new Set(rings(n, hollow).map((p) => `${p.x},${p.y}`)).size).toBe(n);
  });
  it('keeps a small cluster around its anchor', () => {
    expect(cluster(['a'], { x: 0, y: 0 }, [])).toEqual({ a: { x: 0, y: 84 } });
  });
  it('makes folder names', () => {
    expect(slug('  Página de Vendas! ')).toBe('pagina-de-vendas-');
    expect(slug('Ação 2')).toBe('acao-2');
  });
});

describe('who uses a library skill', () => {
  const agent = (id: string, writable = true) => ({ id, name: id, color: '#000000', writable, present: true });
  const link = (id: string, owner: string): SkillCopy => ({
    id, name: 'unslop', path: `/h/${owner}/unslop`, isLink: true, realPath: '/lib/design/unslop/Unslop',
    root: { owner, mode: 'write', path: `/h/${owner}` }, frontmatter: { errors: [] }, hash: null, external: true,
  });
  const cell = (states: Cell['states'], ...copyIds: string[]): Cell => ({ states, copyIds, writable: true });
  const inv = (copies: SkillCopy[], cells: Record<string, Cell>) =>
    ({ home: '/h', agents: [agent('claude'), agent('codex'), agent('cursor', false)], skills: [{ name: 'unslop', copies, lockTracked: false, cells }] }) as unknown as Inventory;
  const unslop = skill('unslop', 'design/unslop');
  const cat = catalog();
  const uses = (i: Inventory) => Object.fromEntries(usesOf(unslop, i).map((u) => [u.target, [u.state, u.off?.op ?? null]]));

  it('nobody: every writable target can turn it on', () => {
    const i = inv([], {});
    expect(uses(i)).toEqual({ shared: ['off', null], claude: ['off', null], codex: ['off', null] });
    expect(activeSkills(cat, i).size).toBe(0);
  });
  it('own link: removing it turns the skill off (paths compared as macOS does)', () => {
    const i = inv([link('c', 'claude')], { claude: cell(['external'], 'c'), codex: cell(['off']) });
    expect(uses(i)).toEqual({ shared: ['off', null], claude: ['on', 'remove'], codex: ['off', null] });
    expect([...activeSkills(cat, i)]).toEqual(['unslop']);
  });
  it('through the shared folder: only Codex can turn it off alone', () => {
    const i = inv([link('s', 'shared')], { claude: cell(['off']), codex: cell(['external'], 's') });
    expect(uses(i)).toEqual({ shared: ['on', 'remove'], claude: ['off', null], codex: ['shared', 'deactivate'] });
    const off = inv([link('s', 'shared')], { codex: cell(['external', 'disabled'], 's') });
    expect(uses(off).codex).toEqual(['disabled', null]);
    expect(activeSkills(cat, off).size).toBe(0);
  });
});
