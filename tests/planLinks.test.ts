import { lstat, mkdir, readFile, readlink, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildInventory } from '../server/discovery/inventory.js';
import type { Inventory } from '../server/discovery/types.js';
import { PlanError } from '../server/ops/errors.js';
import { Executor } from '../server/ops/executor.js';
import { PlanState } from '../server/ops/planLinks.js';
import { planOps } from '../server/ops/planner.js';
import type { OpRequest, Plan } from '../server/ops/types.js';
import { makeFakeHome } from './helpers/fakeHome.js';

const md = (n: string, extra = '') => `---\nname: ${n}\ndescription: d\n---\n${extra}\n`;

/** Never runs the real codex binary (it would read the real ~/.codex). */
const noCodex = async (): Promise<string> => {
  throw new Error('codex not run in tests');
};

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** The fake home of the inventory tests (Task 6). */
async function setup(extra: Record<string, string> = {}) {
  const fh = await makeFakeHome({
    '~/.agents/skills/ui-review/SKILL.md': md('ui-review'),
    '~/.agents/skills/neumorphism/SKILL.md': md('neumorphism'),
    '~/.agents/skills/seo-review/SKILL.md': md('seo-review'),
    '~/.claude/skills/graphify/SKILL.md': md('graphify'),
    '~/.codex/skills/graphify/SKILL.md': md('graphify', 'different'),
    '~/.agents/AGENTS.md': 'shared instructions',
    '~/.agents/.skill-lock.json': JSON.stringify({ skills: { 'ui-review': {} } }),
    '~/.claude/settings.json': JSON.stringify({ enabledPlugins: { 'superpowers@claude-plugins-official': true } }),
    '~/.claude/plugins/cache/claude-plugins-official/superpowers/7.0.2/skills/brainstorming/SKILL.md': md('brainstorming'),
    ...extra,
  });
  cleanups.push(fh.cleanup);
  const { home, ctx } = fh;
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
  await symlink(join(home, '.agents/skills/ui-review'), join(home, '.claude/skills/ui-review'));
  const ext = join(await realpath(home), 'external-store/monisystem-desk');
  await mkdir(ext, { recursive: true });
  await writeFile(join(ext, 'SKILL.md'), md('monisystem-desk'));
  await symlink(ext, join(home, '.agents/skills/monisystem-desk'));
  await symlink(ext, join(home, '.claude/skills/monisystem-desk'));
  const p = (rel: string) => join(home, rel);
  return { home, ctx, p, ext };
}

type Env = Awaited<ReturnType<typeof setup>>;

const copyId = (inv: Inventory, skill: string, path: string) =>
  inv.skills.find((s) => s.name === skill)!.copies.find((c) => c.path === path)!.id;
const states = (inv: Inventory, skill: string, agent: string) =>
  inv.skills.find((s) => s.name === skill)?.cells[agent]?.states;

async function planErr(reqs: OpRequest[], env: Env): Promise<PlanError> {
  try {
    await planOps(reqs, env.ctx);
  } catch (e) {
    expect(e).toBeInstanceOf(PlanError);
    return e as PlanError;
  }
  throw new Error('expected PlanError');
}

const exists = (p: string) => lstat(p).then(
  () => true,
  () => false,
);

