import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readlink, realpath, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findHealthIssues } from '../server/discovery/health.js';
import { buildInventory } from '../server/discovery/inventory.js';
import type { Inventory } from '../server/discovery/types.js';
import { TrashStore } from '../server/fsops/trash.js';
import { PlanError } from '../server/ops/errors.js';
import { Executor } from '../server/ops/executor.js';
import { planOps } from '../server/ops/planner.js';
import type { OpRequest, Plan } from '../server/ops/types.js';
import { InvalidName } from '../server/security/paths.js';
import { makeFakeHome } from './helpers/fakeHome.js';

const md = (n: string, extra = '') => `---\nname: ${n}\ndescription: d\n---\n${extra}\n`;
const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const CODEX_TOML = 'model = "o3"\n\n# plugins\n[plugins."github@openai-curated"]\nenabled = true # keep\n';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** Never runs the real codex binary. */
const noCodex = async () => {
  throw new Error('codex not run in tests');
};
const exec = (env: Env) => new Executor(env.ctx, { verifyRunner: noCodex });

async function setup(extra: Record<string, string> = {}) {
  const fh = await makeFakeHome({
    '~/.agents/skills/ui-review/SKILL.md': '---\nname: ui-review\ndescription: Revisa UI\n---\n\n# UI\nname: not this one\n',
    '~/.agents/skills/ui-review/ref/a.md': 'a',
    '~/.agents/skills/seo-review/SKILL.md': md('seo-review'),
    '~/.claude/skills/graphify/SKILL.md': md('graphify'),
    '~/.agents/AGENTS.md': 'shared instructions\n',
    '~/.agents/.skill-lock.json': '{}',
    '~/.codex/AGENTS.md': 'old codex instructions\n',
    '~/.codex/config.toml': CODEX_TOML,
    '~/.claude/settings.json': JSON.stringify(
      { model: 'opus', enabledPlugins: { 'superpowers@claude-plugins-official': true, 'other@x': false } },
      null,
      2,
    ) + '\n',
    '~/.claude/plugins/cache/claude-plugins-official/superpowers/7.0.2/skills/brainstorming/SKILL.md': md('brainstorming'),
    '~/.codex/plugins/cache/openai-curated/github/1.0.0/skills/gh/SKILL.md': md('gh'),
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
        'other@x': [{ installPath: join(home, '.claude/plugins/cache/x/other/1.0.0'), version: '1.0.0' }],
      },
    }),
  );
  await symlink(join(home, '.agents/skills/ui-review'), join(home, '.claude/skills/ui-review'));
  await symlink(join(home, '.agents/AGENTS.md'), join(home, '.claude/CLAUDE.md'));
  const ext = join(await realpath(home), 'dev/repo/.agents/skills/monisystem-desk');
  await mkdir(ext, { recursive: true });
  await writeFile(join(ext, 'SKILL.md'), md('monisystem-desk'));
  await symlink(ext, join(home, '.claude/skills/monisystem-desk'));
  const p = (rel: string) => join(home, rel);
  return { home, ctx, p, ext };
}
type Env = Awaited<ReturnType<typeof setup>>;

const copyId = (inv: Inventory, skill: string, path: string) =>
  inv.skills.find((s) => s.name === skill)!.copies.find((c) => c.path === path)!.id;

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
const writes = (plan: Plan) => plan.steps.filter((s) => s.kind === 'writeFile');

