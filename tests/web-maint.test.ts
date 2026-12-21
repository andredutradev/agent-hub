import { describe, expect, it } from 'vitest';
import type { AgentInfo, HealthIssue, Inventory, PluginInfo, Skill, SkillCopy } from '../server/discovery/types.js';
import type { JournalSummary } from '../server/fsops/journal.js';
import type { TrashEntryView } from '../server/fsops/trash.js';
import {
  EMPTY_WORD,
  canEmpty,
  emptyOutcome,
  sizeText,
  groupBySeverity,
  healthTarget,
  humanOp,
  pluginSections,
  sortJournal,
  sortTrash,
  splitPluginId,
  stepSummary,
  trashTotals,
} from '../web/src/screens/maint-data.js';

const H = '/h';
const copy = (name: string, path: string): SkillCopy => ({
  id: 'abcdefabcdef',
  name,
  path,
  isLink: false,
  realPath: path,
  root: {
    owner: 'claude',
    mode: 'write',
    path: path.slice(0, path.lastIndexOf('/')),
  },
  frontmatter: { errors: [] },
  hash: 'x',
  external: false,
});
const skill = (name: string, copies: SkillCopy[]): Skill => ({
  name,
  copies,
  cells: {},
  lockTracked: false,
});
const claude: AgentInfo = {
  id: 'claude',
  name: 'Claude Code',
  color: '#d97757',
  writable: true,
  present: true,
};
const codex: AgentInfo = {
  id: 'codex',
  name: 'Codex',
  color: '#10a37f',
  writable: true,
  present: true,
};
const copilot: AgentInfo = {
  id: 'copilot',
  name: 'GitHub Copilot',
  color: '#8957e5',
  writable: false,
  present: true,
};
const plugin = (agent: string, id: string, extra: Partial<PluginInfo> = {}): PluginInfo => ({
  agent,
  id,
  enabled: true,
  skillCount: 0,
  togglable: true,
  ...extra,
});
const inv = (over: Partial<Inventory> = {}): Inventory => ({
  agents: [claude, codex, copilot],
  skills: [
    skill('graphify', [copy('graphify', `${H}/.claude/skills/graphify`)]),
    skill('superpowers:brainstorming', [copy('superpowers:brainstorming', `${H}/.claude/plugins/cache/x/skills/brainstorming`)]),
  ],
  plugins: [],
  mcp: [],
  instructions: {
    path: `${H}/.agents/AGENTS.md`,
    realPath: null,
    hash: null,
    perAgent: {},
  },
  generatedAt: '',
  home: H,
  ...over,
});
const issue = (kind: HealthIssue['kind'], severity: HealthIssue['severity'], paths: string[], fixable = false): HealthIssue => ({
  id: `${kind}:${paths.join('|')}`,
  kind,
  severity,
  title: kind,
  detail: '',
  paths,
  fixable,
});

describe('esvaziar gating', () => {
  it('needs exactly "esvaziar", trimmed, case-sensitive', () => {
    expect(EMPTY_WORD).toBe('esvaziar');
    expect(canEmpty('esvaziar')).toBe(true);
    expect(canEmpty('  esvaziar \n')).toBe(true);
    expect(canEmpty('Esvaziar')).toBe(false);
    expect(canEmpty('ESVAZIAR')).toBe(false);
    expect(canEmpty('esvazia')).toBe(false);
    expect(canEmpty('esvaziar!')).toBe(false);
    expect(canEmpty('')).toBe(false);
    expect(canEmpty('es vaziar')).toBe(false);
  });
});

describe('groupBySeverity', () => {
  it('orders error → warn → info, keeps the server order inside a group and drops empty groups', () => {
    const a = issue('stray-backup', 'info', ['/a']);
    const b = issue('broken-link', 'error', ['/b'], true);
    const c = issue('duplicate', 'warn', ['/c']);
    const d = issue('broken-link', 'error', ['/d'], true);
    const g = groupBySeverity([a, b, c, d]);
    expect(g.map((x) => x.severity)).toEqual(['error', 'warn', 'info']);
    expect(g[0]!.issues).toEqual([b, d]);
    expect(groupBySeverity([c]).map((x) => x.severity)).toEqual(['warn']);
    expect(groupBySeverity([])).toEqual([]);
  });
});