describe('planOps: link and folder operations', () => {
  it('activate neumorphism for claude → one symlink step', async () => {
    const env = await setup();
    const plan = await planOps([{ op: 'activate', skill: 'neumorphism', agent: 'claude' }], env.ctx);
    expect(plan.steps).toEqual([
      { kind: 'symlink', link: env.p('.claude/skills/neumorphism'), target: env.p('.agents/skills/neumorphism') },
    ]);
    expect(plan.title).toBe('Ativar neumorphism no Claude Code');
    expect(plan.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(plan.requests).toEqual([{ op: 'activate', skill: 'neumorphism', agent: 'claude' }]);
    expect(plan.fingerprint[env.p('.claude/skills/neumorphism')]).toBe('absent');
    expect(plan.warnings).toEqual([]);
  });

  it('deactivate ui-review for codex → writeFile config with [[skills.config]] and codexVerify expectVisible false', async () => {
    const env = await setup({ '~/.codex/config.toml': 'model = "o3"\n' });
    const plan = await planOps([{ op: 'deactivate', skill: 'ui-review', agent: 'codex' }], env.ctx);
    const skillMd = env.p('.agents/skills/ui-review/SKILL.md');
    expect(plan.steps).toEqual([
      {
        kind: 'writeFile',
        path: env.p('.codex/config.toml'),
        content: `model = "o3"\n\n[[skills.config]]\npath = "${skillMd}"\nenabled = false\n`,
      },
    ]);
    expect(plan.codexVerify).toEqual([{ skillMd, expectVisible: false }]);
    expect(plan.fingerprint[env.p('.codex/config.toml')]).toMatch(/^file:/);
    expect(plan.title).toBe('Desativar ui-review no Codex');
  });

  it('activate a disabled skill for codex → removes the block, codexVerify expectVisible true', async () => {
    const skillMd = (h: string) => join(h, '.agents/skills/neumorphism/SKILL.md');
    const env = await setup();
    await writeFile(env.p('.codex/config.toml'), `[[skills.config]]\npath = "${skillMd(env.home)}"\nenabled = false\n`);
    const plan = await planOps([{ op: 'activate', skill: 'neumorphism', agent: 'codex' }], env.ctx);
    expect(plan.steps).toEqual([{ kind: 'writeFile', path: env.p('.codex/config.toml'), content: '' }]);
    expect(plan.codexVerify).toEqual([{ skillMd: skillMd(env.home), expectVisible: true }]);
  });

  it('activate ui-review for codex while shared → ALREADY_ACTIVE', async () => {
    const env = await setup();
    expect((await planErr([{ op: 'activate', skill: 'ui-review', agent: 'codex' }], env)).code).toBe('ALREADY_ACTIVE');
  });

  it('activate graphify for claude → NOT_SHARED with suggest promote', async () => {
    const env = await setup();
    const inv = await buildInventory(env.ctx);
    const e = await planErr([{ op: 'activate', skill: 'graphify', agent: 'claude' }], env);
    expect(e.code).toBe('NOT_SHARED');
    expect(e.suggest).toEqual({ op: 'promote', copyId: copyId(inv, 'graphify', env.p('.claude/skills/graphify')) });
  });

  it('activate for a read-only agent → READ_ONLY_AGENT', async () => {
    const env = await setup();
    expect((await planErr([{ op: 'activate', skill: 'neumorphism', agent: 'antigravity' }], env)).code).toBe(
      'READ_ONLY_AGENT',
    );
  });

  it('deactivate: claude link → unlink; own → IS_OWN suggest remove; plugin → IS_PLUGIN', async () => {
    const env = await setup();
    const inv = await buildInventory(env.ctx);
    const plan = await planOps([{ op: 'deactivate', skill: 'ui-review', agent: 'claude' }], env.ctx);
    expect(plan.steps).toEqual([{ kind: 'unlink', link: env.p('.claude/skills/ui-review') }]);
    const own = await planErr([{ op: 'deactivate', skill: 'graphify', agent: 'claude' }], env);
    expect(own.code).toBe('IS_OWN');
    expect(own.suggest).toEqual({ op: 'remove', copyId: copyId(inv, 'graphify', env.p('.claude/skills/graphify')) });
    expect((await planErr([{ op: 'deactivate', skill: 'superpowers:brainstorming', agent: 'claude' }], env)).code).toBe(
      'IS_PLUGIN',
    );
  });

  it('promote claude graphify → move to shared + symlink back', async () => {
    const env = await setup();
    await rm(env.p('.codex/skills/graphify'), { recursive: true });
    const inv = await buildInventory(env.ctx);
    const plan = await planOps([{ op: 'promote', copyId: copyId(inv, 'graphify', env.p('.claude/skills/graphify')) }], env.ctx);
    expect(plan.steps).toEqual([
      { kind: 'move', from: env.p('.claude/skills/graphify'), to: env.p('.agents/skills/graphify') },
      { kind: 'symlink', link: env.p('.claude/skills/graphify'), target: env.p('.agents/skills/graphify') },
    ]);
    await new Executor(env.ctx, { verifyRunner: noCodex }).execute(plan);
    const after = await buildInventory(env.ctx);
    expect(states(after, 'graphify', 'claude')).toEqual(['linked']);
    expect(states(after, 'graphify', 'codex')).toEqual(['shared']);
  });

  it('promote codex graphify blocked when shared graphify exists → NAME_TAKEN', async () => {
    const env = await setup({ '~/.agents/skills/graphify/SKILL.md': md('graphify') });
    const inv = await buildInventory(env.ctx);
    const id = copyId(inv, 'graphify', env.p('.codex/skills/graphify'));
    const e = await planErr([{ op: 'promote', copyId: id }], env);
    expect(e.code).toBe('NAME_TAKEN');
    expect(e.suggest).toMatchObject({ op: 'rename', copyId: id });
  });

  it("makeOwn ui-review for codex → unlink claude link + move + warning 'Claude Code perde acesso'", async () => {
    const env = await setup();
    const plan = await planOps([{ op: 'makeOwn', skill: 'ui-review', agent: 'codex' }], env.ctx);
    expect(plan.steps).toEqual([
      { kind: 'move', from: env.p('.agents/skills/ui-review'), to: env.p('.codex/skills/ui-review') },
      { kind: 'unlink', link: env.p('.claude/skills/ui-review') },
    ]);
    expect(plan.warnings).toContain('Claude Code perde acesso a ui-review');
    expect(plan.title).toBe('Tornar ui-review própria do Codex');

    await new Executor(env.ctx, { verifyRunner: noCodex }).execute(plan);
    const after = await buildInventory(env.ctx);
    expect(states(after, 'ui-review', 'codex')).toEqual(['own']);
    expect(states(after, 'ui-review', 'claude')).toEqual(['off']);
    expect(await exists(env.p('.agents/skills/ui-review'))).toBe(false);
  });

  it('makeOwn ui-review for claude → unlink own link, move into its place, codex loses access and its block', async () => {
    const env = await setup();
    const skillMd = env.p('.agents/skills/ui-review/SKILL.md');
    await writeFile(env.p('.codex/config.toml'), `[[skills.config]]\npath = "${skillMd}"\nenabled = false\n`);
    const plan = await planOps([{ op: 'makeOwn', skill: 'ui-review', agent: 'claude' }], env.ctx);
    expect(plan.steps).toEqual([
      { kind: 'unlink', link: env.p('.claude/skills/ui-review') },
      { kind: 'move', from: env.p('.agents/skills/ui-review'), to: env.p('.claude/skills/ui-review') },
      { kind: 'writeFile', path: env.p('.codex/config.toml'), content: '' },
    ]);
    expect(plan.warnings).toContain('Codex perde acesso a ui-review');

    await new Executor(env.ctx, { verifyRunner: noCodex }).execute(plan);
    const after = await buildInventory(env.ctx);
    expect(states(after, 'ui-review', 'claude')).toEqual(['own']);
    expect(states(after, 'ui-review', 'codex')).toEqual(['off']);
  });

  it('remove shared ui-review → trash + unlink of claude link', async () => {
    const env = await setup();
    const inv = await buildInventory(env.ctx);
    const plan = await planOps([{ op: 'remove', copyId: copyId(inv, 'ui-review', env.p('.agents/skills/ui-review')) }], env.ctx);
    expect(plan.steps).toEqual([
      { kind: 'trash', path: env.p('.agents/skills/ui-review') },
      { kind: 'unlink', link: env.p('.claude/skills/ui-review') },
    ]);
    expect(plan.title).toBe('Remover ui-review');

    await new Executor(env.ctx, { verifyRunner: noCodex }).execute(plan);
    const after = await buildInventory(env.ctx);
    expect(after.skills.find((s) => s.name === 'ui-review')).toBeUndefined();
    expect(await exists(env.p('.claude/skills/ui-review'))).toBe(false);
  });

  it('remove monisystem-desk link → trash of link only', async () => {
    const env = await setup();
    const inv = await buildInventory(env.ctx);
    const plan = await planOps(
      [{ op: 'remove', copyId: copyId(inv, 'monisystem-desk', env.p('.agents/skills/monisystem-desk')) }],
      env.ctx,
    );
    expect(plan.steps).toEqual([{ kind: 'trash', path: env.p('.agents/skills/monisystem-desk') }]);
    expect(JSON.stringify(plan.steps)).not.toContain('external-store');

    await new Executor(env.ctx, { verifyRunner: noCodex }).execute(plan);
    expect(await readFile(join(env.ext, 'SKILL.md'), 'utf8')).toBe(md('monisystem-desk'));
    expect(await readlink(env.p('.claude/skills/monisystem-desk'))).toBe(env.ext);
    expect(await exists(env.p('.agents/skills/monisystem-desk'))).toBe(false);
  });

  it('remove of a shared link also unlinks the links that point at it (no broken link left)', async () => {
    const env = await setup();
    await unlink(env.p('.claude/skills/monisystem-desk'));
    await symlink(env.p('.agents/skills/monisystem-desk'), env.p('.claude/skills/monisystem-desk'));
    const inv = await buildInventory(env.ctx);
    const plan = await planOps(
      [{ op: 'remove', copyId: copyId(inv, 'monisystem-desk', env.p('.agents/skills/monisystem-desk')) }],
      env.ctx,
    );
    expect(plan.steps).toEqual([
      { kind: 'trash', path: env.p('.agents/skills/monisystem-desk') },
      { kind: 'unlink', link: env.p('.claude/skills/monisystem-desk') },
    ]);
    await new Executor(env.ctx, { verifyRunner: noCodex }).execute(plan);
    const after = await buildInventory(env.ctx);
    expect(after.skills.find((s) => s.name === 'monisystem-desk')).toBeUndefined();
    expect(after.skills.some((s) => Object.values(s.cells).some((c) => c.states.includes('broken')))).toBe(false);
    expect(await readFile(join(env.ext, 'SKILL.md'), 'utf8')).toBe(md('monisystem-desk'));
  });

  it('makeOwn of an external shared link keeps a Claude link that points straight at the external folder', async () => {
    const env = await setup();
    const plan = await planOps([{ op: 'makeOwn', skill: 'monisystem-desk', agent: 'codex' }], env.ctx);
    expect(plan.steps).toEqual([
      { kind: 'move', from: env.p('.agents/skills/monisystem-desk'), to: env.p('.codex/skills/monisystem-desk') },
    ]);
    expect(plan.warnings).not.toContain('Claude Code perde acesso a monisystem-desk');
    await new Executor(env.ctx, { verifyRunner: noCodex }).execute(plan);
    expect(await readlink(env.p('.claude/skills/monisystem-desk'))).toBe(env.ext);
    const after = await buildInventory(env.ctx);
    expect(states(after, 'monisystem-desk', 'claude')).toEqual(['external']);
    expect(states(after, 'monisystem-desk', 'codex')).toEqual(['external']);
  });

  it('config.toml changed after the planner read it → execute is STALE', async () => {
    const env = await setup({ '~/.codex/config.toml': 'model = "o3"\n' });
    class EditAfterRead extends PlanState {
      override async text(path: string): Promise<string> {
        const t = await super.text(path);
        await writeFile(path, `${t}# editado por outro programa\n`);
        return t;
      }
    }
    const plan = await planOps([{ op: 'deactivate', skill: 'ui-review', agent: 'codex' }], env.ctx, {
      state: new EditAfterRead(),
    });
    await expect(new Executor(env.ctx, { verifyRunner: noCodex }).execute(plan)).rejects.toMatchObject({ code: 'STALE' });
    expect(await readFile(env.p('.codex/config.toml'), 'utf8')).toContain('# editado por outro programa');
  });

  it('remove removes Codex disable blocks that point to the removed folder', async () => {
    const env = await setup();
    const skillMd = env.p('.agents/skills/neumorphism/SKILL.md');
    await writeFile(env.p('.codex/config.toml'), `a = 1\n\n[[skills.config]]\npath = "${skillMd}"\nenabled = false\n`);
    const inv = await buildInventory(env.ctx);
    const plan = await planOps([{ op: 'remove', copyId: copyId(inv, 'neumorphism', env.p('.agents/skills/neumorphism')) }], env.ctx);
    expect(plan.steps).toEqual([
      { kind: 'trash', path: env.p('.agents/skills/neumorphism') },
      { kind: 'writeFile', path: env.p('.codex/config.toml'), content: 'a = 1\n' },
    ]);
  });

  it('copyTo: codex graphify to shared → copyDir; to claude → NAME_TAKEN', async () => {
    const env = await setup();
    const inv = await buildInventory(env.ctx);
    const id = copyId(inv, 'graphify', env.p('.codex/skills/graphify'));
    const plan = await planOps([{ op: 'copyTo', copyId: id, agent: 'shared' }], env.ctx);
    expect(plan.steps).toEqual([
      { kind: 'copyDir', from: env.p('.codex/skills/graphify'), to: env.p('.agents/skills/graphify') },
    ]);
    expect((await planErr([{ op: 'copyTo', copyId: id, agent: 'claude' }], env)).code).toBe('NAME_TAKEN');
  });

  it('batch: activate two skills → single plan, 2 steps', async () => {
    const env = await setup();
    const plan = await planOps(
      [
        { op: 'activate', skill: 'neumorphism', agent: 'claude' },
        { op: 'activate', skill: 'seo-review', agent: 'claude' },
      ],
      env.ctx,
    );
    expect(plan.steps.map((s) => s.kind)).toEqual(['symlink', 'symlink']);
    expect(plan.title).toBe('2 operações');
    expect(plan.requests).toHaveLength(2);
    await new Executor(env.ctx, { verifyRunner: noCodex }).execute(plan);
    const after = await buildInventory(env.ctx);
    expect(states(after, 'neumorphism', 'claude')).toEqual(['linked']);
    expect(states(after, 'seo-review', 'claude')).toEqual(['linked']);
  });

  it('batch: two codex config edits merge into one writeFile with the chained text', async () => {
    const env = await setup();
    const plan = await planOps(
      [
        { op: 'deactivate', skill: 'ui-review', agent: 'codex' },
        { op: 'deactivate', skill: 'neumorphism', agent: 'codex' },
      ],
      env.ctx,
    );
    expect(plan.steps).toHaveLength(1);
    const content = (plan.steps[0] as Extract<Plan['steps'][number], { kind: 'writeFile' }>).content;
    expect(content).toContain(env.p('.agents/skills/ui-review/SKILL.md'));
    expect(content).toContain(env.p('.agents/skills/neumorphism/SKILL.md'));
    expect(plan.codexVerify).toHaveLength(2);
    await new Executor(env.ctx, { verifyRunner: noCodex }).execute(plan);
    const after = await buildInventory(env.ctx);
    expect(states(after, 'ui-review', 'codex')).toEqual(['disabled']);
    expect(states(after, 'neumorphism', 'codex')).toEqual(['disabled']);
  });

  it('batch conflict: remove + activate same skill → CONFLICT', async () => {
    const env = await setup();
    const inv = await buildInventory(env.ctx);
    const e = await planErr(
      [
        { op: 'remove', copyId: copyId(inv, 'neumorphism', env.p('.agents/skills/neumorphism')) },
        { op: 'activate', skill: 'neumorphism', agent: 'claude' },
      ],
      env,
    );
    expect(e.code).toBe('CONFLICT');
  });

  it('lock-tracked skill → warning present', async () => {
    const env = await setup();
    const inv = await buildInventory(env.ctx);
    const plan = await planOps([{ op: 'remove', copyId: copyId(inv, 'ui-review', env.p('.agents/skills/ui-review')) }], env.ctx);
    expect(plan.warnings).toContain('ui-review está registrada no npx skills; o registro ficará desatualizado');
  });

  it('superpowers:brainstorming remove → READ_ONLY', async () => {
    const env = await setup();
    const inv = await buildInventory(env.ctx);
    const id = inv.skills.find((s) => s.name === 'superpowers:brainstorming')!.copies[0]!.id;
    expect((await planErr([{ op: 'remove', copyId: id }], env)).code).toBe('READ_ONLY');
  });

  it('makeOwn plan goes STALE when a touched folder changes before execute', async () => {
    const env = await setup();
    const plan = await planOps([{ op: 'makeOwn', skill: 'ui-review', agent: 'codex' }], env.ctx);
    expect(Object.keys(plan.fingerprint).sort()).toEqual(
      [env.p('.agents/skills/ui-review'), env.p('.codex/skills/ui-review'), env.p('.claude/skills/ui-review')].sort(),
    );
    await writeFile(env.p('.agents/skills/ui-review/SKILL.md'), 'mudou');
    await expect(new Executor(env.ctx, { verifyRunner: noCodex }).execute(plan)).rejects.toMatchObject({ code: 'STALE' });
  });
});
