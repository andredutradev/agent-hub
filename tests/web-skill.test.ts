import { describe, expect, it } from 'vitest';
import type { AgentInfo, Cell, CellState, Skill, SkillCopy } from '../server/discovery/types.js';
import type { JournalFile } from '../server/fsops/journal.js';
import {
  compareCandidates,
  copyActions,
  editorLanguage,
  eolOf,
  fromEditorText,
  journalTouches,
  mapLimit,
  primaryCopy,
  toEditorText,
  safeHref,
  sideBySide,
  splitFrontmatter,
  validateDescription,
  validateNewName,
} from '../web/src/screens/skill-data.js';

const H = '/h';
const SHARED = `${H}/.agents/skills`;
const CLAUDE = `${H}/.claude/skills`;
const CODEX = `${H}/.codex/skills`;
const SYSTEM = `${H}/.codex/skills/.system`;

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
const link = (id: string, name: string, owner: string, rootPath: string, target: string, extra: Partial<SkillCopy> = {}) =>
  copy(id, name, owner, rootPath, { isLink: true, linkTarget: target, realPath: target, ...extra });
const cell = (states: CellState[], writable = true): Cell => ({ states, copyIds: [], writable });
const skill = (name: string, copies: SkillCopy[], cells: Record<string, Cell> = {}): Skill => ({ name, copies, cells, lockTracked: false });

const claude: AgentInfo = { id: 'claude', name: 'Claude Code', color: '#d97757', writable: true, present: true };
const codex: AgentInfo = { id: 'codex', name: 'Codex', color: '#10a37f', writable: true, present: true };
const copilot: AgentInfo = { id: 'copilot', name: 'GitHub Copilot', color: '#8957e5', writable: false, present: true };
const agents = [claude, codex, copilot];