describe('create', () => {
  it("create rejects 'Bad Name'", async () => {
    const env = await setup();
    await expect(planOps([{ op: 'create', name: 'Bad Name', owner: 'shared', description: 'x' }], env.ctx)).rejects.toBeInstanceOf(
      InvalidName,
    );
  });

  it('create writes template with name', async () => {
    const env = await setup();
    const plan = await planOps([{ op: 'create', name: 'nova', owner: 'shared', description: 'Faz algo útil' }], env.ctx);
    const dir = env.p('.agents/skills/nova');
    const content =
      '---\nname: nova\ndescription: Faz algo útil\n---\n\n# nova\n\nDescreva aqui quando e como usar esta skill.\n';
    expect(plan.steps).toEqual([
      { kind: 'mkdir', path: dir },
      { kind: 'writeFile', path: join(dir, 'SKILL.md'), content },
    ]);
    await exec(env).execute(plan);
    expect(await readFile(join(dir, 'SKILL.md'), 'utf8')).toBe(content);
    const inv = await buildInventory(env.ctx);
    expect(inv.skills.find((s) => s.name === 'nova')!.copies[0]!.frontmatter).toEqual({
      name: 'nova',
      description: 'Faz algo útil',
      errors: [],
    });
  });

  it("create for an agent uses the agent's first write root; refusals", async () => {
    const env = await setup();
    const plan = await planOps([{ op: 'create', name: 'minha', owner: 'claude', description: 'd' }], env.ctx);
    expect(plan.steps[0]).toEqual({ kind: 'mkdir', path: env.p('.claude/skills/minha') });
    expect((await planErr([{ op: 'create', name: 'graphify', owner: 'claude', description: 'd' }], env)).code).toBe('NAME_TAKEN');
    expect((await planErr([{ op: 'create', name: 'x', owner: 'antigravity', description: 'd' }], env)).code).toBe('READ_ONLY_AGENT');
    expect((await planErr([{ op: 'create', name: 'x', owner: 'shared', description: '  ' }], env)).code).toBe('INVALID_INPUT');
    expect((await planErr([{ op: 'create', name: 'x', owner: 'shared', description: 'a\nb' }], env)).code).toBe('INVALID_INPUT');
    expect((await planErr([{ op: 'create', name: 'x', owner: 'shared', description: 'a: b' }], env)).code).toBe('INVALID_INPUT');
  });

  it('the same new folder twice in one batch → CONFLICT', async () => {
    const env = await setup();
    const req: OpRequest = { op: 'create', name: 'nova', owner: 'shared', description: 'd' };
    expect((await planErr([req, req], env)).code).toBe('CONFLICT');
  });
});

describe('rename', () => {
  it('rename relinks claude link and rewrites name:', async () => {
    const env = await setup();
    const old = env.p('.agents/skills/ui-review');
    const neu = env.p('.agents/skills/ui-check');
    await writeFile(env.p('.codex/config.toml'), `${CODEX_TOML}\n[[skills.config]]\npath = "${old}/SKILL.md"\nenabled = false\n`);
    const inv = await buildInventory(env.ctx);
    const plan = await planOps([{ op: 'rename', copyId: copyId(inv, 'ui-review', old), newName: 'ui-check' }], env.ctx);
    const skillMd = '---\nname: ui-check\ndescription: Revisa UI\n---\n\n# UI\nname: not this one\n';
    expect(plan.steps).toEqual([
      { kind: 'move', from: old, to: neu },
      { kind: 'writeFile', path: join(neu, 'SKILL.md'), content: skillMd },
      { kind: 'unlink', link: env.p('.claude/skills/ui-review') },
      { kind: 'symlink', link: env.p('.claude/skills/ui-check'), target: neu },
      {
        kind: 'writeFile',
        path: env.p('.codex/config.toml'),
        content: `${CODEX_TOML}\n[[skills.config]]\npath = "${neu}/SKILL.md"\nenabled = false\n`,
      },
    ]);
    expect(plan.fingerprint[join(old, 'SKILL.md')]).toMatch(/^file:/);
    await exec(env).execute(plan);
    expect(await readFile(join(neu, 'SKILL.md'), 'utf8')).toBe(skillMd);
    expect(await readlink(env.p('.claude/skills/ui-check'))).toBe(neu);
    expect(await exists(env.p('.claude/skills/ui-review'))).toBe(false);
    expect(await exists(old)).toBe(false);
    const after = await buildInventory(env.ctx);
    expect(after.skills.find((s) => s.name === 'ui-check')!.cells['claude']!.states).toEqual(['linked']);
    expect(after.skills.find((s) => s.name === 'ui-check')!.cells['codex']!.states).toEqual(['disabled']);
  });

  it('rename refusals: NAME_TAKEN, invalid name, link copy, plugin copy', async () => {
    const env = await setup();
    const inv = await buildInventory(env.ctx);
    const id = copyId(inv, 'ui-review', env.p('.agents/skills/ui-review'));
    expect((await planErr([{ op: 'rename', copyId: id, newName: 'seo-review' }], env)).code).toBe('NAME_TAKEN');
    await expect(planOps([{ op: 'rename', copyId: id, newName: '../x' }], env.ctx)).rejects.toBeInstanceOf(InvalidName);
    const link = copyId(inv, 'ui-review', env.p('.claude/skills/ui-review'));
    expect((await planErr([{ op: 'rename', copyId: link, newName: 'zz' }], env)).code).toBe('NOT_FOUND');
    const plug = inv.skills.find((s) => s.name === 'superpowers:brainstorming')!.copies[0]!.id;
    expect((await planErr([{ op: 'rename', copyId: plug, newName: 'zz' }], env)).code).toBe('READ_ONLY');
  });

  it('rename: a dependent link whose new name is taken in its root → NAME_TAKEN', async () => {
    const env = await setup({ '~/.claude/skills/ui-check/SKILL.md': md('ui-check') });
    const inv = await buildInventory(env.ctx);
    const id = copyId(inv, 'ui-review', env.p('.agents/skills/ui-review'));
    expect((await planErr([{ op: 'rename', copyId: id, newName: 'ui-check' }], env)).code).toBe('NAME_TAKEN');
  });
});

