import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashDir } from '../server/discovery/hash.js';
import { parseFrontmatter } from '../server/discovery/frontmatter.js';
import { scanRoots } from '../server/discovery/scan.js';
import type { SkillCopy } from '../server/discovery/types.js';
import { makeFakeHome } from './helpers/fakeHome.js';

const md = (n: string) => `---\nname: ${n}\ndescription: Desc of ${n}\n---\n# ${n}\n`;

let cleanup: () => Promise<void>;
let outside: string;
let copies: SkillCopy[];
let home: string;
let ctx0: Awaited<ReturnType<typeof makeFakeHome>>['ctx'];

beforeAll(async () => {
  outside = await realpath(await mkdtemp(join(tmpdir(), 'agent-hub-ext-')));
  await mkdir(join(outside, 'ext-skill'), { recursive: true });
  await writeFile(join(outside, 'ext-skill', 'SKILL.md'), md('ext-skill'));
  const fh = await makeFakeHome({
    '~/.agents/skills/ui-review/SKILL.md': md('ui-review'),
    '~/.claude/skills/graphify/SKILL.md': md('graphify'),
    '~/.codex/skills/graphify/SKILL.md': md('graphify') + 'different\n',
    '~/.claude/skills/old': { link: '/nope' },
    '~/.agents/skills/My Skill/notes.txt': 'x',
    '~/.claude/skills/a': { link: '~/.claude/skills/b' },
    '~/.claude/skills/b': { link: '~/.claude/skills/a' },
    '~/.codex/skills/.system/x/SKILL.md': md('x'),
    '~/.claude/skills/.hidden/SKILL.md': md('hidden'),
    '~/.claude/skills/loose.md': 'loose',
  });
  home = fh.home;
  ctx0 = fh.ctx;
  await symlink('../../.agents/skills/ui-review', join(home, '.claude/skills/ui-review'));
  cleanup = fh.cleanup;
  await symlink(join(outside, 'ext-skill'), join(home, '.agents/skills/ext'));
  copies = await scanRoots(fh.ctx);
});

afterAll(async () => {
  await cleanup();
  await rm(outside, { recursive: true, force: true });
});

const find = (p: string) => copies.find((c) => c.path === join(home, p));