describe('copyActions', () => {
  it('own real folder without a shared copy: promote, rename, remove, edit, copy to others', () => {
    const own = copy('a1', 'graphify', 'claude', CLAUDE);
    const s = skill('graphify', [own], { claude: cell(['own']), codex: cell(['off']) });
    const a = copyActions(s, own, agents);
    expect(a.readOnly).toBe(false);
    expect(a.promote).toEqual({ enabled: true });
    expect(a.rename).toEqual({ enabled: true });
    expect(a.remove).toEqual({ enabled: true });
    expect(a.edit).toEqual({ enabled: true });
    expect(a.makeOwn).toEqual([]);
    expect(a.copyTo.map((t) => [t.target, t.enabled])).toEqual([
      ['shared', true],
      ['codex', true],
    ]);
  });

  it('promote is disabled with a reason when a shared copy with that name exists', () => {
    const shared = copy('s1', 'ui-review', 'shared', SHARED);
    const own = copy('c1', 'ui-review', 'codex', CODEX, { hash: 'y' });
    const s = skill('ui-review', [shared, own]);
    const a = copyActions(s, own, agents);
    expect(a.promote?.enabled).toBe(false);
    expect(a.promote?.reason).toMatch(/compartilhada/);
    expect(a.copyTo.find((t) => t.target === 'shared')?.enabled).toBe(false);
  });

  it('shared folder: no promote, makeOwn per writable agent, disabled where the agent has its own folder', () => {
    const shared = copy('s1', 'ui-review', 'shared', SHARED);
    const l = link('l1', 'ui-review', 'claude', CLAUDE, `${SHARED}/ui-review`);
    const own = copy('c1', 'ui-review', 'codex', CODEX, { hash: 'y' });
    const s = skill('ui-review', [shared, l, own], { claude: cell(['linked']), codex: cell(['variant']) });
    const a = copyActions(s, shared, agents);
    expect(a.promote).toBeNull();
    expect(a.makeOwn.map((m) => [m.agent, m.enabled])).toEqual([
      ['claude', true],
      ['codex', false],
    ]);
    expect(a.makeOwn[1]!.reason).toMatch(/Codex/);
    expect(a.rename).toEqual({ enabled: true });
  });

  it('a link to the shared copy: makeOwn only for its own agent, no rename, no edit through it is still allowed', () => {
    const shared = copy('s1', 'ui-review', 'shared', SHARED);
    const l = link('l1', 'ui-review', 'claude', CLAUDE, `${SHARED}/ui-review`);
    const s = skill('ui-review', [shared, l], { claude: cell(['linked']) });
    const a = copyActions(s, l, agents);
    expect(a.makeOwn.map((m) => m.agent)).toEqual(['claude']);
    expect(a.promote).toBeNull();
    expect(a.rename.enabled).toBe(false);
    expect(a.rename.reason).toMatch(/link/);
    expect(a.remove.enabled).toBe(true);
  });

  it('read-only and plugin copies: no write actions on the copy, but Copiar para… is offered (R25)', () => {
    const sys = copy('x1', 'skill-installer', 'codex', SYSTEM, { root: { owner: 'codex', mode: 'read', path: SYSTEM } });
    const plug = copy('p1', 'brainstorming', 'claude', '/h/.claude/plugins/cache/x/skills', {
      root: { owner: 'claude', mode: 'read', path: '/h/.claude/plugins/cache/x/skills', plugin: 'superpowers@x' },
    });
    const ro = copy('r1', 'ag', 'copilot', '/h/.copilot/skills');
    for (const c of [sys, plug, ro]) {
      const a = copyActions(skill(c.name, [c]), c, agents);
      expect(a.readOnly).toBe(true);
      expect(a.promote).toBeNull();
      expect(a.makeOwn).toEqual([]);
      expect(a.rename.enabled).toBe(false);
      expect(a.remove.enabled).toBe(false);
      expect(a.edit.enabled).toBe(false);
      expect(a.copyTo.length).toBeGreaterThan(0);
    }
    // a copy in a read root of an agent can be copied into that agent's own write root
    const sysTargets = copyActions(skill(sys.name, [sys]), sys, agents).copyTo;
    expect(sysTargets.map((t) => [t.target, t.enabled])).toEqual([
      ['shared', true],
      ['claude', true],
      ['codex', true],
    ]);
    const plugTargets = copyActions(skill(plug.name, [plug]), plug, agents).copyTo.map((t) => t.target);
    expect(plugTargets).toEqual(['shared', 'claude', 'codex']);
  });

  it('copyTo targets are disabled only by a same-name copy in the target write root', () => {
    const sys = copy('x1', 'skill-installer', 'codex', SYSTEM, { root: { owner: 'codex', mode: 'read', path: SYSTEM } });
    const own = copy('c1', 'skill-installer', 'codex', CODEX);
    const a = copyActions(skill('skill-installer', [sys, own]), sys, agents);
    expect(a.copyTo.find((t) => t.target === 'codex')?.enabled).toBe(false);
    expect(a.copyTo.find((t) => t.target === 'claude')?.enabled).toBe(true);
  });

  it('a broken link can be removed but not edited, copied or renamed', () => {
    const b = link('b1', 'gone', 'claude', CLAUDE, `${SHARED}/gone`, { realPath: null, hash: null });
    const a = copyActions(skill('gone', [b]), b, agents);
    expect(a.remove.enabled).toBe(true);
    expect(a.edit.enabled).toBe(false);
    expect(a.copyTo).toEqual([]);
    expect(a.rename.enabled).toBe(false);
  });
});

describe('compareCandidates / primaryCopy', () => {
  it('needs at least two readable copies with different hashes', () => {
    const a = copy('a', 'g', 'claude', CLAUDE, { hash: '1' });
    const b = copy('b', 'g', 'codex', CODEX, { hash: '2' });
    const same = copy('c', 'g', 'shared', SHARED, { hash: '1' });
    expect(compareCandidates(skill('g', [a, same]))).toEqual([]);
    expect(compareCandidates(skill('g', [a, b, same])).map((c) => c.id)).toEqual(['a', 'b', 'c']);
    const broken = link('d', 'g', 'claude', CLAUDE, '/x', { realPath: null, hash: null });
    expect(compareCandidates(skill('g', [a, broken]))).toEqual([]);
  });

  it('prefers the shared copy, then a writable real folder, then anything', () => {
    const l = link('l', 'g', 'claude', CLAUDE, `${SHARED}/g`);
    const own = copy('o', 'g', 'codex', CODEX);
    const shared = copy('s', 'g', 'shared', SHARED);
    expect(primaryCopy(skill('g', [l, own, shared]))?.id).toBe('s');
    expect(primaryCopy(skill('g', [l, own]))?.id).toBe('o');
    expect(primaryCopy(skill('g', []))).toBeUndefined();
  });
});