describe('healthTarget', () => {
  const i = inv();
  it('fixable issues are fixed through the preview', () => {
    expect(healthTarget(issue('broken-link', 'error', [`${H}/.claude/skills/gone`], true), i)).toEqual({ kind: 'fix' });
    expect(healthTarget(issue('instructions-unlinked', 'warn', [`${H}/.codex/AGENTS.md`], true), i)).toEqual({ kind: 'fix' });
  });
  it('skill issues open the skill the path belongs to', () => {
    expect(healthTarget(issue('invalid-frontmatter', 'warn', [`${H}/.claude/skills/graphify`]), i)).toEqual({ kind: 'skill', name: 'graphify' });
    expect(healthTarget(issue('name-mismatch', 'info', [`${H}/.claude/plugins/cache/x/skills/brainstorming`]), i)).toEqual({
      kind: 'skill',
      name: 'superpowers:brainstorming',
    });
    expect(healthTarget(issue('duplicate', 'warn', [`${H}/x/none`, `${H}/.claude/skills/graphify`]), i)).toEqual({ kind: 'skill', name: 'graphify' });
  });
  it('a skill issue whose path is not in the inventory has no target', () => {
    expect(healthTarget(issue('invalid-frontmatter', 'warn', [`${H}/elsewhere`]), i)).toBeNull();
  });
  it('instructions and config issues open their screen; a loose backup outside managed folders has none', () => {
    expect(healthTarget(issue('instructions-unlinked', 'warn', [`${H}/.codex/AGENTS.md`]), i)).toEqual({ kind: 'screen', screen: 'instructions' });
    expect(healthTarget(issue('secret-in-config', 'error', [`${H}/.codex/config.toml`]), i)).toEqual({ kind: 'screen', screen: 'plugins' });
    expect(healthTarget(issue('stray-backup', 'info', [`${H}/.claude/settings.json.bak`]), i)).toBeNull();
  });
});

describe('sortJournal', () => {
  it('newest startedAt first (ids of the same second do not sort by time), id breaks ties, input untouched', () => {
    const j = (id: string, startedAt: string): JournalSummary => ({
      id,
      title: id,
      status: 'done',
      startedAt,
      steps: 1,
    });
    const list = [
      j('20261221-100000-aaaaaa', '2026-12-21T10:00:00.900Z'),
      j('20261221-100000-ffffff', '2026-12-21T10:00:00.100Z'),
      j('20261221-110000-bbbbbb', '2026-12-21T11:00:00.000Z'),
      j('20261221-100000-cccccc', '2026-12-21T10:00:00.100Z'),
    ];
    const sorted = sortJournal(list);
    expect(sorted.map((x) => x.id)).toEqual(['20261221-110000-bbbbbb', '20261221-100000-aaaaaa', '20261221-100000-ffffff', '20261221-100000-cccccc']);
    expect(list[0]!.id).toBe('20261221-100000-aaaaaa');
  });
});

