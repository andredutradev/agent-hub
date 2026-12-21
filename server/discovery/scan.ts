import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, readlink, realpath, stat } from 'node:fs/promises';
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
      cur = isAbsolute(t) ? t : resolve(dirname(cur), t);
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

async function readFrontmatter(dir: string | null): Promise<Frontmatter> {
  if (dir === null) return { errors: ['broken link'] };
  try {
    return parseFrontmatter(await readFile(join(dir, 'SKILL.md'), 'utf8'));
  } catch {
    return { errors: ['missing SKILL.md'] };
  }
}

function rootsOf(ctx: Ctx): RootRef[] {
  const roots: RootRef[] = [{ owner: 'shared', mode: 'write', path: ctx.config.shared.skills }];
  for (const a of ctx.config.agents) {
    for (const r of a.skillRoots) roots.push({ owner: a.id, mode: r.mode, path: r.path });
  }
  return roots;
}

export async function scanRoots(ctx: Ctx): Promise<SkillCopy[]> {
  const policy = new PathPolicy(ctx);
  const excludes = new Map<string, Set<string>>();
  for (const a of ctx.config.agents) {
    for (const r of a.skillRoots) excludes.set(r.path, new Set(r.exclude ?? []));
  }

  const out: SkillCopy[] = [];
  for (const root of rootsOf(ctx)) {
    let names: string[];
    try {
      names = await readdir(root.path);
    } catch {
      continue; // missing root
    }
    const skip = excludes.get(root.path);
    for (const name of names.sort()) {
      if (name.startsWith('.') || skip?.has(name)) continue;
      const path = join(root.path, name);
      let isLink: boolean;
      try {
        isLink = (await lstat(path)).isSymbolicLink();
      } catch {
        continue;
      }
      const link = isLink ? await resolveLink(path) : { realPath: path as string | null, linkTarget: undefined };
      const realPath = isLink ? link.realPath : path;
      if (realPath !== null && !(await isDir(realPath))) continue; // loose files and links to files
      const copy: SkillCopy = {
        id: createHash('sha1').update(path).digest('hex').slice(0, 12),
        name,
        path,
        isLink,
        ...(link.linkTarget !== undefined ? { linkTarget: link.linkTarget } : {}),
        realPath,
        root: { ...root },
        frontmatter: await readFrontmatter(realPath),
        hash: realPath === null ? null : await hashDir(realPath),
        external: realPath !== null && !policy.isInsideKnownRoot(realPath),
      };
      out.push(copy);
    }
  }
  return out;
}