describe('editFile', () => {
  it('editFile STALE on hash mismatch', async () => {
    const env = await setup();
    const inv = await buildInventory(env.ctx);
    const id = copyId(inv, 'seo-review', env.p('.agents/skills/seo-review'));
    const e = await planErr([{ op: 'editFile', copyId: id, relPath: 'SKILL.md', content: 'x', baseHash: sha('other') }], env);
    expect(e.code).toBe('STALE');
  });

  it('editFile writes the file; fingerprint from bytes read; SKILL.md frontmatter errors become warnings', async () => {
    const env = await setup();
    const inv = await buildInventory(env.ctx);
    const id = copyId(inv, 'seo-review', env.p('.agents/skills/seo-review'));
    const f = env.p('.agents/skills/seo-review/SKILL.md');
    const before = await readFile(f);
    const plan = await planOps(
      [{ op: 'editFile', copyId: id, relPath: 'SKILL.md', content: 'sem frontmatter\n', baseHash: sha(before) }],
      env.ctx,
    );
    expect(plan.steps).toEqual([{ kind: 'writeFile', path: f, content: 'sem frontmatter\n' }]);
    expect(plan.fingerprint[f]).toBe(`file:${sha(before)}`);
    expect(plan.warnings.some((w) => w.includes('missing frontmatter'))).toBe(true);
    // the file changed after the preview: execution refuses
    await writeFile(f, 'changed by terminal\n');
    await expect(exec(env).execute(plan)).rejects.toMatchObject({ code: 'STALE' });
  });

  it('editFile through a claude link edits the shared folder; relPath checks', async () => {
    const env = await setup();
    const inv = await buildInventory(env.ctx);
    const id = copyId(inv, 'ui-review', env.p('.claude/skills/ui-review'));
    const f = env.p('.agents/skills/ui-review/ref/a.md');
    const plan = await planOps([{ op: 'editFile', copyId: id, relPath: 'ref/a.md', content: 'b', baseHash: sha('a') }], env.ctx);
    expect(plan.steps).toEqual([{ kind: 'writeFile', path: f, content: 'b' }]);
    expect(plan.warnings).toEqual([]);
    for (const relPath of ['../seo-review/SKILL.md', '/etc/passwd', 'ref/../../x', 'a\0b', '']) {
      const e = await planErr([{ op: 'editFile', copyId: id, relPath, content: 'b', baseHash: sha('a') }], env);
      expect(e.code).toBe('INVALID_INPUT');
    }
    expect((await planErr([{ op: 'editFile', copyId: id, relPath: 'nope.md', content: 'b', baseHash: sha('a') }], env)).code).toBe(
      'NOT_FOUND',
    );
  });

  it('editFile on a plugin copy → READ_ONLY', async () => {
    const env = await setup();
    const inv = await buildInventory(env.ctx);
    const plug = inv.skills.find((s) => s.name === 'superpowers:brainstorming')!.copies[0]!;
    const base = sha(await readFile(join(plug.realPath!, 'SKILL.md')));
    expect((await planErr([{ op: 'editFile', copyId: plug.id, relPath: 'SKILL.md', content: 'x', baseHash: base }], env)).code).toBe(
      'READ_ONLY',
    );
  });

  it('editFile external without confirm → EXTERNAL_NEEDS_CONFIRM', async () => {
    const env = await setup();
    const inv = await buildInventory(env.ctx);
    const id = copyId(inv, 'monisystem-desk', env.p('.claude/skills/monisystem-desk'));
    const base = sha(md('monisystem-desk'));
    const e = await planErr([{ op: 'editFile', copyId: id, relPath: 'SKILL.md', content: 'x', baseHash: base }], env);
    expect(e.code).toBe('EXTERNAL_NEEDS_CONFIRM');
  });

  it('editFile external with confirm writes into repo dir', async () => {
    const env = await setup();
    const inv = await buildInventory(env.ctx);
    const id = copyId(inv, 'monisystem-desk', env.p('.claude/skills/monisystem-desk'));
    const content = md('monisystem-desk', 'editado');
    const plan = await planOps(
      [{ op: 'editFile', copyId: id, relPath: 'SKILL.md', content, baseHash: sha(md('monisystem-desk')), confirmExternal: true }],
      env.ctx,
    );
    expect(plan.steps).toEqual([
      { kind: 'writeFile', path: env.p('.claude/skills/monisystem-desk/SKILL.md'), content, allowExternal: true },
    ]);
    await exec(env).execute(plan);
    expect(await readFile(join(env.ext, 'SKILL.md'), 'utf8')).toBe(content);
    expect(await readlink(env.p('.claude/skills/monisystem-desk'))).toBe(env.ext);
  });
});

