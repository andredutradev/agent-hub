/** Final whole-branch review fixes (I1, F3, F4, F6, F7, F8, F9, F10 at the store level). Never the real home or codex. */
import { lstat, mkdir, readdir, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCtx, type Ctx } from '../server/ctx.js';
import { findHealthIssues } from '../server/discovery/health.js';
import { buildInventory } from '../server/discovery/inventory.js';
import { scanRoots } from '../server/discovery/scan.js';
import { JournalStore } from '../server/fsops/journal.js';
import { TrashStore } from '../server/fsops/trash.js';
import { makeRunner } from '../server/ops/codexVerify.js';
import { ExecError, Executor } from '../server/ops/executor.js';
import { planOps } from '../server/ops/planner.js';
import type { Plan, Step } from '../server/ops/types.js';
import { PathPolicy } from '../server/security/paths.js';
import { makeFakeHome, type FakeHomeSpec } from './helpers/fakeHome.js';

const md = (n: string) => `---\nname: ${n}\ndescription: d\n---\n`;
const BUCKET = 'c0ffee00-0000-4000-8000-000000000001_c0ffee00-0000-4000-8000-000000000002';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length) await cleanups.pop()!();
});

async function home(spec: FakeHomeSpec = {}) {
  const fh = await makeFakeHome(spec);
  cleanups.push(fh.cleanup);
  return { ...fh, p: (rel: string) => join(fh.home, rel) };
}

/** The default config plus extra agents, written inside the fake home. */
async function ctxWithAgents(h: string, extra: object[]): Promise<Ctx> {
  const raw = JSON.parse(await readFile(new URL('../agents.config.json', import.meta.url), 'utf8'));
  raw.agents.push(...extra);
  const file = join(h, 'agents.test.json');
  await writeFile(file, JSON.stringify(raw));
  return createCtx(h, { configPath: file });
}

let n = 0;
const plan = (steps: Step[]): Plan => ({ id: `f${++n}`, title: 'Teste', requests: [], steps, warnings: [], fingerprint: {} });

describe('I1: Claude synced skills live one level down, in a bucket folder', () => {
  const spec: FakeHomeSpec = {
    [`~/.claude/skills/synced/.bucket-${BUCKET}`]: '',
    [`~/.claude/skills/synced/${BUCKET}/docx/SKILL.md`]: md('docx'),
    [`~/.claude/skills/synced/${BUCKET}/deep-research/SKILL.md`]: md('deep-research'),
    '~/.claude/skills/mine/SKILL.md': md('mine'),
  };

  it('scan shows the inner skills, read-only, and never the bucket folder or its marker', async () => {
    const { ctx, p } = await home(spec);
    const copies = await scanRoots(ctx);
    const synced = copies.filter((c) => c.root.owner === 'claude' && c.root.mode === 'read');
    expect(synced.map((c) => c.name)).toEqual(['deep-research', 'docx']);
    const docx = synced.find((c) => c.name === 'docx')!;
    expect(docx.path).toBe(p(`.claude/skills/synced/${BUCKET}/docx`));
    expect(docx.frontmatter.errors).toEqual([]);
    const names = copies.map((c) => c.name);
    expect(names).not.toContain(BUCKET);
    expect(names.some((x) => x.startsWith('.bucket'))).toBe(false);
    expect(new PathPolicy(ctx).isReadOnly(docx.path)).toBe(true);
  });

  it('inventory cells see them; write ops on them are refused', async () => {
    const { ctx } = await home(spec);
    const inv = await buildInventory(ctx);
    expect(inv.skills.map((s) => s.name)).toEqual(expect.arrayContaining(['docx', 'deep-research', 'mine']));
    expect(inv.skills.map((s) => s.name)).not.toContain(BUCKET);
    const copy = inv.skills.find((s) => s.name === 'docx')!.copies[0]!;
    await expect(planOps([{ op: 'remove', copyId: copy.id }], ctx)).rejects.toMatchObject({ code: 'READ_ONLY' });
  });

  it('a plain skill folder right in synced (no bucket marker) still shows', async () => {
    const { ctx } = await home({ '~/.claude/skills/synced/loose/SKILL.md': md('loose') });
    expect((await scanRoots(ctx)).map((c) => c.name)).toContain('loose');
  });
});