describe('scanRoots', () => {
  it('finds shared copy with frontmatter name', () => {
    const c = find('.agents/skills/ui-review')!;
    expect(c.root).toEqual({ owner: 'shared', mode: 'write', path: join(home, '.agents/skills') });
    expect(c.frontmatter).toEqual({ name: 'ui-review', description: 'Desc of ui-review', errors: [] });
    expect(c.isLink).toBe(false);
    expect(c.id).toMatch(/^[0-9a-f]{12}$/);
    expect(c.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('marks claude ui-review as link with realPath in shared', () => {
    const c = find('.claude/skills/ui-review')!;
    expect(c.isLink).toBe(true);
    expect(c.realPath).toBe(join(home, '.agents/skills/ui-review'));
    expect(c.root.owner).toBe('claude');
    expect(c.external).toBe(false);
    expect(c.hash).toBe(find('.agents/skills/ui-review')!.hash);
  });

  it('broken link has realPath null', () => {
    const c = find('.claude/skills/old')!;
    expect(c.isLink).toBe(true);
    expect(c.realPath).toBeNull();
    expect(c.hash).toBeNull();
    expect(c.external).toBe(false);
  });

  it('cycle does not hang and yields realPath null', { timeout: 2000 }, async () => {
    const again = await scanRoots(ctx0);
    expect(again.find((c) => c.path === join(home, '.claude/skills/a'))!.realPath).toBeNull();
    expect(find('.claude/skills/a')!.realPath).toBeNull();
    expect(find('.claude/skills/b')!.realPath).toBeNull();
  });

  it("dir without SKILL.md listed with error 'missing SKILL.md'", () => {
    expect(find('.agents/skills/My Skill')!.frontmatter.errors).toContain('missing SKILL.md');
  });

  it('ext copy has external=true', () => {
    const c = find('.agents/skills/ext')!;
    expect(c.realPath).toBe(join(outside, 'ext-skill'));
    expect(c.external).toBe(true);
  });

  it(".system copy has root.mode 'read'", () => {
    const c = find('.codex/skills/.system/x')!;
    expect(c.root.mode).toBe('read');
    expect(c.root.owner).toBe('codex');
  });

  it('differing content gives differing hashes; hidden entries, loose files and excluded dirs are skipped', () => {
    expect(find('.claude/skills/graphify')!.hash).not.toBe(find('.codex/skills/graphify')!.hash);
    expect(find('.claude/skills/.hidden')).toBeUndefined();
    expect(find('.claude/skills/loose.md')).toBeUndefined();
    expect(find('.codex/skills/.system')).toBeUndefined();
  });
});

describe('robustness', () => {
  const homes: (() => Promise<void>)[] = [];
  afterAll(async () => {
    for (const c of homes) await c();
  });

  it('resolves relative links against the physical parent', async () => {
    const fh = await makeFakeHome({
      '~/elsewhere/target/SKILL.md': md('t'),
      '~/elsewhere/skills/.keep': '',
      '~/.codex/skills': { link: '~/elsewhere/skills' },
    });
    homes.push(fh.cleanup);
    await symlink('../target', join(fh.home, 'elsewhere/skills/rel'));
    const c = (await scanRoots(fh.ctx)).find((x) => x.name === 'rel')!;
    expect(c.realPath).toBe(join(fh.home, 'elsewhere/target'));
    expect(c.frontmatter.errors).toEqual([]);
  });

  it('honors a non-dot exclude, per root', async () => {
    const fh = await makeFakeHome({
      '~/.claude/skills/synced/s/SKILL.md': md('s'),
      '~/.claude/skills/keep/SKILL.md': md('keep'),
    });
    homes.push(fh.cleanup);
    const names = (await scanRoots(fh.ctx)).filter((x) => x.root.path.endsWith('.claude/skills')).map((x) => x.name);
    expect(names).toContain('keep');
    expect(names).not.toContain('synced');
  });

  it.skipIf(process.getuid?.() === 0)('unreadable subdirectory degrades to hash null', async () => {
    const fh = await makeFakeHome({
      '~/.agents/skills/locked/SKILL.md': md('locked'),
      '~/.agents/skills/locked/sub/f': 'x',
    });
    const sub = join(fh.home, '.agents/skills/locked/sub');
    homes.push(async () => {
      await chmod(sub, 0o755);
      await fh.cleanup();
    });
    await chmod(sub, 0o000);
    const c = (await scanRoots(fh.ctx)).find((x) => x.name === 'locked')!;
    expect(c.hash).toBeNull();
    expect(c.frontmatter.errors).toContain('unreadable');
    expect(c.frontmatter.name).toBe('locked');
  });

  it('distinguishes missing, non-file and oversized SKILL.md', async () => {
    const fh = await makeFakeHome({
      '~/.agents/skills/dirmd/SKILL.md/x': 'x',
      '~/.agents/skills/nomd/a': 'x',
      '~/.agents/skills/big/SKILL.md': md('big') + 'y'.repeat(400 * 1024),
    });
    homes.push(fh.cleanup);
    const all = await scanRoots(fh.ctx);
    const get = (n: string) => all.find((x) => x.name === n)!;
    expect(get('dirmd').frontmatter.errors).toEqual(['unreadable SKILL.md']);
    expect(get('nomd').frontmatter.errors).toEqual(['missing SKILL.md']);
    expect(get('big').frontmatter.name).toBe('big');
  });
});

describe('hashDir', () => {
  it("returns 'too-large' for 2001 files", async () => {
    const d = await mkdtemp(join(tmpdir(), 'agent-hub-big-'));
    try {
      await Promise.all(Array.from({ length: 2001 }, (_, i) => writeFile(join(d, `f${i}`), 'x')));
      expect(await hashDir(d)).toBe('too-large');
    } finally {
      await rm(d, { recursive: true, force: true });
    }
  });

  it('does not follow links inside the directory', async () => {
    const d = await mkdtemp(join(tmpdir(), 'agent-hub-lnk-'));
    try {
      await writeFile(join(d, 'SKILL.md'), 'x');
      await symlink('/', join(d, 'root'));
      expect(await hashDir(d)).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      await rm(d, { recursive: true, force: true });
    }
  });
});

describe('parseFrontmatter', () => {
  it('reports errors', () => {
    expect(parseFrontmatter('# hi').errors).toEqual(['missing frontmatter']);
    expect(parseFrontmatter('---\nname: a\n---\n').errors).toEqual(['missing description']);
    expect(parseFrontmatter('---\ndescription: a\n---\n').errors).toEqual(['missing name']);
    expect(parseFrontmatter('---\nname: [oops\n---\n').errors).toEqual(['invalid yaml']);
  });
});
