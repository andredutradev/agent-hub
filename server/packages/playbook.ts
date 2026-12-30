/** Text of a PLAYBOOK.md: the generated block of skill references, and skill paths quoted in hand-written ones. */

export const PLAYBOOK_FILE = 'PLAYBOOK.md';
export const BLOCK_START = '<!-- agent-hub:skills -->';
export const BLOCK_END = '<!-- /agent-hub:skills -->';

/** One row of the generated table. `rel` is the skill folder relative to the playbook folder; `line` the row as written. */
export type Row = { name: string; rel: string; line: string };

const ROW = /^\|\s*`([^`]+)`\s*\|[^|]*\|\s*\[SKILL\.md\]\(([^)\s]+)\)\s*\|\s*$/;
const RULE = /^\|(\s*:?-+:?\s*\|)+\s*$/;
const HEAD = '| Skill | Pacote | Caminho |';

// no `<` or `>` either: a skill named after a marker would break the block
const cell = (s: string) => s.replace(/[\r\n|`<>]+/g, ' ').trim() || '-';
const encodeRel = (rel: string) => encodeURI(rel).replace(/[()#?]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);

export function row(name: string, pkg: string, rel: string): Row {
  return { name: cell(name), rel, line: `| \`${cell(name)}\` | \`${cell(pkg)}\` | [SKILL.md](${encodeRel(rel)}/SKILL.md) |` };
}

/** Offsets of the block (markers included); null unless each marker appears exactly once, in order. */
function blockRange(text: string): { from: number; to: number } | null {
  const from = text.indexOf(BLOCK_START);
  const end = text.indexOf(BLOCK_END);
  if (from < 0 || end < from || text.lastIndexOf(BLOCK_START) !== from || text.lastIndexOf(BLOCK_END) !== end) return null;
  return { from, to: end + BLOCK_END.length };
}

/** Rows of the generated block; `unknown` counts lines in it that are not ours (saving would drop them). Null: no block. */
export function parseBlock(text: string): { rows: Row[]; unknown: number } | null {
  const r = blockRange(text);
  if (!r) return null;
  const rows: Row[] = [];
  let unknown = 0;
  for (const raw of text.slice(r.from + BLOCK_START.length, r.to - BLOCK_END.length).split('\n')) {
    const line = raw.trim();
    if (!line || line === '## Skills deste conjunto' || line === HEAD || RULE.test(line)) continue;
    const m = ROW.exec(line);
    let rel: string | null = null;
    try {
      if (m) rel = decodeURIComponent(m[2]!);
    } catch {
      /* a broken %-escape: not a row of ours */
    }
    if (m && rel !== null && rel.endsWith('/SKILL.md')) rows.push({ name: m[1]!, rel: rel.slice(0, -'/SKILL.md'.length), line });
    else unknown++;
  }
  return { rows, unknown };
}

function renderBlock(rows: Row[], eol: string): string {
  return [BLOCK_START, '## Skills deste conjunto', '', HEAD, '| :--- | :--- | :--- |', ...rows.map((r) => r.line), BLOCK_END].join(eol);
}

export function newPlaybook(name: string, description: string, rows: Row[]): string {
  return `# ${name}\n\n${description ? `${description}\n\n` : ''}${renderBlock(rows, '\n')}\n`;
}

/** The same text with only the block replaced; null when it has no (single) block. */
export function replaceBlock(text: string, rows: Row[]): string | null {
  const r = blockRange(text);
  if (!r) return null;
  const eol = text.slice(r.from, r.to).includes('\r\n') ? '\r\n' : '\n';
  return text.slice(0, r.from) + renderBlock(rows, eol) + text.slice(r.to);
}

/** First heading, and the first paragraph after it. */
export function titleAndDescription(text: string): { title: string | null; description: string } {
  const lines = text.split(/\r?\n/);
  const h = lines.findIndex((l) => /^#\s+\S/.test(l));
  const para: string[] = [];
  for (const l of lines.slice(h + 1)) {
    if (/^(#|<!--|```|\||---)/.test(l)) break;
    if (l.trim()) para.push(l.trim());
    else if (para.length) break;
  }
  return { title: h < 0 ? null : lines[h]!.replace(/^#\s+/, '').trim(), description: para.join(' ').slice(0, 1024) };
}

/** Which of `rels` (skill folders relative to the library root) the text quotes as a path. A single name is no path. */
export function quotedPaths(text: string, rels: string[]): string[] {
  return rels.filter((rel) => {
    if (!rel.includes('/')) return false;
    for (let i = text.indexOf(rel); i >= 0; i = text.indexOf(rel, i + 1)) {
      const before = text[i - 1];
      const after = text.slice(i + rel.length);
      // not the tail of a longer name, nor the head of one or of a deeper folder (which may be another skill)
      if ((before === undefined || !/[\w.-]/.test(before)) && /^(\/?SKILL\.md|\/?(?![\w/-]))/.test(after)) return true;
    }
    return false;
  });
}
