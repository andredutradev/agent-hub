import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readCodexDisabledSkills } from '../server/discovery/codexConfig.js';
import { pluginSkillCopies, readClaudePlugins, readCodexPlugins, readMcpServers } from '../server/discovery/plugins.js';
import { makeFakeHome } from './helpers/fakeHome.js';

const skillMd = (n: string) => `---\nname: ${n}\ndescription: d\n---\nbody\n`;
let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

async function setup() {
  const full = await makeFakeHome({
    '~/.claude/settings.json': JSON.stringify({ enabledPlugins: { 'superpowers@claude-plugins-official': true } }),
    '~/.claude/plugins/cache/claude-plugins-official/superpowers/7.0.2/skills/brainstorming/SKILL.md': skillMd('brainstorming'),
    '~/.claude.json': JSON.stringify({
      mcpServers: { gh: { command: 'npx', args: ['gh-mcp', '--token=abcdef1234567890'] } },
    }),
    '~/.codex/config.toml': [
      '[plugins."browser@openai-bundled"]',
      'enabled = true',
      '[mcp_servers.node_repl]',
      'command = "node"',
      'args = ["repl.js"]',
      '[mcp_servers.node_repl.env]',
      'A = "b"',
      '[[skills.config]]',
      'path = "/x/SKILL.md"',
      'enabled = false',
      '[[skills.config]]',
      'path = "/y/SKILL.md"',
      'enabled = true',
    ].join('\n'),
    '~/.codex/plugins/cache/openai-bundled/browser/26.1/skills/b/SKILL.md': skillMd('b'),
  });
  const inst = join(full.home, '.claude/plugins/cache/claude-plugins-official/superpowers/7.0.2');
  await writeFile(
    join(full.home, '.claude/plugins/installed_plugins.json'),
    JSON.stringify({
      version: 2,
      plugins: {
        'superpowers@claude-plugins-official': [{ scope: 'user', installPath: inst, version: '7.0.2' }],
        'other@mkt': [{ scope: 'user', installPath: '/nonexistent', version: '1' }],
      },
    }),
  );
  cleanup = full.cleanup;
  return full;
}

describe('plugins', () => {
  it('claude plugin listed enabled with version 7.0.2 and skillCount 1', async () => {
    const { ctx } = await setup();
    const ps = await readClaudePlugins(ctx);
    const sp = ps.find((p) => p.id === 'superpowers@claude-plugins-official')!;
    expect(sp).toMatchObject({ agent: 'claude', enabled: true, version: '7.0.2', skillCount: 1, togglable: true });
    expect(ps.find((p) => p.id === 'other@mkt')).toMatchObject({ enabled: false, skillCount: 0 });
  });

  it("plugin skill copy named 'superpowers:brainstorming' read-only", async () => {
    const { ctx } = await setup();
    const copies = await pluginSkillCopies(ctx, await readClaudePlugins(ctx));
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({
      name: 'superpowers:brainstorming',
      isLink: false,
      external: false,
      root: { owner: 'claude', mode: 'read', plugin: 'superpowers@claude-plugins-official' },
    });
    expect(copies[0]!.frontmatter.name).toBe('brainstorming');
  });

  it('plugin installed outside the cache is external', async () => {
    const { ctx } = await setup();
    const outside = await mkdtemp(join(tmpdir(), 'agent-hub-outside-'));
    try {
      await mkdir(join(outside, 'skills/x'), { recursive: true });
      await writeFile(join(outside, 'skills/x/SKILL.md'), skillMd('x'));
      const copies = await pluginSkillCopies(ctx, [
        { agent: 'claude', id: 'local@dir', enabled: true, installPath: outside, skillCount: 1, togglable: true },
      ]);
      expect(copies).toHaveLength(1);
      expect(copies[0]!.external).toBe(true);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("codex plugin browser enabled, skill 'browser:b'", async () => {
    const { ctx } = await setup();
    const ps = await readCodexPlugins(ctx);
    expect(ps).toHaveLength(1);
    expect(ps[0]).toMatchObject({ agent: 'codex', id: 'browser@openai-bundled', enabled: true, version: '26.1', skillCount: 1 });
    const copies = await pluginSkillCopies(ctx, ps);
    expect(copies.map((c) => c.name)).toEqual(['browser:b']);
  });

  it('disabled plugins contribute no skill copies', async () => {
    const { ctx } = await setup();
    const ps = (await readClaudePlugins(ctx)).map((p) => ({ ...p, enabled: false }));
    expect(await pluginSkillCopies(ctx, ps)).toEqual([]);
  });

  it('mcp servers list top-level names with masked commands', async () => {
    const { ctx } = await setup();
    const mcp = await readMcpServers(ctx);
    expect(mcp.map((m) => `${m.agent}:${m.name}`)).toEqual(['claude:gh', 'codex:node_repl']);
    expect(mcp[0]!.command).toContain('npx gh-mcp');
    expect(mcp[0]!.command).not.toContain('abcdef1234567890');
    expect(mcp[1]!.command).toBe('node repl.js');
  });

  it("disabled skills returns ['/x/SKILL.md']", async () => {
    const { ctx } = await setup();
    expect(await readCodexDisabledSkills(ctx)).toEqual(['/x/SKILL.md']);
  });

  it('missing config files yield empty lists, no throw', async () => {
    const { ctx, cleanup: c } = await makeFakeHome({ '~/.claude/settings.json': '{not json', '~/.codex/config.toml': '[[[' });
    cleanup = c;
    expect(await readClaudePlugins(ctx)).toEqual([]);
    expect(await readCodexPlugins(ctx)).toEqual([]);
    expect(await readMcpServers(ctx)).toEqual([]);
    expect(await readCodexDisabledSkills(ctx)).toEqual([]);
    expect(await pluginSkillCopies(ctx, [])).toEqual([]);
  });
});