describe('editInstructions', () => {
  it('editInstructions writes through to ~/.agents/AGENTS.md and links still resolve', async () => {
    const env = await setup();
    const plan = await planOps([{ op: 'editInstructions', content: 'novas\n', baseHash: sha('shared instructions\n') }], env.ctx);
    expect(plan.steps).toEqual([{ kind: 'writeFile', path: env.p('.agents/AGENTS.md'), content: 'novas\n' }]);
    await exec(env).execute(plan);
    expect(await readFile(env.p('.agents/AGENTS.md'), 'utf8')).toBe('novas\n');
    expect(await readFile(env.p('.claude/CLAUDE.md'), 'utf8')).toBe('novas\n');
    expect((await lstat(env.p('.claude/CLAUDE.md'))).isSymbolicLink()).toBe(true);
    const e = await planErr([{ op: 'editInstructions', content: 'x', baseHash: sha('shared instructions\n') }], env);
    expect(e.code).toBe('STALE');
  });
});

describe('togglePlugin', () => {
  it('togglePlugin codex off changes only enabled line', async () => {
    const env = await setup();
    const plan = await planOps([{ op: 'togglePlugin', agent: 'codex', pluginId: 'github@openai-curated', enabled: false }], env.ctx);
    expect(plan.steps).toEqual([
      { kind: 'writeFile', path: env.p('.codex/config.toml'), content: CODEX_TOML.replace('enabled = true', 'enabled = false') },
    ]);
    expect(plan.fingerprint[env.p('.codex/config.toml')]).toBe(`file:${sha(CODEX_TOML)}`);
  });

  it('togglePlugin claude: batch of toggles → one settings.json write', async () => {
    const env = await setup();
    const plan = await planOps(
      [
        { op: 'togglePlugin', agent: 'claude', pluginId: 'superpowers@claude-plugins-official', enabled: false },
        { op: 'togglePlugin', agent: 'claude', pluginId: 'other@x', enabled: true },
      ],
      env.ctx,
    );
    expect(writes(plan)).toHaveLength(1);
    const want =
      JSON.stringify({ model: 'opus', enabledPlugins: { 'superpowers@claude-plugins-official': false, 'other@x': true } }, null, 2) +
      '\n';
    expect(plan.steps).toEqual([{ kind: 'writeFile', path: env.p('.claude/settings.json'), content: want }]);
    await exec(env).execute(plan);
    expect(await readFile(env.p('.claude/settings.json'), 'utf8')).toBe(want);
  });

  it('togglePlugin refusals', async () => {
    const env = await setup();
    expect(
      (await planErr([{ op: 'togglePlugin', agent: 'antigravity', pluginId: 'a', enabled: true }], env)).code,
    ).toBe('READ_ONLY_AGENT');
    expect((await planErr([{ op: 'togglePlugin', agent: 'claude', pluginId: 'nope@x', enabled: true }], env)).code).toBe('NOT_FOUND');
    expect(
      (await planErr([{ op: 'togglePlugin', agent: 'claude', pluginId: 'superpowers@claude-plugins-official', enabled: true }], env))
        .code,
    ).toBe('ALREADY_ACTIVE');
  });
});

