/**
 * Pure logic of the skill detail and the instructions screen: which actions a copy allows (mirroring the
 * server's rules), frontmatter split, link sanitizing, name checks, history filtering and the side-by-side diff.
 * No React here, so it is tested on its own.
 */
import { diffLines } from 'diff';
import { parse } from 'yaml';
import type { AgentId, AgentInfo, HealthIssue, Inventory, JournalFile, Skill, SkillCopy } from '../types';
import { normPath } from './matrix-data';

// ---------- actions ----------

export type Availability = { enabled: boolean; reason?: string };
export type CopyTarget = AgentId | 'shared';
export type CopyActions = {
  /** read-only, plugin, or of a read-only agent: no write action at all */
  readOnly: boolean;
  /** null: does not apply to this copy (hidden) */
  promote: Availability | null;
  /** one entry per agent the shared folder can move into */
  makeOwn: ({ agent: AgentId } & Availability)[];
  copyTo: ({ target: CopyTarget } & Availability)[];
  rename: Availability;
  remove: Availability;
  edit: Availability;
};

const ok: Availability = { enabled: true };
const no = (reason: string): Availability => ({ enabled: false, reason });
const baseName = (p: string) => p.slice(p.replace(/\/+$/, '').lastIndexOf('/') + 1);
const samePath = (a: string | null, b: string | null) => a !== null && b !== null && normPath(a) === normPath(b);

/** Plugin copies, read-only folders and copies of read-only agents are never changed (server assertWritableCopy). */
export function isWritableCopy(c: SkillCopy, agents: AgentInfo[]): boolean {
  if (c.root.plugin !== undefined || c.root.mode !== 'write') return false;
  return c.root.owner === 'shared' || agents.some((a) => a.id === c.root.owner && a.writable);
}

const sharedOf = (s: Skill) => s.copies.find((c) => c.root.owner === 'shared' && c.root.plugin === undefined);
const agentName = (agents: AgentInfo[], id: string) => agents.find((a) => a.id === id)?.name ?? id;

export function copyActions(skill: Skill, c: SkillCopy, agents: AgentInfo[]): CopyActions {
  const writable = isWritableCopy(c, agents);
  const shared = sharedOf(skill);
  const readOnlyReason = 'Esta cópia está numa pasta somente leitura';
  /** like the server: only the target's write root counts (a read-only or plugin copy there does not block) */
  const sameNameInWriteRoot = (owner: string) =>
    skill.copies.some(
      (x) => x.root.owner === owner && x.root.mode === 'write' && x.root.plugin === undefined && baseName(x.path) === baseName(c.path),
    );

  let promote: Availability | null = null;
  if (writable && c.root.owner !== 'shared' && !c.isLink) {
    promote = shared ? no('Já existe uma skill compartilhada com este nome') : ok;
  }

  const makeOwn: CopyActions['makeOwn'] = [];
  if (writable && shared) {
    const linksToShared = (x: SkillCopy) => x.isLink && samePath(x.realPath, shared.realPath);
    const candidates =
      c.id === shared.id
        ? agents.filter((a) => a.writable)
        : c.isLink && linksToShared(c)
          ? agents.filter((a) => a.writable && a.id === c.root.owner)
          : [];
    for (const a of candidates) {
      const taken = skill.copies.some(
        (x) => x.root.owner === a.id && x.root.plugin === undefined && baseName(x.path) === baseName(shared.path) && !linksToShared(x),
      );
      makeOwn.push({ agent: a.id, ...(taken ? no(`${a.name} já tem uma pasta própria com este nome`) : ok) });
    }
  }

  // R25: copying only reads the source, so read-only and plugin copies can be copied too. The target is a write
  // root: the shared folder or a writable agent's, unless the copy already lives in that very write root.
  const copyTo: CopyActions['copyTo'] = [];
  if (c.realPath !== null) {
    const inWriteRootOf = (owner: string) => c.root.owner === owner && c.root.mode === 'write' && c.root.plugin === undefined;
    const targets: CopyTarget[] = [
      ...(inWriteRootOf('shared') ? [] : ['shared' as const]),
      ...agents.filter((a) => a.writable && !inWriteRootOf(a.id)).map((a) => a.id),
    ];
    for (const t of targets) {
      const where = t === 'shared' ? 'a pasta compartilhada' : agentName(agents, t);
      copyTo.push({ target: t, ...(sameNameInWriteRoot(t) ? no(`Já existe ${baseName(c.path)} em ${where}`) : ok) });
    }
  }

  const rename = !writable
    ? no(readOnlyReason)
    : c.isLink || c.realPath === null
      ? no('Esta cópia é um link; renomeie a pasta original')
      : ok;
  const remove = writable ? ok : no(readOnlyReason);
  const edit = !writable ? no(readOnlyReason) : c.realPath === null ? no('O link está quebrado') : ok;

  return { readOnly: !writable, promote, makeOwn, copyTo, rename, remove, edit };
}

