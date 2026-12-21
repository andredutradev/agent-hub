import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PolicyError, PathPolicy, validateSkillName } from '../server/security/paths.js';
import { makeFakeHome } from './helpers/fakeHome.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function setup(spec: Parameters<typeof makeFakeHome>[0] = {}) {
  const fh = await makeFakeHome({
    '~/.agents/skills/.keep': '',
    '~/.agents/AGENTS.md': 'x',
    '~/.agents/.skill-lock.json': '{}',
    '~/.claude/skills/synced/x/SKILL.md': 'x',
    '~/.claude/settings.json': '{}',
    '~/.claude/CLAUDE.md': { link: '~/.agents/AGENTS.md' },
    '~/.codex/skills/.system/s/SKILL.md': 'x',
    ...spec,
  });
  cleanups.push(fh.cleanup);
  return { ...fh, policy: new PathPolicy(fh.ctx) };
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof PolicyError) return e.code;
    throw e;
  }
  return 'OK';
}

describe('PathPolicy', () => {
  it('assertWritable accepts new dir inside ~/.agents/skills', async () => {
    const { home, policy } = await setup();
    expect(await policy.assertWritable(join(home, '.agents/skills/new-skill'))).toBe(
      join(home, '.agents/skills/new-skill'),
    );
    // several missing levels
    expect(await policy.assertWritable(join(home, '.agents/skills/a/b/c'))).toBe(join(home, '.agents/skills/a/b/c'));
  });

  it('rejects ../ escape', async () => {
    const { home, policy } = await setup();
    expect(await code(policy.assertWritable(`${home}/.agents/skills/new/../../../etc/x`))).toBe('OUTSIDE_ROOTS');
    expect(await code(policy.assertWritable(`${home}/.agents/skills/../../x`))).toBe('OUTSIDE_ROOTS');
  });

  it('rejects path with NUL and relative paths', async () => {
    const { home, policy } = await setup();
    expect(await code(policy.assertWritable(join(home, '.agents/skills/a\0b')))).toBe('INVALID_PATH');
    expect(await code(policy.assertWritable('.agents/skills/a'))).toBe('INVALID_PATH');
  });

  it('rejects the home directory and siblings of roots', async () => {
    const { home, policy } = await setup();
    expect(await code(policy.assertWritable(home))).toBe('OUTSIDE_ROOTS');
    expect(await code(policy.assertWritable(join(home, '.agents/skills-evil/x')))).toBe('OUTSIDE_ROOTS');
    expect(await code(policy.assertWritable(join(home, 'Documents/x')))).toBe('OUTSIDE_ROOTS');
  });

  it('rejects ~/.claude/skills/synced/x', async () => {
    const { home, policy } = await setup();
    expect(await code(policy.assertWritable(join(home, '.claude/skills/synced/x')))).toBe('READ_ONLY');
    expect(await code(policy.assertWritable(join(home, '.claude/skills/.trash/y')))).toBe('READ_ONLY');
    expect(await code(policy.assertWritable(join(home, '.codex/skills/.system/s')))).toBe('READ_ONLY');
    expect(policy.isReadOnly(join(home, '.claude/skills/synced/x'))).toBe(true);
    expect(policy.isReadOnly(join(home, '.claude/skills/mine'))).toBe(false);
  });

  it('rejects ~/.agents/.skill-lock.json', async () => {
    const { home, policy } = await setup();
    expect(await code(policy.assertWritable(join(home, '.agents/.skill-lock.json')))).toBe('READ_ONLY');
    expect(await code(policy.assertWritable(join(home, '.agents/plugins/marketplace.json')))).toBe('READ_ONLY');
    expect(await code(policy.assertWritable(join(home, '.copilot/x')))).toBe('READ_ONLY');
    expect(await code(policy.assertWritable(join(home, '.claude/plugins/cache/p')))).toBe('READ_ONLY');
  });

  it('accepts the config files and hubDir as write roots', async () => {
    const { home, policy } = await setup();
    await policy.assertWritable(join(home, '.claude/settings.json'));
    await policy.assertWritable(join(home, '.codex/config.toml'));
    await policy.assertWritable(join(home, '.agents/AGENTS.md'));
    await policy.assertWritable(join(home, '.agent-hub/trash/1/manifest.json'));
    await policy.assertWritable(join(home, '.claude/skills/mine/SKILL.md'));
    await policy.assertWritable(join(home, '.codex/skills/mine'));
    expect(await code(policy.assertWritable(join(home, '.claude/other.json')))).toBe('OUTSIDE_ROOTS');
    expect(await code(policy.assertWritable(join(home, '.gemini/antigravity-acp/builtin/skills/a')))).toBe('READ_ONLY');
  });

  it('read-only wins over write when roots overlap', async () => {
    const { home, policy } = await setup();
    // ~/.claude/skills is a write root and ~/.claude/skills/synced a read-only root inside it
    expect(policy.writeRoots).toContain(join(home, '.claude/skills'));
    expect(await code(policy.assertWritable(join(home, '.claude/skills/synced/x/SKILL.md')))).toBe('READ_ONLY');
  });

  it('write root is never the home directory', async () => {
    const { ctx } = await setup();
    const bad = { ...ctx, hubDir: ctx.home };
    expect(() => new PathPolicy(bad)).toThrow(/home/);
  });

  it('rejects writing through link to outside, accepts with allowExternal', async () => {
    const { home, policy } = await setup();
    const repo = await realpath(await mkdtemp(join(tmpdir(), 'agent-hub-repo-')));
    cleanups.push(() => rm(repo, { recursive: true, force: true }));
    await mkdir(join(repo, 'ext'), { recursive: true });
    await writeFile(join(repo, 'ext/SKILL.md'), 'x');
    await symlink(join(repo, 'ext'), join(home, '.agents/skills/ext'));
    const target = join(home, '.agents/skills/ext/SKILL.md');
    expect(await code(policy.assertWritable(target))).toBe('EXTERNAL_NEEDS_CONFIRM');
    expect(await policy.assertWritable(target, { allowExternal: true })).toBe(join(repo, 'ext/SKILL.md'));
    // external target that is read-only stays read-only
    await symlink(join(home, '.claude/skills/synced/x'), join(home, '.agents/skills/ro'));
    expect(await code(policy.assertWritable(join(home, '.agents/skills/ro/SKILL.md'), { allowExternal: true }))).toBe(
      'READ_ONLY',
    );
  });

  it('rejects a dangling link', async () => {
    const { home, policy } = await setup();
    await symlink(join(home, 'nowhere'), join(home, '.agents/skills/dang'));
    expect(await code(policy.assertWritable(join(home, '.agents/skills/dang/SKILL.md')))).toBe('INVALID_PATH');
    expect(await code(policy.assertWritable(join(home, '.agents/skills/dang')))).toBe('INVALID_PATH');
  });

  it('assertLinkPath allows unlinking a link whose target is outside', async () => {
    const { home, policy } = await setup();
    const repo = await realpath(await mkdtemp(join(tmpdir(), 'agent-hub-repo-')));
    cleanups.push(() => rm(repo, { recursive: true, force: true }));
    await symlink(repo, join(home, '.agents/skills/ext'));
    const link = join(home, '.agents/skills/ext');
    expect(await policy.assertLinkPath(link)).toBe(link);
    expect(await code(policy.assertLinkPath(join(home, '.claude/skills/synced/x')))).toBe('READ_ONLY');
    expect(await code(policy.assertLinkPath(join(home, 'Documents/l')))).toBe('OUTSIDE_ROOTS');
    expect(await code(policy.assertLinkPath(`${home}/.agents/skills/a/../../x`))).toBe('OUTSIDE_ROOTS');
  });

  it('R1: agent instructions path is a link-path root only', async () => {
    const { home, policy } = await setup({ '~/.codex/AGENTS.md': 'plain file' });
    const claudeMd = join(home, '.claude/CLAUDE.md');
    expect(await policy.assertLinkPath(claudeMd)).toBe(claudeMd);
    expect(await policy.assertLinkPath(join(home, '.codex/AGENTS.md'))).toBe(join(home, '.codex/AGENTS.md'));
    // writing through the link lands on the shared file, which is a write root
    expect(await policy.assertWritable(claudeMd)).toBe(join(home, '.agents/AGENTS.md'));
    // a regular file at the instructions path is not writable (not a write root)
    expect(await code(policy.assertWritable(join(home, '.codex/AGENTS.md')))).toBe('OUTSIDE_ROOTS');
    // and it is not a directory root for other files
    expect(await code(policy.assertLinkPath(join(home, '.claude/CLAUDE.md/x')))).toBe('OUTSIDE_ROOTS');
    expect(await code(policy.assertLinkPath(join(home, '.claude/other')))).toBe('OUTSIDE_ROOTS');
  });

  it('isInsideKnownRoot', async () => {
    const { home, policy } = await setup();
    expect(policy.isInsideKnownRoot(join(home, '.agents/skills/a'))).toBe(true);
    expect(policy.isInsideKnownRoot(join(home, '.claude/skills/synced/a'))).toBe(true);
    expect(policy.isInsideKnownRoot(join(home, '.gemini/antigravity-acp/builtin/skills/a'))).toBe(true);
    expect(policy.isInsideKnownRoot(join(home, '.claude/plugins/cache/a'))).toBe(true);
    expect(policy.isInsideKnownRoot(join(home, 'dev/repo/skill'))).toBe(false);
    expect(policy.isInsideKnownRoot('/tmp/x')).toBe(false);
  });
});

describe('validateSkillName', () => {
  it('accepts valid names', () => {
    expect(() => validateSkillName('ui-review')).not.toThrow();
    expect(() => validateSkillName('a1')).not.toThrow();
    expect(() => validateSkillName('a'.repeat(64))).not.toThrow();
  });
  it('rejects invalid names', () => {
    for (const n of ['UI', '-x', 'a/b', '..', 'a'.repeat(65), '', 'a\0b', 'a b', 'a\\b', 'a\n'])
      expect(() => validateSkillName(n), JSON.stringify(n)).toThrow(/InvalidName|inválido/);
  });
});
