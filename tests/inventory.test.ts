import { mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildInventory } from '../server/discovery/inventory.js';
import type { Inventory } from '../server/discovery/types.js';
import { makeFakeHome } from './helpers/fakeHome.js';

const md = (n: string, extra = '') => `---\nname: ${n}\ndescription: d\n---\n${extra}\n`;
let cleanup: () => Promise<void>;
let inv: Inventory;
let invDisabled: Inventory;
let home: string;
let ctx: Awaited<ReturnType<typeof makeFakeHome>>['ctx'];

const states = (inv0: Inventory, skill: string, agent: string) => inv0.skills.find((s) => s.name === skill)!.cells[agent]!.states;

beforeAll(async () => {
  const fh = await makeFakeHome({
    '~/.agents/skills/ui-review/SKILL.md': md('ui-review'),
    '~/.agents/skills/neumorphism/SKILL.md': md('neumorphism'),
    '~/.claude/skills/graphify/SKILL.md': md('graphify'),
    '~/.codex/skills/graphify/SKILL.md': md('graphify', 'different'),
    '~/.agents/AGENTS.md': 'shared instructions',
    '~/.agents/.skill-lock.json': JSON.stringify({ skills: { 'ui-review': {} } }),
    '~/.claude/settings.json': JSON.stringify({ enabledPlugins: { 'superpowers@claude-plugins-official': true } }),
    '~/.claude/plugins/cache/claude-plugins-official/superpowers/7.0.2/skills/brainstorming/SKILL.md': md('brainstorming'),
    '~/.gemini/antigravity-acp/builtin/skills/ag-skill/SKILL.md': md('ag-skill'),
  });
  ({ home, ctx, cleanup } = fh);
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
  await symlink('../../.agents/skills/ui-review', join(home, '.claude/skills/ui-review'));
  await symlink('../.agents/AGENTS.md', join(home, '.claude/CLAUDE.md'));
  const ext = join(await realpath(home), 'external-store/monisystem-desk');
  await mkdir(ext, { recursive: true });
  await writeFile(join(ext, 'SKILL.md'), md('monisystem-desk'));
  await symlink(ext, join(home, '.agents/skills/monisystem-desk'));
  await symlink(ext, join(home, '.claude/skills/monisystem-desk'));
  inv = await buildInventory(ctx);

  // codex: duplicate and disabled
  await mkdir(join(home, '.codex/skills/ui-review'), { recursive: true });
  await writeFile(join(home, '.codex/skills/ui-review/SKILL.md'), md('ui-review', 'other'));
  await writeFile(
    join(home, '.codex/config.toml'),
    `[[skills.config]]\npath = "${join(home, '.agents/skills/neumorphism/SKILL.md')}"\nenabled = false\n`,
  );
  invDisabled = await buildInventory(ctx);
});
afterAll(async () => {
  await cleanup();
});

describe('buildInventory', () => {
  it('ui-review: claude linked, codex shared', () => {
    expect(states(inv, 'ui-review', 'claude')).toEqual(['linked']);
    expect(states(inv, 'ui-review', 'codex')).toEqual(['shared']);
  });
  it('graphify: own+variant on both', () => {
    expect(states(inv, 'graphify', 'claude')).toEqual(['own', 'variant']);
    expect(states(inv, 'graphify', 'codex')).toEqual(['own', 'variant']);
  });
  it('neumorphism: claude off, codex shared', () => {
    expect(states(inv, 'neumorphism', 'claude')).toEqual(['off']);
    expect(states(inv, 'neumorphism', 'codex')).toEqual(['shared']);
  });
  it('monisystem-desk external on claude and codex', () => {
    expect(states(inv, 'monisystem-desk', 'claude')).toEqual(['external']);
    expect(states(inv, 'monisystem-desk', 'codex')).toEqual(['external']);
  });
  it('codex sees duplicate when ~/.codex/skills/ui-review is a different real dir', () => {
    expect(states(invDisabled, 'ui-review', 'codex')).toContain('duplicate');
    expect(states(invDisabled, 'ui-review', 'codex')).toContain('own');
  });
  it('codex disabled via skills.config', () => {
    expect(states(invDisabled, 'neumorphism', 'codex')).toEqual(['disabled']);
    expect(invDisabled.skills.find((s) => s.name === 'neumorphism')!.cells['codex']!.copyIds).toHaveLength(1);
  });
  it('superpowers:brainstorming plugin, not writable', () => {
    const c = inv.skills.find((s) => s.name === 'superpowers:brainstorming')!.cells['claude']!;
    expect(c.states).toEqual(['plugin']);
    expect(c.writable).toBe(false);
    expect(states(inv, 'superpowers:brainstorming', 'codex')).toEqual(['off']);
  });
  it('antigravity column writable false, agents present flags', () => {
    expect(inv.skills.find((s) => s.name === 'ag-skill')!.cells['antigravity']).toMatchObject({ states: ['own'], writable: false });
    expect(inv.skills[0]!.cells['antigravity']!.writable).toBe(false);
    expect(inv.agents.find((a) => a.id === 'claude')!.present).toBe(true);
    expect(inv.agents.find((a) => a.id === 'copilot')!.present).toBe(false);
  });
  it('instructions perAgent.claude.isLinkToShared true', () => {
    expect(inv.instructions.perAgent['claude']).toMatchObject({ isLinkToShared: true, exists: true });
    expect(inv.instructions.perAgent['codex']).toMatchObject({ isLinkToShared: false, exists: false });
    expect(inv.instructions.hash).toMatch(/^[0-9a-f]{64}$/);
  });
  it('lockTracked, sorting and generatedAt', () => {
    expect(inv.skills.find((s) => s.name === 'ui-review')!.lockTracked).toBe(true);
    expect(inv.skills.find((s) => s.name === 'graphify')!.lockTracked).toBe(false);
    const names = inv.skills.map((s) => s.name);
    expect(names).toEqual([...names].sort());
    expect(() => new Date(inv.generatedAt).toISOString()).not.toThrow();
  });
  it('home: the home the server works on (the UI shows paths with ~)', () => {
    expect(inv.home).toBe(home);
  });
  it('codex plugin skill disabled via skills.config gives disabled', async () => {
    const fh = await makeFakeHome({
      '~/.codex/plugins/cache/openai-bundled/browser/26.1/skills/b/SKILL.md': md('b'),
    });
    try {
      const skillMd = join(await realpath(fh.home), '.codex/plugins/cache/openai-bundled/browser/26.1/skills/b/SKILL.md');
      await writeFile(
        join(fh.home, '.codex/config.toml'),
        `[plugins."browser@openai-bundled"]\nenabled = true\n[[skills.config]]\npath = "${skillMd}"\nenabled = false\n`,
      );
      expect(states(await buildInventory(fh.ctx), 'browser:b', 'codex')).toEqual(['disabled']);
    } finally {
      await fh.cleanup();
    }
  });
});