describe('restoreTrash', () => {
  it('restoreTrash puts a removed skill back; NOT_FOUND; NAME_TAKEN when occupied', async () => {
    const env = await setup();
    const inv = await buildInventory(env.ctx);
    const removed = await planOps([{ op: 'remove', copyId: copyId(inv, 'seo-review', env.p('.agents/skills/seo-review')) }], env.ctx);
    await exec(env).execute(removed);
    const [entry] = await new TrashStore(env.ctx).list();
    const plan = await planOps([{ op: 'restoreTrash', entryId: entry!.entryId }], env.ctx);
    expect(plan.steps).toEqual([{ kind: 'restoreTrash', entryId: entry!.entryId }]);
    expect(plan.fingerprint[env.p('.agents/skills/seo-review')]).toBe('absent');

    await mkdir(env.p('.agents/skills/seo-review'));
    expect((await planErr([{ op: 'restoreTrash', entryId: entry!.entryId }], env)).code).toBe('NAME_TAKEN');
    await expect(exec(env).execute(plan)).rejects.toMatchObject({ code: 'STALE' });
    await import('node:fs/promises').then((f) => f.rmdir(env.p('.agents/skills/seo-review')));

    await exec(env).execute(plan);
    expect(await readFile(env.p('.agents/skills/seo-review/SKILL.md'), 'utf8')).toBe(md('seo-review'));
    expect((await planErr([{ op: 'restoreTrash', entryId: entry!.entryId }], env)).code).toBe('NOT_FOUND');
  });
});