/** Copies worth comparing: readable ones, when at least two hashes differ. */
export function compareCandidates(skill: Skill): SkillCopy[] {
  const readable = skill.copies.filter((c) => c.realPath !== null && c.hash !== null);
  return new Set(readable.map((c) => c.hash)).size >= 2 ? readable : [];
}

/** The copy the detail opens on: the shared one, else a real folder that can be edited, else the first. */
export function primaryCopy(skill: Skill): SkillCopy | undefined {
  return (
    sharedOf(skill) ??
    skill.copies.find((c) => !c.isLink && c.root.plugin === undefined && c.root.mode === 'write') ??
    skill.copies[0]
  );
}

// ---------- markdown ----------

export type FrontmatterSplit = { rows: [string, string][] | null; body: string; error?: string };

const FM_RE = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m;

/** Frontmatter as key/value rows (shown as a table) and the body that is rendered. */
export function splitFrontmatter(text: string): FrontmatterSplit {
  const t = text.replace(/^\uFEFF/, '');
  const m = FM_RE.exec(t);
  if (!m || m.index !== 0) return { rows: null, body: text };
  const body = t.slice(m[0].length);
  let data: unknown;
  try {
    data = parse(m[1]!);
  } catch {
    return { rows: null, body, error: 'O frontmatter não é YAML válido' };
  }
  if (data === null || data === undefined) return { rows: [], body };
  if (typeof data !== 'object' || Array.isArray(data)) return { rows: null, body, error: 'O frontmatter não é uma lista de chaves' };
  const rows = Object.entries(data as Record<string, unknown>).map(
    ([k, v]): [string, string] => [k, typeof v === 'string' ? v : JSON.stringify(v) ?? String(v)],
  );
  return { rows, body };
}

const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** Links in rendered markdown: only absolute http, https and mailto; anything else is not a link. */
export function safeHref(href: string | null | undefined): string | null {
  if (typeof href !== 'string') return null;
  const h = href.trim();
  try {
    return SAFE_PROTOCOLS.has(new URL(h).protocol) ? h : null;
  } catch {
    return null;
  }
}

// ---------- names ----------

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Same rule as the server's validateSkillName, in words. `current` refuses keeping the same name (rename). */
export function validateNewName(name: string, current?: string): string | null {
  if (name === '') return 'Digite um nome';
  if (name.length > 64) return 'Use no máximo 64 caracteres';
  if (!NAME_RE.test(name) || name.includes('..') || name.includes('/') || name.includes('\0')) {
    return 'Use só letras minúsculas, números e hífen, começando por letra ou número';
  }
  if (current !== undefined && name === current) return 'É o nome atual';
  return null;
}

/** One line that survives the frontmatter (the server checks the same by parsing the template). */
export function validateDescription(d: string): string | null {
  const t = d.trim();
  if (!t) return 'Escreva uma descrição de uma linha';
  if (/[\r\n]/.test(t)) return 'A descrição precisa caber numa linha';
  if (t.length > 1024) return 'Use no máximo 1024 caracteres';
  let parsed: unknown;
  try {
    parsed = parse(`description: ${t}`);
  } catch {
    parsed = null;
  }
  if ((parsed as { description?: unknown } | null)?.description !== t) {
    return 'A descrição tem caracteres que quebram o frontmatter (por exemplo ": " ou " #"); reescreva';
  }
  return null;
}

// ---------- history ----------

type CopyRef = Pick<SkillCopy, 'id' | 'path' | 'realPath'>;

function stepPaths(s: JournalFile['steps'][number]): string[] {
  switch (s.kind) {
    case 'symlink':
      return [s.link, s.target];
    case 'unlink':
      return [s.link];
    case 'move':
    case 'copyDir':
      return [s.from, s.to];
    case 'restoreTrash':
      return [];
    default:
      return [s.path];
  }
}