describe('splitFrontmatter', () => {
  it('splits the frontmatter into key/value rows and the body', () => {
    const r = splitFrontmatter('---\nname: ui-review\ndescription: Revisa interfaces\ntags: [a, b]\n---\n\n# Título\n');
    expect(r.rows).toEqual([
      ['name', 'ui-review'],
      ['description', 'Revisa interfaces'],
      ['tags', '["a","b"]'],
    ]);
    expect(r.body).toBe('\n# Título\n');
    expect(r.error).toBeUndefined();
  });

  it('handles CRLF and a BOM', () => {
    const r = splitFrontmatter('\uFEFF---\r\nname: x\r\n---\r\nbody\r\n');
    expect(r.rows).toEqual([['name', 'x']]);
    expect(r.body).toBe('body\r\n');
  });

  it('no frontmatter: whole text is the body', () => {
    expect(splitFrontmatter('# Só corpo\n')).toEqual({ rows: null, body: '# Só corpo\n' });
    expect(splitFrontmatter('---\nsem fim\n')).toEqual({ rows: null, body: '---\nsem fim\n' });
  });

  it('invalid yaml: body still split, error reported', () => {
    const r = splitFrontmatter('---\nname: [oops\n---\ncorpo\n');
    expect(r.rows).toBeNull();
    expect(r.error).toBeTruthy();
    expect(r.body).toBe('corpo\n');
  });
});

