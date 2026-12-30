import { createHash } from 'node:crypto';
import { lstat, open, readdir, readlink, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { Ctx } from '../ctx.js';
import { PathPolicy } from '../security/paths.js';
import { parseFrontmatter, type Frontmatter } from './frontmatter.js';
import { hashDir } from './hash.js';
import type { RootRef, SkillCopy } from './types.js';

const MAX_HOPS = 2;

/** Follows at most 2 links manually, then realpath. Any error, missing target or a 3rd hop gives null. */
async function resolveLink(path: string): Promise<{ linkTarget?: string; realPath: string | null }> {
  let linkTarget: string | undefined;
  try {
    let cur = path;
    for (let hop = 0; ; hop++) {
      if (!(await lstat(cur)).isSymbolicLink()) break;
      if (hop >= MAX_HOPS) return { linkTarget, realPath: null };
      const t = await readlink(cur);
      linkTarget ??= t;
      cur = isAbsolute(t) ? t : resolve(await realpath(dirname(cur)), t);
    }
    return { linkTarget, realPath: await realpath(cur) };
  } catch {
    return { linkTarget, realPath: null };
  }
}

async function isDir(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

const MAX_SKILL_MD = 256 * 1024;

export async function readFrontmatter(dir: string | null): Promise<Frontmatter> {
  if (dir === null) return { errors: ['broken link'] };
  const file = join(dir, 'SKILL.md');
  try {
    if (!(await stat(file)).isFile()) return { errors: ['unreadable SKILL.md'] };
    const fh = await open(file, 'r');
    try {
      const buf = Buffer.alloc(MAX_SKILL_MD);
      const { bytesRead } = await fh.read(buf, 0, MAX_SKILL_MD, 0);
      return parseFrontmatter(buf.subarray(0, bytesRead).toString('utf8'));
    } finally {
      await fh.close();
    }
  } catch (e) {
    return { errors: [(e as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing SKILL.md' : 'unreadable SKILL.md'] };
  }
}

async function safeHash(dir: string | null): Promise<string | 'too-large' | null> {
  if (dir === null) return null;
  try {
    return await hashDir(dir);
  } catch {
    return null;
  }
}

type ScanRoot = { ref: RootRef; exclude: Set<string>; bucketed: boolean };

function rootsOf(ctx: Ctx): ScanRoot[] {
  const roots: ScanRoot[] = [
    { ref: { owner: 'shared', mode: 'write', path: ctx.config.shared.skills }, exclude: new Set(), bucketed: false },
  ];
  for (const a of ctx.config.agents) {
    for (const r of a.skillRoots) {
      roots.push({
        ref: { owner: a.id, mode: r.mode, path: r.path },
        exclude: new Set(r.exclude ?? []),
        bucketed: r.bucketed === true && r.mode === 'read',
      });
    }
  }
  return roots;
}

/** Builds one SkillCopy for a directory entry; null for loose files, links to files or unreadable entries. */
export async function buildCopy(
  path: string,
  name: string,
  root: RootRef,
  policy: PathPolicy,
): Promise<SkillCopy | null> {
  let isLink: boolean;
  try {
    isLink = (await lstat(path)).isSymbolicLink();
  } catch {
    return null;
  }
  const link = isLink ? await resolveLink(path) : { realPath: path as string | null, linkTarget: undefined };
  const realPath = isLink ? link.realPath : path;
  if (realPath !== null && !(await isDir(realPath))) return null; // loose files and links to files
  const frontmatter = await readFrontmatter(realPath);
  const hash = await safeHash(realPath);
  if (realPath !== null && hash === null) frontmatter.errors.push('unreadable');
  return {
    id: createHash('sha1').update(path).digest('hex').slice(0, 12),
    name,
    path,
    isLink,
    ...(link.linkTarget !== undefined ? { linkTarget: link.linkTarget } : {}),
    realPath,
    root: { ...root },
    frontmatter,
    hash,
    external: realPath !== null && !policy.isInsideKnownRoot(realPath),
  };
}

async function listNames(dir: string): Promise<string[] | null> {
  try {
    return (await readdir(dir)).sort();
  } catch {
    return null; // missing or unreadable
  }
}

/** A bucket: a real folder (never a link) with a sibling `.bucket-<name>` marker file. */
async function isBucket(root: string, name: string, names: string[]): Promise<boolean> {
  if (!names.includes(`.bucket-${name}`)) return false;
  try {
    return (await lstat(join(root, name))).isDirectory();
  } catch {
    return false;
  }
}

export async function scanRoots(ctx: Ctx): Promise<SkillCopy[]> {
  const policy = new PathPolicy(ctx);
  const out: SkillCopy[] = [];
  for (const { ref: root, exclude: skip, bucketed } of rootsOf(ctx)) {
    const names = await listNames(root.path);
    if (names === null) continue;
    for (const name of names) {
      if (name.startsWith('.') || skip.has(name)) continue;
      if (bucketed && (await isBucket(root.path, name, names))) {
        // one level only: the skills of the bucket, read-only like the root itself
        const bucket = join(root.path, name);
        for (const inner of (await listNames(bucket)) ?? []) {
          if (inner.startsWith('.')) continue;
          const copy = await buildCopy(join(bucket, inner), inner, root, policy);
          if (copy) out.push(copy);
        }
        continue;
      }
      const copy = await buildCopy(join(root.path, name), name, root, policy);
      if (copy) out.push(copy);
    }
  }
  return out;
}
