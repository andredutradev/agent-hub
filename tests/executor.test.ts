import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hashDir } from '../server/discovery/hash.js';
import { JournalStore } from '../server/fsops/journal.js';
import { TrashStore } from '../server/fsops/trash.js';
import type { Ctx } from '../server/ctx.js';
import { ExecError, Executor, fingerprint } from '../server/ops/executor.js';
import type { Plan, Step } from '../server/ops/types.js';
import { PolicyError } from '../server/security/paths.js';
import { makeFakeHome } from './helpers/fakeHome.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function setup(spec: Parameters<typeof makeFakeHome>[0] = {}) {
  const fh = await makeFakeHome({
    '~/.agents/skills/shared-a/SKILL.md': '---\nname: shared-a\n---\n',
    '~/.agents/AGENTS.md': 'instrucoes\n',
    '~/.agents/.skill-lock.json': '{}',
    '~/.claude/skills/synced/x/SKILL.md': 'x',
    '~/.claude/skills/mine/SKILL.md': 'antigo\n',
    '~/.claude/skills/old/SKILL.md': 'velho\n',
    '~/.claude/skills/old/ref/a.txt': 'a',
    '~/.claude/settings.json': '{}',
    '~/.claude/CLAUDE.md': { link: '~/.agents/AGENTS.md' },
    '~/.codex/skills/.system/s/SKILL.md': 'x',
    '~/.codex/skills/cx/SKILL.md': 'cx',
    ...spec,
  });
  cleanups.push(fh.cleanup);
  const { home, ctx } = fh;
  const p = (rel: string) => join(home, rel);
  return { home, ctx, p, exec: new Executor(ctx), journal: new JournalStore(ctx) };
}

let n = 0;
function plan(steps: Step[], fp: Record<string, string> = {}): Plan {
  return { id: `p${++n}`, title: 'Teste', requests: [], steps, warnings: [], fingerprint: fp };
}

/** Everything under home except the app's own folder: type + content / link target. */
async function snapshot(home: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(dir: string, rel: string) {
    for (const name of (await readdir(dir)).sort()) {
      const r = rel ? `${rel}/${name}` : name;
      if (r === '.agent-hub') continue;
      const abs = join(dir, name);
      const st = await lstat(abs);
      if (st.isSymbolicLink()) out[r] = `link:${await readlink(abs)}`;
      else if (st.isDirectory()) {
        out[r] = 'dir';
        await walk(abs, r);
      } else out[r] = `file:${(st.mode & 0o777).toString(8)}:${await readFile(abs, 'utf8')}`;
    }
  }
  await walk(home, '');
  return out;
}