describe('F3: a clean rollback of TrashStore.put never deletes recursively', () => {
  it('leaves an unexpected file inside the entry instead of deleting it', async () => {
    const { ctx, p } = await home({ '~/s/a': 'a' });
    let calls = 0;
    const t = new TrashStore(ctx, {
      rename: async (f, to) => {
        await rename(f, to);
        if (++calls === 1) await writeFile(join(to, '..', 'stray'), 'não apague');
      },
    });
    await expect(t.put([p('s/a'), p('s/missing')], 'x')).rejects.toThrow();
    expect(await readFile(p('s/a'), 'utf8')).toBe('a');
    const entries = await readdir(join(ctx.hubDir, 'trash'));
    expect(entries).toHaveLength(1);
    expect(await readFile(join(ctx.hubDir, 'trash', entries[0]!, 'items', 'stray'), 'utf8')).toBe('não apague');
  });

  it('a clean rollback with nothing unexpected removes the empty entry', async () => {
    const { ctx, p } = await home({ '~/s/a': 'a' });
    await expect(new TrashStore(ctx).put([p('s/a'), p('s/missing')], 'x')).rejects.toThrow();
    expect(await readdir(join(ctx.hubDir, 'trash'))).toEqual([]);
  });

  it('the only recursive delete in trash.ts is in empty()', async () => {
    const src = await readFile(new URL('../server/fsops/trash.ts', import.meta.url), 'utf8');
    const uses = src.split('\n').filter((l) => /\brm\(/.test(l));
    expect(uses).toHaveLength(1);
    const emptyAt = src.indexOf('async empty(');
    expect(emptyAt).toBeGreaterThan(0);
    expect(src.indexOf('rm(')).toBeGreaterThan(emptyAt);
  });
});

describe('F4: the R1 instructions fallback is for writable agents and OUTSIDE_ROOTS only', () => {
  const ro = { id: 'ro', name: 'Somente Leitura', color: '#000', writable: false, readsShared: 'none', skillRoots: [], instructions: '~/.ro/AGENTS.md' };
  // a writable agent whose instructions file sits inside a read-only folder (~/.copilot)
  const rw = { id: 'rw', name: 'Gravável', color: '#111', writable: true, readsShared: 'none', skillRoots: [], instructions: '~/.copilot/rw.md' };
  const spec: FakeHomeSpec = {
    '~/.agents/AGENTS.md': 'shared\n',
    '~/.ro/AGENTS.md': 'próprio do ro\n',
    '~/.copilot/rw.md': 'dentro de pasta somente leitura\n',
    '~/.codex/AGENTS.md': 'próprio do codex\n',
  };

  it('trash of a non-writable agent instructions file is refused; nothing moves', async () => {
    const { home: h, p } = await home(spec);
    const ctx = await ctxWithAgents(h, [ro, rw]);
    const exec = new Executor(ctx);
    await expect(exec.execute(plan([{ kind: 'trash', path: p('.ro/AGENTS.md') }]))).rejects.toMatchObject({ code: 'OUTSIDE_ROOTS' });
    expect(await readFile(p('.ro/AGENTS.md'), 'utf8')).toBe('próprio do ro\n');
  });

  it('READ_ONLY is never bypassed by the fallback, even for a writable agent', async () => {
    const { home: h, p } = await home(spec);
    const ctx = await ctxWithAgents(h, [ro, rw]);
    await expect(new Executor(ctx).execute(plan([{ kind: 'trash', path: p('.copilot/rw.md') }]))).rejects.toMatchObject({
      code: 'READ_ONLY',
    });
    expect(await readFile(p('.copilot/rw.md'), 'utf8')).toBe('dentro de pasta somente leitura\n');
  });

  it('restoreTrash to a non-writable agent instructions path is refused', async () => {
    const { home: h, p } = await home(spec);
    const ctx = await ctxWithAgents(h, [ro, rw]);
    const { entryId } = await new TrashStore(ctx).put([p('.ro/AGENTS.md')], 'manual');
    await expect(new Executor(ctx).execute(plan([{ kind: 'restoreTrash', entryId }]))).rejects.toMatchObject({ code: 'OUTSIDE_ROOTS' });
    await expect(lstat(p('.ro/AGENTS.md'))).rejects.toThrow();
  });

  it('a writable agent keeps the fallback (codex AGENTS.md can go to the trash)', async () => {
    const { home: h, p } = await home(spec);
    const ctx = await ctxWithAgents(h, [ro, rw]);
    await new Executor(ctx).execute(plan([{ kind: 'trash', path: p('.codex/AGENTS.md') }]));
    await expect(lstat(p('.codex/AGENTS.md'))).rejects.toThrow();
  });

  it('health: instructions-unlinked is fixable only for writable agents', async () => {
    const { home: h, p } = await home(spec);
    const ctx = await ctxWithAgents(h, [ro, rw]);
    const issues = (await findHealthIssues(await buildInventory(ctx), ctx)).filter((i) => i.kind === 'instructions-unlinked');
    const fixable = Object.fromEntries(issues.map((i) => [i.paths[0], i.fixable]));
    expect(fixable[p('.codex/AGENTS.md')]).toBe(true);
    expect(fixable[p('.ro/AGENTS.md')]).toBe(false);
    // writable agent, but its file is in a read-only folder
    expect(fixable[p('.copilot/rw.md')]).toBe(false);
  });
});

describe('F6: broken links are fixable only in a writable root of a writable agent', () => {
  it('read-only roots, plugin-less read roots and non-writable agents give fixable=false', async () => {
    const { home: h, p } = await home({ '~/.agents/AGENTS.md': 'x' });
    const roAgent = {
      id: 'ro',
      name: 'Somente Leitura',
      color: '#000',
      writable: false,
      readsShared: 'none',
      skillRoots: [{ path: '~/.ro/skills', mode: 'write' }],
    };
    for (const d of ['.claude/skills', '.codex/skills/.system', '.gemini/antigravity-acp/builtin/skills', '.ro/skills', '.agents/skills']) {
      await mkdir(p(d), { recursive: true });
    }
    await symlink('/nonexistent/a', p('.claude/skills/ghost-claude'));
    await symlink('/nonexistent/b', p('.codex/skills/.system/ghost-system'));
    await symlink('/nonexistent/c', p('.gemini/antigravity-acp/builtin/skills/ghost-ag'));
    await symlink('/nonexistent/d', p('.ro/skills/ghost-ro'));
    await symlink('/nonexistent/e', p('.agents/skills/ghost-shared'));
    const ctx = await ctxWithAgents(h, [roAgent]);
    const issues = (await findHealthIssues(await buildInventory(ctx), ctx)).filter((i) => i.kind === 'broken-link');
    const fixable = Object.fromEntries(issues.map((i) => [i.paths[0], i.fixable]));
    expect(fixable).toEqual({
      [p('.claude/skills/ghost-claude')]: true,
      [p('.agents/skills/ghost-shared')]: true,
      [p('.codex/skills/.system/ghost-system')]: false,
      [p('.gemini/antigravity-acp/builtin/skills/ghost-ag')]: false,
      [p('.ro/skills/ghost-ro')]: false,
    });
  });
});

describe('F7: a journal that cannot record "done" never turns a finished change into an error', () => {
  class FailingFinish extends JournalStore {
    override finish(id: string, status: 'done' | 'rolled-back' | 'failed', error?: string): Promise<void> {
      if (status === 'done') return Promise.reject(new Error('disco cheio'));
      return super.finish(id, status, error);
    }
  }

  it('returns done with a warning and logs to the terminal', async () => {
    const { ctx, p } = await home({ '~/.claude/skills/mine/SKILL.md': 'x' });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exec = new Executor(ctx, { journal: new FailingFinish(ctx) });
    const res = await exec.execute(plan([{ kind: 'mkdir', path: p('.claude/skills/nova') }]));
    expect(res.status).toBe('done');
    expect(res.warning).toMatch(/histórico/);
    expect((await lstat(p('.claude/skills/nova'))).isDirectory()).toBe(true);
    expect(log).toHaveBeenCalled();
    expect(String(log.mock.calls[0]![0])).toContain('disco cheio');
  });
});

describe('F8: copyDir from a link source is capped', () => {
  it('a linked source over 5 MB fails before copying, in pt-BR', async () => {
    const { ctx, p } = await home({ '~/.agents/AGENTS.md': 'x' });
    await mkdir(p('ext/huge'), { recursive: true });
    await writeFile(p('ext/huge/SKILL.md'), md('huge'));
    await writeFile(p('ext/huge/blob.bin'), Buffer.alloc(6 * 1024 * 1024));
    await mkdir(p('.agents/skills'), { recursive: true });
    await mkdir(p('.claude/skills'), { recursive: true });
    await symlink(p('ext/huge'), p('.agents/skills/huge'));
    const err = await new Executor(ctx)
      .execute(plan([{ kind: 'copyDir', from: p('.agents/skills/huge'), to: p('.claude/skills/huge') }]))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ExecError);
    expect((err as ExecError).code).toBe('STEP_FAILED');
    expect((err as Error).message).toMatch(/grande demais/);
    await expect(lstat(p('.claude/skills/huge'))).rejects.toThrow();
  });

  it('a linked source with more than 2000 files fails before copying', async () => {
    const { ctx, p } = await home({ '~/.agents/AGENTS.md': 'x' });
    await mkdir(p('ext/many/d'), { recursive: true });
    await writeFile(p('ext/many/SKILL.md'), md('many'));
    await Promise.all(Array.from({ length: 2001 }, (_, i) => writeFile(p(`ext/many/d/f${i}`), '')));
    await mkdir(p('.agents/skills'), { recursive: true });
    await mkdir(p('.claude/skills'), { recursive: true });
    await symlink(p('ext/many'), p('.agents/skills/many'));
    await expect(
      new Executor(ctx).execute(plan([{ kind: 'copyDir', from: p('.agents/skills/many'), to: p('.claude/skills/many') }])),
    ).rejects.toMatchObject({ code: 'STEP_FAILED' });
    await expect(lstat(p('.claude/skills/many'))).rejects.toThrow();
  });

  it('a small linked source still copies', async () => {
    const { ctx, p } = await home({ '~/.agents/AGENTS.md': 'x', '~/ext/small/SKILL.md': md('small') });
    await mkdir(p('.agents/skills'), { recursive: true });
    await mkdir(p('.claude/skills'), { recursive: true });
    await symlink(p('ext/small'), p('.agents/skills/small'));
    await new Executor(ctx).execute(plan([{ kind: 'copyDir', from: p('.agents/skills/small'), to: p('.claude/skills/small') }]));
    expect(await readFile(p('.claude/skills/small/SKILL.md'), 'utf8')).toBe(md('small'));
  });
});

