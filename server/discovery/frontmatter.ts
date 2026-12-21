import { parse } from 'yaml';

export type Frontmatter = { name?: string; description?: string; errors: string[] };

export function parseFrontmatter(md: string): Frontmatter {
  const lines = md.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0]?.trimEnd() !== '---') return { errors: ['missing frontmatter'] };
  const end = lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---');
  if (end < 0) return { errors: ['missing frontmatter'] };

  let data: unknown;
  try {
    data = parse(lines.slice(1, end).join('\n'));
  } catch {
    return { errors: ['invalid yaml'] };
  }
  if (data === null || data === undefined) data = {};
  if (typeof data !== 'object' || Array.isArray(data)) return { errors: ['invalid yaml'] };

  const o = data as Record<string, unknown>;
  const out: Frontmatter = { errors: [] };
  if (typeof o.name === 'string' && o.name.trim()) out.name = o.name.trim();
  else out.errors.push('missing name');
  if (typeof o.description === 'string' && o.description.trim()) out.description = o.description.trim();
  else out.errors.push('missing description');
  return out;
}