describe('fix', () => {
  it('fix broken-link trashes link', async () => {
    const env = await setup();
    await symlink(env.p('.agents/skills/nowhere'), env.p('.claude/skills/ghost'));
    const id = `broken-link:${env.p('.claude/skills/ghost')}`;
    const plan = await planOps([{ op: 'fix', issueId: id }], env.ctx);
    expect(plan.steps).toEqual([{ kind: 'trash', path: env.p('.claude/skills/ghost') }]);
    await exec(env).execute(plan);
    expect(await exists(env.p('.claude/skills/ghost'))).toBe(false);
    const [entry] = await new TrashStore(env.ctx).list();
    expect(entry!.items[0]).toMatchObject({ from: env.p('.claude/skills/ghost'), kind: 'link' });
  });

  it('fix stray-backup trashes the file', async () => {
    const env = await setup({ '~/.agents/skills/old-copy.bak-123': 'x' });
    const plan = await planOps([{ op: 'fix', issueId: `stray-backup:${env.p('.agents/skills/old-copy.bak-123')}` }], env.ctx);
    expect(plan.steps).toEqual([{ kind: 'trash', path: env.p('.agents/skills/old-copy.bak-123') }]);
    await exec(env).execute(plan);
    expect(await exists(env.p('.agents/skills/old-copy.bak-123'))).toBe(false);
  });

  it('fix instructions-unlinked recreates symlink', async () => {
    const env = await setup();
    const file = env.p('.codex/AGENTS.md');
    const plan = await planOps([{ op: 'fix', issueId: `instructions-unlinked:${file}` }], env.ctx);
    expect(plan.steps).toEqual([
      { kind: 'trash', path: file },
      { kind: 'symlink', link: file, target: env.p('.agents/AGENTS.md') },
    ]);
    const res = await exec(env).execute(plan);
    expect(res.status).toBe('done');
    expect(await readlink(file)).toBe(env.p('.agents/AGENTS.md'));
    expect(await readFile(file, 'utf8')).toBe('shared instructions\n');
    const [entry] = await new TrashStore(env.ctx).list();
    expect(await readFile(entry!.items[0]!.to, 'utf8')).toBe('old codex instructions\n');
    const issues = await findHealthIssues(await buildInventory(env.ctx), env.ctx);
    expect(issues.some((i) => i.kind === 'instructions-unlinked')).toBe(false);

    // undo puts the old file back
    const undo = await exec(env).planUndo(res.journalId);
    await exec(env).execute(undo);
    expect((await lstat(file)).isFile()).toBe(true);
    expect(await readFile(file, 'utf8')).toBe('old codex instructions\n');
  });

  it('R1 trash exception covers only plain files at an agent instructions path', async () => {
    const env = await setup({ '~/.codex/config.toml.old': 'x' });
    const plan: Plan = {
      id: 'p',
      title: 't',
      requests: [],
      steps: [{ kind: 'trash', path: env.p('.codex/config.toml.old') }],
      warnings: [],
      fingerprint: {},
    };
    await expect(exec(env).execute(plan)).rejects.toMatchObject({ code: 'OUTSIDE_ROOTS' });
    expect(await exists(env.p('.codex/config.toml.old'))).toBe(true);
  });

  it('fix refusals: unknown id → NOT_FOUND; not fixable → NOT_FIXABLE; no shared instructions → NOT_FIXABLE', async () => {
    const env = await setup({ '~/.agents/skills/mism/SKILL.md': md('other-name') });
    expect((await planErr([{ op: 'fix', issueId: 'broken-link:/nope' }], env)).code).toBe('NOT_FOUND');
    const mism = `name-mismatch:${env.p('.agents/skills/mism')}`;
    expect((await planErr([{ op: 'fix', issueId: mism }], env)).code).toBe('NOT_FIXABLE');
    await import('node:fs/promises').then((f) => f.rename(env.p('.agents/AGENTS.md'), env.p('.agents/AGENTS.old')));
    const file = env.p('.codex/AGENTS.md');
    expect((await planErr([{ op: 'fix', issueId: `instructions-unlinked:${file}` }], env)).code).toBe('NOT_FIXABLE');
  });
});

describe('Executor codex verification', () => {
  it('runs verifyCodexSkill after done and returns verify; a failure never changes the status', async () => {
    const env = await setup();
    const plan = await planOps([{ op: 'deactivate', skill: 'seo-review', agent: 'codex' }], env.ctx);
    const skillMd = env.p('.agents/skills/seo-review/SKILL.md');
    expect(plan.codexVerify).toEqual([{ skillMd, expectVisible: false }]);
    const calls: string[][] = [];
    const ok = new Executor(env.ctx, {
      verifyRunner: async (_b, args) => (calls.push(args), 'only ui-review'),
      codexBins: [process.execPath],
    });
    const res = await ok.execute(plan);
    expect(res).toEqual({ journalId: res.journalId, status: 'done', verify: { [skillMd]: 'ok' } });
    expect(calls).toEqual([['debug', 'prompt-input']]);

    const plan2 = await planOps([{ op: 'activate', skill: 'seo-review', agent: 'codex' }], env.ctx);
    const res2 = await exec(env).execute(plan2);
    expect(res2.status).toBe('done');
    expect(res2.verify).toEqual({ [skillMd]: 'unavailable' });
  });

  it('no codexVerify → no verify key', async () => {
    const env = await setup();
    const plan = await planOps([{ op: 'create', name: 'nova', owner: 'shared', description: 'd' }], env.ctx);
    const res = await exec(env).execute(plan);
    expect(res).toEqual({ journalId: res.journalId, status: 'done' });
  });
});
