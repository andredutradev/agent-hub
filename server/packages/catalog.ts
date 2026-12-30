import { createHash } from 'node:crypto';
import { lstat, open, readdir } from 'node:fs/promises';
import { basename, join, relative, resolve, sep } from 'node:path';
import type { Ctx } from '../ctx.js';
import { readFrontmatter } from '../discovery/scan.js';
import type { SkillCopy } from '../discovery/types.js';
import { playbooksInPlace } from '../security/paths.js';
import { parseBlock, PLAYBOOK_FILE, quotedPaths, titleAndDescription } from './playbook.js';
import type { Catalog, PackageInfo, PackageSkill, PlaybookInfo, PlaybookRef } from './types.js';

/** How deep skills may nest under a `skills/` folder, and inside a playbook folder. */
const DEPTH = 4;
const MAX_PLAYBOOK = 1024 * 1024;
const SKIP = new Set(['node_modules']);
/** Longer names are cut: they are labels here, and the canvas file limits them. */
const MAX_NAME = 200;

/** Same id as an installed copy at that path (scan.ts). */
export const skillIdOf = (path: string) => createHash('sha1').update(path).digest('hex').slice(0, 12);
const fold = (s: string) => s.normalize('NFC').toLowerCase();

/** Real, visible subfolders (never links), sorted. */
async function subdirs(dir: string): Promise<string[]> {
  try {
    const all = await readdir(dir, { withFileTypes: true });
    return all.filter((d) => d.isDirectory() && !d.name.startsWith('.') && !SKIP.has(d.name)).map((d) => d.name).sort();
  } catch {
    return [];
  }
}

const isFile = (p: string) => lstat(p).then((s) => s.isFile(), () => false);
const isFolder = (p: string) => lstat(p).then((s) => s.isDirectory(), () => false);

/** Folders with a SKILL.md under `dir` (itself included). */
async function skillFolders(dir: string, depth: number): Promise<string[]> {
  const out = (await isFile(join(dir, 'SKILL.md'))) ? [dir] : [];
  if (depth > 0) for (const s of await subdirs(dir)) out.push(...(await skillFolders(join(dir, s), depth - 1)));
  return out;
}

/** The package's own skills. Copies elsewhere in the repository (translations, mirrors for other agents) do not count. */
async function packageSkillFolders(dir: string): Promise<string[]> {
  if (await isFile(join(dir, 'SKILL.md'))) return [dir];
  if (await isFolder(join(dir, 'skills'))) return skillFolders(join(dir, 'skills'), DEPTH);
  const out: string[] = [];
  for (const s of await subdirs(dir)) {
    if (await isFolder(join(dir, s, 'skills'))) out.push(...(await skillFolders(join(dir, s, 'skills'), DEPTH)));
  }
  return out;
}

async function toSkill(path: string, root: string, where: { package: string } | { playbook: string }): Promise<PackageSkill> {
  const frontmatter = await readFrontmatter(path);
  const id = skillIdOf(path);
  const name = (frontmatter.name?.trim() || basename(path)).slice(0, MAX_NAME);
  const copy: SkillCopy = {
    id,
    name,
    path,
    isLink: false,
    realPath: path,
    root: { owner: 'packages', mode: 'read', path: root },
    frontmatter,
    hash: null,
    external: false,
  };
  const out: PackageSkill = { id, name, package: null, ...where, copy };
  if (frontmatter.description !== undefined) out.description = frontmatter.description;
  return out;
}

async function readCapped(path: string): Promise<Buffer | null> {
  if (!(await isFile(path))) return null;
  const fh = await open(path, 'r');
  try {
    return (await fh.stat()).size > MAX_PLAYBOOK ? null : await fh.readFile();
  } finally {
    await fh.close();
  }
}