async function err(pr: Promise<unknown>): Promise<unknown> {
  try {
    await pr;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

const exists = (p: string) => lstat(p).then(() => true, () => false);

describe('Executor', () => {
  it('applies symlink+move and journals done', async () => {
    const { p, exec, journal } = await setup();
    const res = await exec.execute(
      plan([
        { kind: 'move', from: p('.claude/skills/mine'), to: p('.claude/skills/mine-2') },
        { kind: 'symlink', link: p('.claude/skills/shared-a'), target: p('.agents/skills/shared-a') },
      ]),
    );
    expect(res.status).toBe('done');
    expect(await exists(p('.claude/skills/mine'))).toBe(false);
    expect(await readFile(p('.claude/skills/mine-2/SKILL.md'), 'utf8')).toBe('antigo\n');
    expect(await readlink(p('.claude/skills/shared-a'))).toBe(p('.agents/skills/shared-a'));
    const j = await journal.get(res.journalId);
    expect(j.status).toBe('done');
    expect(j.entries).toHaveLength(2);
    expect(j.entries[0].undo).toEqual([{ kind: 'move', from: p('.claude/skills/mine-2'), to: p('.claude/skills/mine') }]);
    expect(j.entries[0].after[p('.claude/skills/mine')]).toBe('absent');
    expect(j.entries[1].undo).toEqual([{ kind: 'unlink', link: p('.claude/skills/shared-a') }]);
    expect(j.entries[1].after).toEqual({ [p('.claude/skills/shared-a')]: `link:${p('.agents/skills/shared-a')}` });
  });

  it('failure on step 3 reverts steps 1-2', async () => {
    const { home, p, exec, journal } = await setup({ '~/.codex/skills/taken/SKILL.md': 'ocupado' });
    const before = await snapshot(home);
    const e = await err(
      exec.execute(
        plan([
          { kind: 'writeFile', path: p('.claude/skills/mine/SKILL.md'), content: 'novo\n' },
          { kind: 'trash', path: p('.claude/skills/old') },
          { kind: 'copyDir', from: p('.agents/skills/shared-a'), to: p('.codex/skills/taken') },
        ]),
      ),
    );
    expect(e).toBeInstanceOf(ExecError);
    expect((e as ExecError).code).toBe('EXISTS');
    expect(await snapshot(home)).toEqual(before);
    const [summary] = await journal.list();
    expect(summary.status).toBe('rolled-back');
    const j = await journal.get(summary.id);
    expect(j.entries).toHaveLength(2);
    expect(j.error).toMatch(/existe/);
  });

  it('failure reverts mkdir, new file, symlink, unlink and copyDir exactly', async () => {
    const { home, p, exec } = await setup({ '~/.codex/skills/lnk': { link: '~/.agents/skills/shared-a' } });
    const before = await snapshot(home);
    const e = await err(
      exec.execute(
        plan([
          { kind: 'mkdir', path: p('.agents/skills/novo') },
          { kind: 'writeFile', path: p('.agents/skills/novo/SKILL.md'), content: 'oi\n' },
          { kind: 'symlink', link: p('.claude/skills/novo'), target: p('.agents/skills/novo') },
          { kind: 'unlink', link: p('.codex/skills/lnk') },
          { kind: 'copyDir', from: p('.agents/skills/shared-a'), to: p('.codex/skills/copia') },
          { kind: 'move', from: p('.claude/skills/mine'), to: p('.codex/skills/cx') },
        ]),
      ),
    );
    expect((e as ExecError).code).toBe('EXISTS');
    expect(await snapshot(home)).toEqual(before);
  });

  it('STALE when a fingerprinted file changes after planning', async () => {
    const { p, exec, journal } = await setup();
    const f = p('.claude/skills/mine/SKILL.md');
    const fp = await fingerprint([f, p('.claude/skills/nada')]);
    expect(fp[p('.claude/skills/nada')]).toBe('absent');
    expect(fp[f]).toMatch(/^file:[0-9a-f]{64}$/);
    await writeFile(f, 'mudou fora do app\n');
    const e = await err(exec.execute(plan([{ kind: 'writeFile', path: f, content: 'do plano\n' }], fp)));
    expect(e).toBeInstanceOf(ExecError);
    expect((e as ExecError).code).toBe('STALE');
    expect((e as ExecError).paths).toEqual([f]);
    expect(await readFile(f, 'utf8')).toBe('mudou fora do app\n');
    expect(await journal.list()).toEqual([]);
  });

  it('fingerprint formats', async () => {
    const { p } = await setup();
    const fp = await fingerprint([p('.claude/CLAUDE.md'), p('.agents/skills/shared-a')]);
    expect(fp[p('.claude/CLAUDE.md')]).toBe(`link:${p('.agents/AGENTS.md')}`);
    expect(fp[p('.agents/skills/shared-a')]).toBe(`dir:${await hashDir(p('.agents/skills/shared-a'))}`);
  });

  it('BUSY on concurrent execute', async () => {
    const { p, exec, ctx } = await setup();
    const first = exec.execute(plan([{ kind: 'mkdir', path: p('.agents/skills/um') }]));
    const second = new Executor(ctx).execute(plan([{ kind: 'mkdir', path: p('.agents/skills/dois') }]));
    const e = await err(second);
    expect((e as ExecError).code).toBe('BUSY');
    expect((await first).status).toBe('done');
    expect(await exists(p('.agents/skills/dois'))).toBe(false);
    // lock released afterwards
    expect((await exec.execute(plan([{ kind: 'mkdir', path: p('.agents/skills/tres') }]))).status).toBe('done');
  });

  it('unlink refuses a real directory (NOT_A_LINK)', async () => {
    const { home, p, exec } = await setup();
    const before = await snapshot(home);
    const e = await err(exec.execute(plan([{ kind: 'unlink', link: p('.claude/skills/old') }])));
    expect((e as ExecError).code).toBe('NOT_A_LINK');
    expect(await snapshot(home)).toEqual(before);
  });

  it('unlink of link to external never touches the target', async () => {
    const ext = await realpath(await mkdtemp(join(tmpdir(), 'agent-hub-ext-')));
    cleanups.push(() => rm(ext, { recursive: true, force: true }));
    await mkdir(join(ext, 'skill/sub'), { recursive: true });
    await writeFile(join(ext, 'skill/SKILL.md'), 'externa');
    await writeFile(join(ext, 'skill/sub/x.txt'), 'x');
    const { p, exec, journal } = await setup();
    await symlink(join(ext, 'skill'), p('.claude/skills/ext'));
    const h = await hashDir(join(ext, 'skill'));
    const res = await exec.execute(plan([{ kind: 'unlink', link: p('.claude/skills/ext') }]));
    expect(await exists(p('.claude/skills/ext'))).toBe(false);
    expect(await hashDir(join(ext, 'skill'))).toBe(h);
    // and its undo recreates the link to the external target (R11)
    const undo = await exec.planUndo(res.journalId);
    expect(undo.steps).toEqual([{ kind: 'symlink', link: p('.claude/skills/ext'), target: join(ext, 'skill') }]);
    await exec.execute(undo);
    expect(await readlink(p('.claude/skills/ext'))).toBe(join(ext, 'skill'));
    expect(await hashDir(join(ext, 'skill'))).toBe(h);
    expect((await journal.list()).map((s) => s.status)).toEqual(['done', 'done']);
  });

  it('undo plan restores previous state', async () => {
    const { home, p, exec, ctx } = await setup({ '~/.codex/skills/lnk': { link: '~/.agents/skills/shared-a' } });
    const before = await snapshot(home);
    const res = await exec.execute(
      plan([
        { kind: 'writeFile', path: p('.claude/skills/mine/SKILL.md'), content: 'novo\n' },
        { kind: 'mkdir', path: p('.agents/skills/novo') },
        { kind: 'writeFile', path: p('.agents/skills/novo/SKILL.md'), content: 'oi\n' },
        { kind: 'symlink', link: p('.claude/skills/novo'), target: p('.agents/skills/novo') },
        { kind: 'unlink', link: p('.codex/skills/lnk') },
        { kind: 'trash', path: p('.claude/skills/old') },
        { kind: 'copyDir', from: p('.agents/skills/shared-a'), to: p('.codex/skills/copia') },
        { kind: 'move', from: p('.codex/skills/cx'), to: p('.codex/skills/cx2') },
      ]),
    );
    expect(res.status).toBe('done');
    expect(await snapshot(home)).not.toEqual(before);
    const undo = await exec.planUndo(res.journalId);
    expect(undo.title).toBe('Desfazer: Teste');
    expect(undo.id).not.toBe(res.journalId);
    expect(undo.requests).toEqual([]);
    expect(undo.steps[0]).toEqual({ kind: 'move', from: p('.codex/skills/cx2'), to: p('.codex/skills/cx') });
    expect(undo.steps.at(-1)).toEqual({ kind: 'writeFile', path: p('.claude/skills/mine/SKILL.md'), content: 'antigo\n', backupPath: expect.any(String) });
    expect(undo.fingerprint[p('.codex/skills/cx')]).toBe('absent');
    const r2 = await new Executor(ctx).execute(undo);
    expect(r2.status).toBe('done');
    expect(await snapshot(home)).toEqual(before);
  });

  it('undo refused when disk diverged', async () => {
    const { p, exec } = await setup();
    const f = p('.claude/skills/mine/SKILL.md');
    const res = await exec.execute(
      plan([
        { kind: 'writeFile', path: f, content: 'novo\n' },
        { kind: 'symlink', link: p('.claude/skills/shared-a'), target: p('.agents/skills/shared-a') },
      ]),
    );
    await writeFile(f, 'editado depois\n');
    const e = await err(exec.planUndo(res.journalId));
    expect((e as ExecError).code).toBe('UNDO_DIVERGED');
    expect((e as ExecError).paths).toEqual([f]);
  });

  it('undo refused for a journal that is not done', async () => {
    const { p, exec, journal } = await setup();
    await err(exec.execute(plan([{ kind: 'unlink', link: p('.claude/skills/old') }])));
    const [s] = await journal.list();
    await expect(exec.planUndo(s.id)).rejects.toThrow(/concluída/);
  });

  it('writeFile to read-only root rejected before any change', async () => {
    const { home, p, exec, ctx } = await setup();
    const before = await snapshot(home);
    const e = await err(
      exec.execute(
        plan([
          { kind: 'mkdir', path: p('.claude/skills/novo') },
          { kind: 'writeFile', path: p('.claude/skills/synced/x/SKILL.md'), content: 'hack' },
        ]),
      ),
    );
    expect(e).toBeInstanceOf(PolicyError);
    expect((e as PolicyError).code).toBe('READ_ONLY');
    expect(await snapshot(home)).toEqual(before);
    expect(await exists(ctx.hubDir)).toBe(false);
  });

  it('writeFile through the CLAUDE.md link writes AGENTS.md and keeps the link', async () => {
    const { p, exec, journal } = await setup();
    const res = await exec.execute(plan([{ kind: 'writeFile', path: p('.claude/CLAUDE.md'), content: 'novas\n' }]));
    expect(await readlink(p('.claude/CLAUDE.md'))).toBe(p('.agents/AGENTS.md'));
    expect(await readFile(p('.agents/AGENTS.md'), 'utf8')).toBe('novas\n');
    const j = await journal.get(res.journalId);
    const undo = j.entries[0].undo[0] as { backupPath: string };
    expect(await readFile(undo.backupPath, 'utf8')).toBe('instrucoes\n');
    expect(JSON.stringify(j)).not.toContain('novas');
  });

  it('copyDir from a read-only root is allowed; never into one', async () => {
    const { p, exec } = await setup();
    await exec.execute(plan([{ kind: 'copyDir', from: p('.claude/skills/synced/x'), to: p('.agents/skills/x') }]));
    expect(await readFile(p('.agents/skills/x/SKILL.md'), 'utf8')).toBe('x');
    const e = await err(
      exec.execute(plan([{ kind: 'copyDir', from: p('.agents/skills/shared-a'), to: p('.claude/skills/synced/y') }])),
    );
    expect((e as PolicyError).code).toBe('READ_ONLY');
  });

  it('trash of a link moves the link, never its target', async () => {
    const { p, exec } = await setup({ '~/.claude/skills/lnk': { link: '~/.agents/skills/shared-a' } });
    const h = await hashDir(p('.agents/skills/shared-a'));
    await exec.execute(plan([{ kind: 'trash', path: p('.claude/skills/lnk') }]));
    expect(await exists(p('.claude/skills/lnk'))).toBe(false);
    expect(await hashDir(p('.agents/skills/shared-a'))).toBe(h);
  });

  it('mkdir needs an existing parent; symlink needs an existing target and a free link path', async () => {
    const { p, exec } = await setup();
    expect((await err(exec.execute(plan([{ kind: 'mkdir', path: p('.agents/skills/a/b') }])))) as ExecError).toMatchObject({
      code: 'STEP_FAILED',
    });
    expect(
      (await err(
        exec.execute(plan([{ kind: 'symlink', link: p('.claude/skills/z'), target: p('.agents/skills/nao-existe') }])),
      )) as ExecError,
    ).toMatchObject({ code: 'STEP_FAILED' });
    await exec.execute(plan([{ kind: 'symlink', link: p('.claude/skills/z'), target: p('.agents/skills/shared-a') }]));
    expect(
      (await err(
        exec.execute(plan([{ kind: 'symlink', link: p('.claude/skills/z'), target: p('.agents/skills/shared-a') }])),
      )) as ExecError,
    ).toMatchObject({ code: 'EXISTS' });
  });

  // --- review r1 ---

  it('I1: a step whose after-fingerprint fails is still rolled back', async () => {
    const { p, exec, journal } = await setup();
    await mkdir(p('.claude/skills/old/locked'));
    await chmod(p('.claude/skills/old/locked'), 0o000);
    cleanups.push(async () => {
      for (const d of ['old', 'old2']) await chmod(p(`.claude/skills/${d}/locked`), 0o755).catch(() => {});
    });
    const e = await err(
      exec.execute(
        plan([
          { kind: 'move', from: p('.claude/skills/old'), to: p('.claude/skills/old2') },
          { kind: 'move', from: p('.claude/skills/mine'), to: p('.codex/skills/cx') },
        ]),
      ),
    );
    expect((e as ExecError).code).toBe('EXISTS');
    expect(await exists(p('.claude/skills/old2'))).toBe(false);
    expect(await readFile(p('.claude/skills/old/SKILL.md'), 'utf8')).toBe('velho\n');
    expect(await exists(p('.claude/skills/old/locked'))).toBe(true);
    const [s] = await journal.list();
    expect(s.status).toBe('rolled-back');
  });

  it('I2: undo works when a later step moves the parent of an earlier key', async () => {
    const { home, p, exec } = await setup();
    const before = await snapshot(home);
    const res = await exec.execute(
      plan([
        { kind: 'writeFile', path: p('.claude/skills/mine/SKILL.md'), content: 'novo\n' },
        { kind: 'move', from: p('.claude/skills/mine'), to: p('.claude/skills/mine-2') },
      ]),
    );
    const undo = await exec.planUndo(res.journalId);
    await exec.execute(undo);
    expect(await snapshot(home)).toEqual(before);
  });

  it('I2: undo works when a later step trashes the parent of an earlier key', async () => {
    const { home, p, exec } = await setup();
    const before = await snapshot(home);
    const res = await exec.execute(
      plan([
        { kind: 'writeFile', path: p('.claude/skills/old/novo.md'), content: 'novo\n' },
        { kind: 'trash', path: p('.claude/skills/old') },
      ]),
    );
    const undo = await exec.planUndo(res.journalId);
    await exec.execute(undo);
    expect(await snapshot(home)).toEqual(before);
  });

  it('I3 (R13): allowExternal edits an existing external file but never creates one', async () => {
    const ext = await realpath(await mkdtemp(join(tmpdir(), 'agent-hub-ext-')));
    cleanups.push(() => rm(ext, { recursive: true, force: true }));
    await writeFile(join(ext, 'SKILL.md'), 'externa\n');
    const { p, exec, ctx } = await setup();
    await symlink(ext, p('.claude/skills/ext'));
    const e = await err(
      exec.execute(plan([{ kind: 'writeFile', path: p('.claude/skills/ext/novo.md'), content: 'x', allowExternal: true }])),
    );
    expect((e as ExecError).code).toBe('STEP_FAILED');
    expect(await exists(join(ext, 'novo.md'))).toBe(false);
    expect(await exists(ctx.hubDir)).toBe(false);
    const res = await exec.execute(
      plan([{ kind: 'writeFile', path: p('.claude/skills/ext/SKILL.md'), content: 'editada\n', allowExternal: true }]),
    );
    expect(await readFile(join(ext, 'SKILL.md'), 'utf8')).toBe('editada\n');
    await exec.execute(await exec.planUndo(res.journalId));
    expect(await readFile(join(ext, 'SKILL.md'), 'utf8')).toBe('externa\n');
  });

  async function partialCopySetup(trash?: (ctx: Ctx) => TrashStore) {
    const fh = await setup({ '~/.agents/skills/src/a.txt': 'a', '~/.agents/skills/src/z.txt': 'z' });
    await chmod(fh.p('.agents/skills/src/z.txt'), 0o000);
    cleanups.push(() => chmod(fh.p('.agents/skills/src/z.txt'), 0o644));
    const exec = trash ? new Executor(fh.ctx, { trash: trash(fh.ctx) }) : fh.exec;
    const e = await err(
      exec.execute(plan([{ kind: 'copyDir', from: fh.p('.agents/skills/src'), to: fh.p('.codex/skills/copia') }])),
    );
    const [s] = await fh.journal.list();
    return { ...fh, e, s: await fh.journal.get(s.id) };
  }

  it('I4: a partial copy is trashed and the journal is rolled-back', async () => {
    const { p, e, s } = await partialCopySetup();
    expect((e as ExecError).code).toBe('STEP_FAILED');
    expect(await exists(p('.codex/skills/copia'))).toBe(false);
    expect(s.status).toBe('rolled-back');
  });

  it('I4: a partial copy that cannot be trashed marks the journal failed and names the path', async () => {
    class FailingTrash extends TrashStore {
      override async put(): Promise<never> {
        throw new Error('lixeira indisponível');
      }
    }
    const { p, e, s: j } = await partialCopySetup((ctx) => new FailingTrash(ctx));
    expect((e as ExecError).code).toBe('STEP_FAILED');
    expect((e as ExecError).leftover).toEqual([p('.codex/skills/copia')]);
    expect(await exists(p('.codex/skills/copia'))).toBe(true);
    expect(j.status).toBe('failed');
    expect(j.error).toContain(p('.codex/skills/copia'));
  });
});

describe('R18: no real codex run on a fake home', () => {
  it('without an injected verifyRunner, verify is unavailable and the codex binary never runs', async () => {
    const fh = await makeFakeHome({ '~/.agents/AGENTS.md': 'x' });
    cleanups.push(fh.cleanup);
    // a fake "codex" that would report ok (prints nothing, expectVisible false) and leaves a marker
    const marker = join(fh.home, 'ran');
    const bin = join(fh.home, 'fake-codex');
    await writeFile(bin, `#!/bin/sh\ntouch '${marker}'\n`);
    await chmod(bin, 0o755);
    const plan: Plan = {
      id: 'p',
      title: 't',
      requests: [],
      steps: [],
      warnings: [],
      fingerprint: {},
      codexVerify: [{ skillMd: '/x/SKILL.md', expectVisible: false }],
    };
    const res = await new Executor(fh.ctx, { codexBins: [bin] }).execute(plan);
    expect(res.verify).toEqual({ '/x/SKILL.md': 'unavailable' });
    await expect(lstat(marker)).rejects.toThrow();

    // with an injected runner the same binary path is used normally
    const ok = await new Executor(fh.ctx, { codexBins: [bin], verifyRunner: async () => '' }).execute(plan);
    expect(ok.verify).toEqual({ '/x/SKILL.md': 'ok' });
  });
});
