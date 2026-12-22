import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findHealthIssues } from '../server/discovery/health.js';
import { buildInventory } from '../server/discovery/inventory.js';
import type { HealthIssue } from '../server/discovery/types.js';
import { makeFakeHome } from './helpers/fakeHome.js';

const md = (n: string) => `---\nname: ${n}\ndescription: d\n---\nbody\n`;
const SECRET = ['sk', 'abcdefghijklmnopqrstuvwxyz0123456789ABCD'].join('-'); // fake key, split so secret scanners skip it
let cleanup: () => Promise<void>;
let home: string;
let issues: HealthIssue[];
let again: HealthIssue[];

const of = (kind: HealthIssue['kind']) => issues.filter((i) => i.kind === kind);

beforeAll(async () => {
  const fh = await makeFakeHome({
    '~/.agents/skills/ui-review/SKILL.md': md('ui-review'),
    '~/.agents/skills/neumorphism/SKILL.md': md('Neumorphism / Soft UI'),
    '~/.agents/skills/nofm/SKILL.md': 'no frontmatter here\n',
    '~/.agents/skills/ok/SKILL.md': md('ok'),
    '~/.agents/skills/ok.bak/SKILL.md': md('ok.bak'),
    '~/.agents/skills/old-copy.bak-123': 'x',
    '~/.agents/AGENTS.md': 'shared',
    '~/.claude/CLAUDE.md.bak': 'x',
    '~/.codex/config.toml.old': 'x',
    '~/.codex/AGENTS.md': 'not a link',
    '~/.codex/config.toml': 'model = "m"\n[shell_environment_policy.set]\nNODE_REPL_TRUSTED_BROWSER_CLIENT_SHA256S = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"\n[hooks.state."x"]\ntrusted_hash = "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"\n',
    '~/.claude/skills/graphify/SKILL.md': md('graphify'),
    '~/.codex/skills/graphify/SKILL.md': md('graphify'),
    '~/.codex/skills/dup/SKILL.md': md('dup'),
    '~/.agents/skills/dup/SKILL.md': md('dup'),
    '~/.claude/settings.json': JSON.stringify({ enabledPlugins: { 'superpowers@claude-plugins-official': true }, env: { API_KEY: SECRET } }, null, 2),
    '~/.claude/plugins/cache/claude-plugins-official/superpowers/7.0.2/skills/brainstorming/SKILL.md': md('brainstorming'),
  });
  home = fh.home;
  cleanup = fh.cleanup;
  await writeFile(
    join(home, '.claude/plugins/installed_plugins.json'),
    JSON.stringify({
      plugins: {
        'superpowers@claude-plugins-official': [
          { installPath: join(home, '.claude/plugins/cache/claude-plugins-official/superpowers/7.0.2'), version: '7.0.2' },
        ],
      },
    }),
  );
  await symlink('../.agents/skills/nowhere', join(home, '.claude/skills/ghost'));
  await mkdir(join(home, '.claude/skills/nodoc'), { recursive: true });
  await mkdir(join(home, '.claude/skills/dup-b'), { recursive: true });
  const inv = await buildInventory(fh.ctx);
  issues = await findHealthIssues(inv, fh.ctx);
  again = await findHealthIssues(await buildInventory(fh.ctx), fh.ctx);
});
afterAll(async () => {
  await cleanup();
});

describe('findHealthIssues', () => {
  it('detects broken links as fixable errors', () => {
    const [i] = of('broken-link');
    expect(i).toMatchObject({ severity: 'error', fixable: true, paths: [join(home, '.claude/skills/ghost')] });
    expect(of('invalid-frontmatter').some((x) => x.paths[0]!.endsWith('/ghost'))).toBe(false);
  });

  it('detects duplicates per (skill, agent)', () => {
    const d = of('duplicate');
    expect(d.length).toBeGreaterThanOrEqual(1);
    expect(d[0]).toMatchObject({ severity: 'warn', fixable: false });
    expect(d[0]!.paths.length).toBe(2);
    expect(d[0]!.title).toBe('Duplicada em Codex: dup');
  });

  it('merges duplicates seen by several agents into one issue naming all agents', async () => {
    const fh = await makeFakeHome({
      '~/.agents/skills/dup/SKILL.md': md('dup'),
      '~/.codex/skills/dup/SKILL.md': md('dup'),
    });
    try {
      const inv = await buildInventory(fh.ctx);
      const skill = inv.skills.find((s) => s.name === 'dup')!;
      skill.cells['claude'] = { ...skill.cells['codex']!, states: ['duplicate'] };
      const got = (await findHealthIssues(inv, fh.ctx)).filter((i) => i.kind === 'duplicate');
      expect(got).toHaveLength(1);
      expect(got[0]!.title).toBe('Duplicada em Claude Code, Codex: dup');
      expect(got[0]!.paths.slice().sort()).toEqual(
        [join(fh.home, '.agents/skills/dup'), join(fh.home, '.codex/skills/dup')].sort(),
      );
    } finally {
      await fh.cleanup();
    }
  });

  it('detects invalid frontmatter', () => {
    const paths = of('invalid-frontmatter').map((i) => i.paths[0]);
    expect(paths).toContain(join(home, '.agents/skills/nofm'));
    expect(paths).toContain(join(home, '.claude/skills/nodoc'));
    expect(of('invalid-frontmatter')[0]!.severity).toBe('warn');
  });

  it('detects name mismatch case-sensitively, not for plugin dir names', () => {
    const m = of('name-mismatch');
    expect(m.map((i) => i.paths[0])).toEqual([join(home, '.agents/skills/neumorphism')]);
    expect(m[0]).toMatchObject({ severity: 'info', fixable: false });
  });

  it('detects stray backups; fixable only inside write roots', () => {
    const s = of('stray-backup');
    const byPath = (p: string) => s.find((i) => i.paths[0] === join(home, p));
    expect(byPath('.agents/skills/old-copy.bak-123')).toMatchObject({ fixable: true, severity: 'info' });
    expect(byPath('.claude/CLAUDE.md.bak')).toMatchObject({ fixable: false });
    expect(byPath('.codex/config.toml.old')).toMatchObject({ fixable: false });
    expect(byPath('.agents/skills/ok.bak')).toBeUndefined(); // directories are not files
  });

  it('detects secrets in config without leaking them', () => {
    const [i] = of('secret-in-config');
    expect(i).toMatchObject({ severity: 'error', fixable: false, paths: [join(home, '.claude/settings.json')] });
    expect(i!.detail).not.toContain(SECRET);
    expect(i!.detail).toContain('••••');
    expect(JSON.stringify(i)).not.toContain(SECRET);
  });

  it('does not report fingerprints in config.toml as secrets', () => {
    expect(of('secret-in-config').map((i) => i.paths[0])).toEqual([join(home, '.claude/settings.json')]);
  });

  it('detects instructions not linked to shared', () => {
    const l = of('instructions-unlinked');
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ severity: 'warn', fixable: true, paths: [join(home, '.codex/AGENTS.md')] });
  });

  it('ids are stable across two runs, unique, and sorted by severity', () => {
    expect(again.map((i) => i.id)).toEqual(issues.map((i) => i.id));
    expect(new Set(issues.map((i) => i.id)).size).toBe(issues.length);
    const rank = { error: 0, warn: 1, info: 2 };
    const ranks = issues.map((i) => rank[i.severity]);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(issues[0]!.id).toBe(`${issues[0]!.kind}:${issues[0]!.paths.join('|')}`);
  });
});