describe('trash', () => {
  const e = (entryId: string, createdAt: string, sizes: number[], capped = false): TrashEntryView => ({
    entryId,
    op: 'remover-x',
    createdAt,
    items: sizes.map((size, n) => ({
      from: `/h/${entryId}/${n}`,
      to: `/t/${n}`,
      kind: 'dir',
      size,
      ...(capped ? { capped: true as const } : {}),
    })),
  });
  it('sortTrash: newest createdAt first, entryId breaks ties', () => {
    const list = [
      e('20261220-090000-a', '2026-12-20T09:00:00.000Z', [1]),
      e('20261221-090000-b', '2026-12-21T09:00:00.000Z', [1]),
      e('20261221-090000-b-2', '2026-12-21T09:00:00.000Z', [1]),
    ];
    expect(sortTrash(list).map((x) => x.entryId)).toEqual(['20261221-090000-b-2', '20261221-090000-b', '20261220-090000-a']);
  });
  it('trashTotals: an unknown size (null) counts as 0 and makes the total a lower bound', () => {
    const unknown: TrashEntryView = { entryId: 'u', op: 'x', createdAt: '', items: [{ from: '/a', to: '/t', kind: 'dir', size: null }] };
    expect(trashTotals([e('a', '', [10]), unknown])).toEqual({ entries: 2, items: 2, bytes: 10, capped: true });
  });
  it('sizeText: bytes, lower bound or unknown', () => {
    expect(sizeText({ bytes: 2048, capped: false })).toBe('2 KB');
    expect(sizeText({ bytes: 10, capped: true })).toBe('mais de 10 B');
    expect(sizeText({ bytes: null, capped: false })).toBe('tamanho desconhecido');
  });
  it('emptyOutcome: what the toast says after Esvaziar', () => {
    expect(emptyOutcome({ removed: 3, skipped: 0 })).toEqual({ title: 'Lixeira esvaziada', detail: '3 entradas apagadas para sempre.' });
    expect(emptyOutcome({ removed: 1, skipped: 2 })).toEqual({
      title: 'Lixeira esvaziada',
      detail: '1 entrada apagada para sempre. 2 itens novos ficaram na Lixeira.',
    });
    expect(emptyOutcome({ removed: 1, skipped: 1 }).detail).toBe('1 entrada apagada para sempre. 1 item novo ficou na Lixeira.');
  });
  it('trashTotals: entries, items, bytes and whether any size is a lower bound', () => {
    expect(trashTotals([])).toEqual({
      entries: 0,
      items: 0,
      bytes: 0,
      capped: false,
    });
    expect(trashTotals([e('a', '', [10, 20]), e('b', '', [5])])).toEqual({
      entries: 2,
      items: 3,
      bytes: 35,
      capped: false,
    });
    expect(trashTotals([e('a', '', [10]), e('b', '', [5], true)]).capped).toBe(true);
  });
  it('humanOp turns the slug of the operation back into words', () => {
    expect(humanOp('corrigir-link-quebrado-gone-skill')).toBe('Corrigir link quebrado gone skill');
    expect(humanOp('op')).toBe('Op');
  });
});

describe('plugins', () => {
  it('splitPluginId: name and marketplace', () => {
    expect(splitPluginId('superpowers@claude-plugins-official')).toEqual({
      name: 'superpowers',
      marketplace: 'claude-plugins-official',
    });
    expect(splitPluginId('solo')).toEqual({ name: 'solo', marketplace: null });
  });
  it('pluginSections: one per agent that has plugins, in agent order, plugins by id', () => {
    const i = inv({
      plugins: [plugin('codex', 'b@m'), plugin('claude', 'z@m'), plugin('claude', 'a@m')],
      mcp: [{ agent: 'copilot', name: 'srv' }],
    });
    const s = pluginSections(i);
    expect(s.map((x) => x.agent.id)).toEqual(['claude', 'codex']);
    expect(s[0]!.plugins.map((p) => p.id)).toEqual(['a@m', 'z@m']);
    expect(pluginSections(inv())).toEqual([]);
  });
});

describe('stepSummary', () => {
  it('names each stored step with the preview verbs and its paths', () => {
    expect(stepSummary({ kind: 'symlink', link: '/h/a', target: '/h/b' })).toEqual({ label: 'Ligar', paths: ['/h/a', '/h/b'] });
    expect(stepSummary({ kind: 'unlink', link: '/h/a' })).toEqual({
      label: 'Desligar',
      paths: ['/h/a'],
    });
    expect(stepSummary({ kind: 'move', from: '/h/a', to: '/h/b' })).toEqual({
      label: 'Mover',
      paths: ['/h/a', '/h/b'],
    });
    expect(stepSummary({ kind: 'copyDir', from: '/h/a', to: '/h/b' })).toEqual({
      label: 'Copiar',
      paths: ['/h/a', '/h/b'],
    });
    expect(stepSummary({ kind: 'mkdir', path: '/h/a' })).toEqual({
      label: 'Criar',
      paths: ['/h/a'],
    });
    expect(stepSummary({ kind: 'rmdir', path: '/h/a' })).toEqual({
      label: 'Remover pasta vazia',
      paths: ['/h/a'],
    });
    expect(stepSummary({ kind: 'trash', path: '/h/a' })).toEqual({
      label: 'Enviar para a Lixeira',
      paths: ['/h/a'],
    });
    expect(
      stepSummary({
        kind: 'writeFile',
        path: '/h/f',
        contentHash: 'x',
        length: 3,
      }),
    ).toEqual({ label: 'Gravar arquivo', paths: ['/h/f'] });
    expect(stepSummary({ kind: 'restoreTrash', entryId: '20261221-1-x' })).toEqual({
      label: 'Restaurar da Lixeira',
      paths: [],
      note: '20261221-1-x',
    });
  });
});