describe('F9: codex runs in an empty temp dir, created and removed per run', () => {
  it('cwd is a fresh empty dir under tmpdir, never the process cwd; removed afterwards', async () => {
    const seen: { cwd?: string; entries?: string[] }[] = [];
    const run = makeRunner(async (_bin, _args, opts) => {
      seen.push({ cwd: opts.cwd, entries: await readdir(opts.cwd) });
      return 'saida';
    });
    expect(await run('/fake/codex', ['debug', 'prompt-input'])).toBe('saida');
    await expect(run('/fake/codex', ['debug', 'prompt-input'])).resolves.toBe('saida');
    expect(seen).toHaveLength(2);
    const [a, b] = seen;
    expect(a!.cwd).not.toBe(process.cwd());
    expect(a!.cwd!.startsWith(tmpdir()) || a!.cwd!.startsWith('/private' + tmpdir())).toBe(true);
    expect(a!.entries).toEqual([]);
    expect(a!.cwd).not.toBe(b!.cwd);
    await expect(lstat(a!.cwd!)).rejects.toThrow();
    await expect(lstat(b!.cwd!)).rejects.toThrow();
  });

  it('the temp dir is removed when the run fails too; timeout stays 60 s', async () => {
    let cwd = '';
    let timeout = 0;
    const run = makeRunner(async (_bin, _args, opts) => {
      cwd = opts.cwd;
      timeout = opts.timeout;
      throw new Error('falhou');
    });
    await expect(run('/fake/codex', ['debug', 'prompt-input'])).rejects.toThrow('falhou');
    expect(timeout).toBe(60000);
    await expect(lstat(cwd)).rejects.toThrow();
  });
});

describe('F10: Esvaziar deletes an entry only when id and createdAt both match', () => {
  it('an id that came back after a restore (new createdAt) is not deleted', async () => {
    const { ctx, p } = await home({ '~/s/a': 'a', '~/s/b': 'b' });
    let ms = 100;
    const t = new TrashStore({ ...ctx, now: () => new Date(2026, 11, 21, 15, 30, 5, (ms += 100)) });
    const first = await t.put([p('s/a')], 'x');
    const seen = (await t.list())[0]!;
    await t.restore(first.entryId);
    const again = await t.put([p('s/b')], 'x');
    expect(again.entryId).toBe(first.entryId);
    expect(await t.empty('esvaziar', [{ id: seen.entryId, createdAt: seen.createdAt }])).toBe(0);
    expect(await readFile(join(ctx.hubDir, 'trash', again.entryId, 'items', '1-b'), 'utf8')).toBe('b');
    const now = (await t.list())[0]!;
    expect(await t.empty('esvaziar', [{ id: now.entryId, createdAt: now.createdAt }])).toBe(1);
    expect(await t.list()).toEqual([]);
  });
});
