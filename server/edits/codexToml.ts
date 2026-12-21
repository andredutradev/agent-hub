import { parse } from 'smol-toml';

export class TomlInvalid extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TomlInvalid';
  }
}

type Table = Record<string, unknown>;
const isTable = (v: unknown): v is Table => typeof v === 'object' && v !== null && !Array.isArray(v);

const NEXT_HEADER = /^\s*\[/;
const ENABLED_LINE = /^(\s*enabled\s*=\s*)([^\s#]+)(.*)$/;
const SKILL_HEADER = /^\s*\[\[\s*skills\.config\s*\]\]\s*(#.*)?$/;

const detectEol = (text: string) => (text.includes('\r\n') ? '\r\n' : '\n');
const escapeToml = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function parseOrThrow(text: string): Table {
  try {
    return parse(text) as Table;
  } catch (e) {
    throw new TomlInvalid(`config.toml inválido: ${(e as Error).message}`);
  }
}

/** Index of the next header line after `from` (exclusive), or lines.length. */
function sectionEnd(lines: string[], from: number): number {
  let i = from + 1;
  while (i < lines.length && !NEXT_HEADER.test(lines[i])) i++;
  return i;
}

/** Set `enabled` inside the section whose header is at `header`. Edits `lines` in place. */
function setEnabledIn(lines: string[], header: number, enabled: boolean): void {
  const end = sectionEnd(lines, header);
  for (let i = header + 1; i < end; i++) {
    const m = ENABLED_LINE.exec(lines[i]);
    if (m) {
      lines[i] = `${m[1]}${enabled}${m[3]}`;
      return;
    }
  }
  lines.splice(header + 1, 0, `enabled = ${enabled}`);
}

function appendBlock(text: string, eol: string, block: string[]): string {
  const base = text === '' || text.endsWith(eol) ? text : text + eol;
  return base + (text === '' ? '' : eol) + block.join(eol) + eol;
}

export function setCodexPluginEnabled(text: string, pluginId: string, enabled: boolean): string {
  parseOrThrow(text);
  const eol = detectEol(text);
  const lines = text.split(eol);
  const header = new RegExp(
    `^\\s*\\[plugins\\.(?:"${escapeRegex(escapeToml(pluginId))}"|'${escapeRegex(pluginId)}')\\]\\s*(#.*)?$`,
  );
  const at = lines.findIndex((l) => header.test(l));
  let out: string;
  if (at < 0) {
    out = appendBlock(text, eol, [`[plugins."${escapeToml(pluginId)}"]`, `enabled = ${enabled}`]);
  } else {
    setEnabledIn(lines, at, enabled);
    out = lines.join(eol);
  }
  const plugins = parseOrThrow(out).plugins;
  const entry = isTable(plugins) ? plugins[pluginId] : undefined;
  if (!isTable(entry) || entry.enabled !== enabled) {
    throw new TomlInvalid('config.toml: a edição não produziu o valor esperado');
  }
  return out;
}

function skillEntries(parsed: Table): Table[] {
  const skills = parsed.skills;
  const cfg = isTable(skills) ? skills.config : undefined;
  return Array.isArray(cfg) ? cfg.filter(isTable) : [];
}

/** Locate the `[[skills.config]]` block whose path equals `path`: header line and last non-blank line. */
function findSkillBlock(lines: string[], path: string): { start: number; end: number } | null {
  for (let i = 0; i < lines.length; i++) {
    if (!SKILL_HEADER.test(lines[i])) continue;
    const next = sectionEnd(lines, i);
    for (let j = i + 1; j < next; j++) {
      if (!/^\s*path\s*=/.test(lines[j])) continue;
      let value: unknown;
      try {
        value = parse(lines[j]).path;
      } catch {
        continue;
      }
      if (value === path) {
        let end = next;
        while (end - 1 > i && lines[end - 1].trim() === '') end--;
        return { start: i, end };
      }
    }
  }
  return null;
}

export function addSkillDisable(text: string, skillMdPath: string): string {
  const parsed = parseOrThrow(text);
  const existing = skillEntries(parsed).find((e) => e.path === skillMdPath);
  const eol = detectEol(text);
  let out: string;
  if (existing) {
    if (existing.enabled === false) return text;
    const lines = text.split(eol);
    const block = findSkillBlock(lines, skillMdPath);
    if (!block) throw new TomlInvalid('config.toml: bloco de skill não editável (formato não suportado)');
    setEnabledIn(lines, block.start, false);
    out = lines.join(eol);
  } else {
    out = appendBlock(text, eol, ['[[skills.config]]', `path = "${escapeToml(skillMdPath)}"`, 'enabled = false']);
  }
  const written = skillEntries(parseOrThrow(out)).find((e) => e.path === skillMdPath);
  if (!written || written.enabled !== false) {
    throw new TomlInvalid('config.toml: a edição não produziu o valor esperado');
  }
  return out;
}

export function removeSkillDisable(text: string, skillMdPath: string): string {
  parseOrThrow(text);
  const eol = detectEol(text);
  const lines = text.split(eol);
  const block = findSkillBlock(lines, skillMdPath);
  if (!block) return text;
  const from = block.start > 0 && lines[block.start - 1].trim() === '' ? block.start - 1 : block.start;
  lines.splice(from, block.end - from);
  const out = lines.join(eol);
  parseOrThrow(out);
  return out;
}