describe('safeHref', () => {
  it('keeps only http, https and mailto', () => {
    expect(safeHref('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(safeHref('http://x.test')).toBe('http://x.test');
    expect(safeHref('mailto:a@b.c')).toBe('mailto:a@b.c');
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref(' JaVaScRiPt:alert(1)')).toBeNull();
    expect(safeHref('data:text/html,x')).toBeNull();
    expect(safeHref('./other.md')).toBeNull();
    expect(safeHref('#anchor')).toBeNull();
    expect(safeHref('//evil.com')).toBeNull();
    expect(safeHref(undefined)).toBeNull();
  });
});

describe('validateNewName / validateDescription', () => {
  it('mirrors the server regex and length', () => {
    expect(validateNewName('minha-skill')).toBeNull();
    expect(validateNewName('a')).toBeNull();
    expect(validateNewName('a'.repeat(64))).toBeNull();
    expect(validateNewName('a'.repeat(65))).toMatch(/64/);
    expect(validateNewName('')).toMatch(/nome/);
    expect(validateNewName('Maiuscula')).toBeTruthy();
    expect(validateNewName('-comeca')).toBeTruthy();
    expect(validateNewName('com espaco')).toBeTruthy();
    expect(validateNewName('a/b')).toBeTruthy();
    expect(validateNewName('..')).toBeTruthy();
    expect(validateNewName('a\0')).toBeTruthy();
  });

  it('description is one line of text', () => {
    expect(validateDescription('Faz algo útil')).toBeNull();
    expect(validateDescription('   ')).toBeTruthy();
    expect(validateDescription('duas\nlinhas')).toBeTruthy();
    expect(validateDescription('a'.repeat(1025))).toBeTruthy();
  });

  it('same name as the current one is refused for rename', () => {
    expect(validateNewName('x', 'x')).toMatch(/atual/);
  });
});

describe('journalTouches', () => {
  const j = (requests: JournalFile['requests'], steps: JournalFile['steps']): JournalFile => ({
    id: '20261221-120000-abcdef',
    title: 't',
    requests,
    steps,
    status: 'done',
    startedAt: '2026-12-21T12:00:00Z',
    entries: [],
  });
  const copies = [
    { id: 'c1', path: `${CLAUDE}/ui-review`, realPath: `${SHARED}/ui-review` },
    { id: 's1', path: `${SHARED}/ui-review`, realPath: `${SHARED}/ui-review` },
  ];

  it('matches by copy id, by step path inside a copy, and by skill name in activate/create requests', () => {
    expect(journalTouches(j([{ op: 'remove', copyId: 'c1' }], []), 'ui-review', copies)).toBe(true);
    expect(journalTouches(j([], [{ kind: 'unlink', link: `${CLAUDE}/ui-review` }]), 'ui-review', copies)).toBe(true);
    expect(
      journalTouches(j([], [{ kind: 'writeFile', path: `${SHARED}/ui-review/SKILL.md`, contentHash: 'h', length: 1 }]), 'ui-review', copies),
    ).toBe(true);
    expect(journalTouches(j([{ op: 'activate', skill: 'ui-review', agent: 'codex' }], []), 'ui-review', copies)).toBe(true);
    expect(journalTouches(j([{ op: 'create', name: 'ui-review', owner: 'shared', description: 'x' }], []), 'ui-review', copies)).toBe(true);
  });

  it('does not match a sibling whose name only starts the same, or other skills', () => {
    expect(journalTouches(j([], [{ kind: 'trash', path: `${SHARED}/ui-review-2` }]), 'ui-review', copies)).toBe(false);
    expect(journalTouches(j([{ op: 'activate', skill: 'graphify', agent: 'codex' }], []), 'ui-review', copies)).toBe(false);
  });

  it('compares paths ignoring case and Unicode form (macOS)', () => {
    expect(journalTouches(j([], [{ kind: 'trash', path: `${SHARED}/UI-Review` }]), 'ui-review', copies)).toBe(true);
  });
});

describe('editorLanguage', () => {
  it('yaml for .yaml/.yml, markdown otherwise', () => {
    expect(editorLanguage('a/config.yaml')).toBe('yaml');
    expect(editorLanguage('x.YML')).toBe('yaml');
    expect(editorLanguage('SKILL.md')).toBe('markdown');
    expect(editorLanguage('script.sh')).toBe('markdown');
  });
});

describe('sideBySide', () => {
  it('pairs removed and added lines, keeps equal lines on both sides', () => {
    const rows = sideBySide('a\nb\nc\n', 'a\nB\nc\nd\n');
    expect(rows).toEqual([
      { kind: 'same', left: { n: 1, text: 'a' }, right: { n: 1, text: 'a' } },
      { kind: 'change', left: { n: 2, text: 'b' }, right: { n: 2, text: 'B' } },
      { kind: 'same', left: { n: 3, text: 'c' }, right: { n: 3, text: 'c' } },
      { kind: 'change', left: null, right: { n: 4, text: 'd' } },
    ]);
  });

  it('identical texts give only same rows', () => {
    expect(sideBySide('x\n', 'x\n').every((r) => r.kind === 'same')).toBe(true);
  });
});

describe('instructionRows', () => {
  it('link, plain file with its fix issue, missing, not applicable', async () => {
    const { instructionRows } = await import('../web/src/screens/skill-data.js');
    const inv = {
      agents: [claude, codex, copilot, { ...claude, id: 'antigravity', name: 'Antigravity' }],
      instructions: {
        path: `${H}/.agents/AGENTS.md`,
        realPath: `${H}/.agents/AGENTS.md`,
        hash: 'h',
        perAgent: {
          claude: { path: `${H}/.claude/CLAUDE.md`, isLinkToShared: true, exists: true },
          codex: { path: `${H}/.codex/AGENTS.md`, isLinkToShared: false, exists: true },
          copilot: { path: `${H}/.copilot/x.md`, isLinkToShared: false, exists: false },
        },
      },
    };
    const issues = [
      { id: 'instructions-unlinked:/h/.codex/AGENTS.md', kind: 'instructions-unlinked', severity: 'warn', title: 't', detail: 'd', paths: [`${H}/.codex/AGENTS.md`], fixable: true },
      { id: 'other', kind: 'broken-link', severity: 'error', title: 't', detail: 'd', paths: [`${H}/.codex/AGENTS.md`], fixable: true },
    ] as const;
    const rows = instructionRows(inv as never, issues as never);
    expect(rows.map((r) => [r.agent.id, r.status, r.issueId ?? null])).toEqual([
      ['claude', 'link', null],
      ['codex', 'file', 'instructions-unlinked:/h/.codex/AGENTS.md'],
      ['copilot', 'missing', null],
      ['antigravity', 'none', null],
    ]);
  });
});

describe('line endings (R26)', () => {
  it('detects CRLF and round-trips through the editor text', () => {
    const crlf = 'a\r\nb\r\n';
    expect(eolOf(crlf)).toBe('\r\n');
    expect(eolOf('a\nb\n')).toBe('\n');
    expect(eolOf('')).toBe('\n');
    expect(toEditorText(crlf)).toBe('a\nb\n');
    expect(fromEditorText(toEditorText(crlf), '\r\n')).toBe(crlf);
    expect(fromEditorText('a\nb', '\n')).toBe('a\nb');
  });

  it('an edit keeps CRLF everywhere, and undoing it gives back the original exactly', () => {
    const crlf = '---\r\nname: x\r\n---\r\n';
    const edited = fromEditorText(toEditorText(crlf).replace('name: x', 'name: y'), eolOf(crlf));
    expect(edited).toBe('---\r\nname: y\r\n---\r\n');
    expect(fromEditorText(toEditorText(edited).replace('name: y', 'name: x'), eolOf(crlf))).toBe(crlf);
  });
});

describe('mapLimit (R26)', () => {
  it('keeps order and never runs more than the limit at once', async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 2 + (n % 3)));
      running--;
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30, 40, 50, 60, 70]);
    expect(peak).toBe(3);
  });
});