/** Whether an operation of the journal touched this skill: one of its copies (id or path) or its name. */
export function journalTouches(j: JournalFile, skillName: string, copies: CopyRef[]): boolean {
  const ids = new Set(copies.map((c) => c.id));
  for (const r of j.requests) {
    if ('copyId' in r && ids.has(r.copyId)) return true;
    if ((r.op === 'activate' || r.op === 'deactivate' || r.op === 'makeOwn') && r.skill === skillName) return true;
    if (r.op === 'create' && r.name === skillName) return true;
    if (r.op === 'rename' && r.newName === skillName) return true;
  }
  const bases = copies.flatMap((c) => [c.path, c.realPath]).filter((p): p is string => p !== null).map(normPath);
  return j.steps.some((s) =>
    stepPaths(s).some((p) => {
      const n = normPath(p);
      return bases.some((b) => n === b || n.startsWith(b + '/'));
    }),
  );
}

// ---------- editor and diff ----------

export const editorLanguage = (relPath: string): 'yaml' | 'markdown' => (/\.ya?ml$/i.test(relPath) ? 'yaml' : 'markdown');

/** Files the panel opens as text (others are listed only). */
export const isTextFile = (relPath: string) =>
  /\.(md|markdown|txt|ya?ml|json|toml|ini|cfg|conf|sh|bash|zsh|py|js|mjs|cjs|ts|tsx|jsx|css|html?|xml|csv|sql|rb|go|rs|lua|env\.example)$/i.test(relPath) ||
  !/\.[^/]+$/.test(relPath);

export const MAX_EDITABLE = 1024 * 1024;

export type DiffSide = { n: number; text: string } | null;
export type DiffRow = { kind: 'same' | 'change'; left: DiffSide; right: DiffSide };

const linesOf = (v: string) => {
  const ls = v.split('\n');
  if (ls[ls.length - 1] === '') ls.pop();
  return ls;
};

/** Rows of a side-by-side diff: equal lines on both sides; removed lines paired with the added lines after them. */
export function sideBySide(a: string, b: string): DiffRow[] {
  const parts = diffLines(a, b);
  const rows: DiffRow[] = [];
  let l = 0;
  let r = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    if (!p.added && !p.removed) {
      for (const t of linesOf(p.value)) rows.push({ kind: 'same', left: { n: ++l, text: t }, right: { n: ++r, text: t } });
      continue;
    }
    const removed = p.removed ? linesOf(p.value) : [];
    const next = parts[i + 1];
    const added = p.added ? linesOf(p.value) : next?.added ? linesOf(next.value) : [];
    if (p.removed && next?.added) i++;
    for (let k = 0; k < Math.max(removed.length, added.length); k++) {
      rows.push({
        kind: 'change',
        left: k < removed.length ? { n: ++l, text: removed[k]! } : null,
        right: k < added.length ? { n: ++r, text: added[k]! } : null,
      });
    }
  }
  return rows;
}

// ---------- instructions ----------

export type InstructionRow = {
  agent: AgentInfo;
  /** link: points to the shared file; file: became a plain file; missing: the agent's file does not exist; none: agent has no instructions file */
  status: 'link' | 'file' | 'missing' | 'none';
  path?: string;
  /** the health issue whose fix turns the plain file back into a link */
  issueId?: string;
  fixable?: boolean;
};

export function instructionRows(inv: Pick<Inventory, 'agents' | 'instructions'>, issues: HealthIssue[]): InstructionRow[] {
  return inv.agents.map((agent) => {
    const info = inv.instructions.perAgent[agent.id];
    if (!info) return { agent, status: 'none' };
    if (!info.exists) return { agent, status: 'missing', path: info.path };
    if (info.isLinkToShared) return { agent, status: 'link', path: info.path };
    const issue = issues.find((i) => i.kind === 'instructions-unlinked' && i.paths.some((p) => normPath(p) === normPath(info.path)));
    return { agent, status: 'file', path: info.path, ...(issue ? { issueId: issue.id, fixable: issue.fixable } : {}) };
  });
}

// ---------- line endings (R26) ----------

/** The file's line separator: CRLF when it has any, LF otherwise. */
export const eolOf = (text: string): '\r\n' | '\n' => (text.includes('\r\n') ? '\r\n' : '\n');
/** CodeMirror works with LF only. */
export const toEditorText = (text: string) => text.replace(/\r\n/g, '\n');
/** Back from the editor with the file's own separator, so a save never rewrites every line ending. */
export const fromEditorText = (text: string, eol: '\r\n' | '\n') => (eol === '\r\n' ? text.replace(/\r?\n/g, '\r\n') : text);

// ---------- bounded concurrency (R26) ----------

/** `Promise.all(items.map(fn))` with at most `limit` running at once; results keep the input order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
