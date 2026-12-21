/**
 * Pure helpers of the Plugins, Saúde, Histórico and Lixeira screens. No React here, so they are tested alone.
 */
import { STEP_GROUPS } from '../preview';
import { SEVERITY_ORDER, type Severity } from '../status';
import type { AgentInfo, HealthIssue, Inventory, JournalSummary, PluginInfo, StoredStep, TrashEntryView } from '../types';
import { normPath } from './matrix-data';

// ---------- Lixeira ----------

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} KB`;
  return `${(n / 1024 / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`;
}

/** A size as shown: bytes, "mais de …" when counting stopped, or unknown (null). */
export function sizeText(t: { bytes: number | null; capped: boolean }): string {
  if (t.bytes === null) return 'tamanho desconhecido';
  return t.capped ? `mais de ${formatBytes(t.bytes)}` : formatBytes(t.bytes);
}

const count = (n: number, one: string, many: string) => `${n.toLocaleString('pt-BR')} ${n === 1 ? one : many}`;

/** The toast after Esvaziar: what was deleted, and what arrived after the dialog opened and stayed. */
export function emptyOutcome(r: { removed: number; skipped: number }): { title: string; detail: string } {
  const gone = `${count(r.removed, 'entrada apagada', 'entradas apagadas')} para sempre.`;
  const kept = r.skipped > 0 ? ` ${count(r.skipped, 'item novo ficou', 'itens novos ficaram')} na Lixeira.` : '';
  return { title: 'Lixeira esvaziada', detail: gone + kept };
}

/** The word that unlocks "Esvaziar Lixeira", the only permanent deletion of the app. */
export const EMPTY_WORD = 'esvaziar';

/** Exactly `esvaziar` after trimming; case matters. */
export const canEmpty = (typed: string): boolean => typed.trim() === EMPTY_WORD;

const desc = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);

/** Newest first by creation time; the entry id (which carries the time and a suffix) breaks ties. */
export function sortTrash(entries: TrashEntryView[]): TrashEntryView[] {
  return [...entries].sort((a, b) => desc(a.createdAt, b.createdAt) || desc(a.entryId, b.entryId));
}

export type TrashTotals = {
  entries: number;
  items: number;
  bytes: number;
  capped: boolean;
};

/** What "Esvaziar" would delete. `capped`: some size was cut short or unknown, so bytes is a lower bound. */
export function trashTotals(entries: TrashEntryView[]): TrashTotals {
  let items = 0;
  let bytes = 0;
  let capped = false;
  for (const e of entries) {
    for (const it of e.items) {
      items++;
      bytes += it.size ?? 0;
      if (it.capped || it.size === null) capped = true;
    }
  }
  return { entries: entries.length, items, bytes, capped };
}

/** The trash keeps the operation's title as a slug (`corrigir-link-quebrado-x`): back to words. */
export function humanOp(slug: string): string {
  const s = slug.replace(/-+/g, ' ').trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : slug;
}

// ---------- Histórico ----------

/** Newest first by start time (the server sorts by id, and ids of the same second do not sort by time). */
export function sortJournal(list: JournalSummary[]): JournalSummary[] {
  return [...list].sort((a, b) => desc(a.startedAt, b.startedAt) || desc(a.id, b.id));
}

/** A recorded step in words: the preview's verb and its paths (a restore names the trash entry instead). */
export function stepSummary(s: StoredStep): {
  label: string;
  paths: string[];
  note?: string;
} {
  const label = STEP_GROUPS.find((g) => g.kinds.includes(s.kind))?.label ?? s.kind;
  switch (s.kind) {
    case 'symlink':
      return { label, paths: [s.link, s.target] };
    case 'unlink':
      return { label, paths: [s.link] };
    case 'move':
    case 'copyDir':
      return { label, paths: [s.from, s.to] };
    case 'restoreTrash':
      return { label, paths: [], note: s.entryId };
    default:
      return { label, paths: [s.path] };
  }
}

// ---------- Saúde ----------

export type SeverityGroup = { severity: Severity; issues: HealthIssue[] };

/** error → warn → info; the server's order inside each group; empty groups left out. */
export function groupBySeverity(issues: HealthIssue[]): SeverityGroup[] {
  return SEVERITY_ORDER.map((severity) => ({
    severity,
    issues: issues.filter((i) => i.severity === severity),
  })).filter((g) => g.issues.length > 0);
}

export type HealthTarget = { kind: 'fix' } | { kind: 'skill'; name: string } | { kind: 'screen'; screen: 'instructions' | 'plugins' } | null;

/**
 * What the issue's button does: fix it through the preview, or open the place where the person can fix it.
 * A loose backup outside the managed folders has nowhere to go (the explanation says to remove it by hand).
 */
export function healthTarget(issue: HealthIssue, inv: Inventory): HealthTarget {
  if (issue.fixable) return { kind: 'fix' };
  switch (issue.kind) {
    case 'broken-link':
    case 'invalid-frontmatter':
    case 'name-mismatch':
    case 'duplicate': {
      const wanted = new Set(issue.paths.map(normPath));
      const skill = inv.skills.find((s) => s.copies.some((c) => wanted.has(normPath(c.path))));
      return skill ? { kind: 'skill', name: skill.name } : null;
    }
    case 'instructions-unlinked':
      return { kind: 'screen', screen: 'instructions' };
    case 'secret-in-config':
      return { kind: 'screen', screen: 'plugins' };
    case 'stray-backup':
      return null;
  }
}

// ---------- Plugins ----------

/** `superpowers@claude-plugins-official` → name and marketplace. */
export function splitPluginId(id: string): {
  name: string;
  marketplace: string | null;
} {
  const at = id.lastIndexOf('@');
  return at > 0 ? { name: id.slice(0, at), marketplace: id.slice(at + 1) } : { name: id, marketplace: null };
}

export type PluginSection = { agent: AgentInfo; plugins: PluginInfo[] };

/** One section per agent that has plugins, in the inventory's agent order; plugins sorted by id. */
export function pluginSections(inv: Inventory): PluginSection[] {
  return inv.agents
    .map((agent) => ({
      agent,
      plugins: inv.plugins.filter((p) => p.agent === agent.id).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    }))
    .filter((s) => s.plugins.length > 0);
}