/** The references of a playbook, each matched to a skill: by path, by name inside the playbook, by a name only one has. */
export function resolveRefs(
  written: { path: string; name: string }[],
  inner: PackageSkill[],
  library: PackageSkill[],
): PlaybookRef[] {
  const byPath = new Map([...library, ...inner].map((s) => [fold(s.copy.path), s]));
  const named = (list: PackageSkill[], n: string) => list.filter((s) => fold(s.name) === fold(n) || fold(basename(s.copy.path)) === fold(n));
  const refs = new Map<string, PlaybookRef>();
  for (const w of written) {
    const id = skillIdOf(w.path);
    if (refs.has(id)) continue;
    const same = named(library, w.name);
    const skill = byPath.get(fold(w.path)) ?? named(inner, w.name)[0] ?? (same.length === 1 ? same[0] : undefined);
    refs.set(id, { id, name: (skill?.name ?? w.name).slice(0, MAX_NAME), skillId: skill?.id ?? null });
  }
  // skills put in the folder by hand, unless they are a copy of one already listed
  const listed = new Set([...refs.values()].flatMap((r) => [fold(r.name), r.skillId ?? '']));
  for (const s of inner) if (!listed.has(fold(s.name)) && !listed.has(s.id)) refs.set(s.id, { id: s.id, name: s.name, skillId: s.id });
  return [...refs.values()];
}

/** Absolute skill folder a row points to; null when it leads out of the library. */
export function rowTarget(root: string, dir: string, rel: string): string | null {
  const path = resolve(dir, rel);
  return fold(path).startsWith(fold(root) + sep) ? path : null;
}

async function readPlaybook(name: string, dir: string, root: string, library: PackageSkill[]): Promise<{ info: PlaybookInfo; inner: PackageSkill[] }> {
  const inner = await Promise.all((await skillFolders(dir, DEPTH)).map((p) => toSkill(p, root, { playbook: name })));
  const bytes = await readCapped(join(dir, PLAYBOOK_FILE)).catch(() => null);
  const text = bytes?.toString('utf8') ?? '';
  const block = parseBlock(text);
  const rels = new Map(library.map((s) => [relative(root, s.copy.path), s]));
  const written = block
    ? block.rows.flatMap((r) => {
        const path = rowTarget(root, dir, r.rel);
        return path === null ? [] : [{ path, name: r.name }];
      })
    : quotedPaths(text, [...rels.keys()]).map((rel) => ({ path: rels.get(rel)!.copy.path, name: rels.get(rel)!.name }));
  const { title, description } = titleAndDescription(text);
  return {
    inner,
    info: {
      name,
      title: title ?? name,
      description,
      editable: block !== null,
      hash: bytes ? createHash('sha256').update(bytes).digest('hex') : null,
      refs: resolveRefs(written, inner, library),
    },
  };
}

/** Everything the Pacotes screen shows. Reads only; kept apart from the inventory of installed skills on purpose. */
export async function buildCatalog(ctx: Ctx): Promise<Catalog> {
  const cfg = ctx.config.packages;
  if (!cfg) return { root: null, present: false, groups: [], packages: [], skills: [], playbooks: [] };
  const root = resolve(cfg.root);
  if (!(await isFolder(root))) return { root, present: false, groups: [], packages: [], skills: [], playbooks: [] };
  const playbooksDir = resolve(cfg.playbooks);
  const packages: PackageInfo[] = [];
  const skills: PackageSkill[] = [];

  const add = async (group: string, name: string, dir: string) => {
    const id = group ? `${group}/${name}` : name;
    const found = await Promise.all((await packageSkillFolders(dir)).map((p) => toSkill(p, root, { package: id })));
    skills.push(...found);
    packages.push({ id, group, name, skillIds: found.map((s) => s.id) });
  };
  const isPlaybooks = (dir: string) => fold(dir) === fold(playbooksDir);
  for (const g of await subdirs(root)) {
    const dir = join(root, g);
    if (isPlaybooks(dir)) continue;
    if ((await isFile(join(dir, 'SKILL.md'))) || (await isFolder(join(dir, 'skills')))) await add('', g, dir);
    else for (const p of await subdirs(dir)) if (!isPlaybooks(join(dir, p))) await add(g, p, join(dir, p));
  }

  const playbooks: PlaybookInfo[] = [];
  const library = [...skills];
  for (const name of playbooksInPlace(cfg) ? await subdirs(playbooksDir) : []) {
    const { info, inner } = await readPlaybook(name, join(playbooksDir, name), root, library);
    playbooks.push(info);
    skills.push(...inner);
  }
  return { root, present: true, groups: [...new Set(packages.map((p) => p.group))], packages, skills, playbooks };
}
