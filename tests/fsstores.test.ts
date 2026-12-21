import { mkdir, rename, readdir, readFile, stat, symlink, lstat, readlink, writeFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeFileAtomic } from '../server/fsops/atomic.js';
import { TrashStore } from '../server/fsops/trash.js';
import { JournalStore } from '../server/fsops/journal.js';
import type { Plan } from '../server/ops/types.js';
import { makeFakeHome } from './helpers/fakeHome.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});
async function setup(spec = {}) {
  const h = await makeFakeHome(spec);
  cleanups.push(h.cleanup);
  return h;
}
const mode = async (p: string) => (await stat(p)).mode & 0o777;
const plan = (steps: Plan['steps']): Plan => ({ id: 'p', title: 'T', requests: [], steps, warnings: [], fingerprint: {} });

describe('writeFileAtomic', () => {
  it('atomic write leaves no tmp file and keeps mode 0644', async () => {
    const { home } = await setup({ '~/d/f.txt': 'old' });
    const p = join(home, 'd/f.txt');
    await chmod(p, 0o644);
    await writeFileAtomic(p, 'new');
    expect(await readFile(p, 'utf8')).toBe('new');
    expect(await mode(p)).toBe(0o644);
    expect(await readdir(join(home, 'd'))).toEqual(['f.txt']);
  });
  it('preserves an existing non-default mode and applies mode to new files', async () => {
    const { home } = await setup({ '~/d/f.txt': 'old' });
    await chmod(join(home, 'd/f.txt'), 0o600);
    await writeFileAtomic(join(home, 'd/f.txt'), 'x', 0o644);
    expect(await mode(join(home, 'd/f.txt'))).toBe(0o600);
    await writeFileAtomic(join(home, 'd/n.txt'), 'x', 0o600);
    expect(await mode(join(home, 'd/n.txt'))).toBe(0o600);
  });
});

describe('TrashStore', () => {
  const when = () => new Date(2026, 11, 21, 15, 30, 5);
  it('trash moves dir and link, manifest has original paths', async () => {
    const { home, ctx } = await setup({ '~/s/dir/SKILL.md': 'a', '~/s/target/x': 'x', '~/s/link': { link: '~/s/target' } });
    const t = new TrashStore({ ...ctx, now: when });
    const { entryId, moved } = await t.put([join(home, 's/dir'), join(home, 's/link')], 'Remove Skill!');
    expect(entryId).toBe('20261221-153005-remove-skill');
    expect(moved.map((m) => m.from)).toEqual([join(home, 's/dir'), join(home, 's/link')]);
    expect(moved[0].to).toBe(join(ctx.hubDir, 'trash', entryId, 'items', '1-dir'));
    await expect(lstat(join(home, 's/dir'))).rejects.toThrow();
    await expect(lstat(join(home, 's/link'))).rejects.toThrow();
    expect((await lstat(moved[1].to)).isSymbolicLink()).toBe(true);
    expect(await readlink(moved[1].to)).toBe(join(home, 's/target'));
    expect(await readFile(join(home, 's/target/x'), 'utf8')).toBe('x');
    const m = JSON.parse(await readFile(join(ctx.hubDir, 'trash', entryId, 'manifest.json'), 'utf8'));
    expect(m.entryId).toBe(entryId);
    expect(m.op).toBe('remove-skill');
    expect(m.createdAt).toBe(when().toISOString());
    expect(m.items.map((i: { from: string; kind: string }) => [i.from, i.kind])).toEqual([
      [join(home, 's/dir'), 'dir'],
      [join(home, 's/link'), 'link'],
    ]);
    expect(await mode(join(ctx.hubDir, 'trash'))).toBe(0o700);
    expect(await mode(join(ctx.hubDir, 'trash', entryId, 'manifest.json'))).toBe(0o600);
  });
  it('appends -2 on id collision', async () => {
    const { home, ctx } = await setup({ '~/a': 'a', '~/b': 'b' });
    const t = new TrashStore({ ...ctx, now: when });
    const e1 = await t.put([join(home, 'a')], 'rm');
    const e2 = await t.put([join(home, 'b')], 'rm');
    expect(e2.entryId).toBe(`${e1.entryId}-2`);
    expect((await t.list()).map((e) => e.entryId)).toEqual([e2.entryId, e1.entryId]);
  });
  it('restore returns items', async () => {
    const { home, ctx } = await setup({ '~/s/dir/SKILL.md': 'a', '~/s/target/x': 'x', '~/s/link': { link: '~/s/target' } });
    const t = new TrashStore(ctx);
    const { entryId } = await t.put([join(home, 's/dir'), join(home, 's/link')], 'remove');
    const back = await t.restore(entryId);
    expect(back.map((b) => b.to)).toEqual([join(home, 's/dir'), join(home, 's/link')]);
    expect(await readFile(join(home, 's/dir/SKILL.md'), 'utf8')).toBe('a');
    expect(await readlink(join(home, 's/link'))).toBe(join(home, 's/target'));
    expect(await t.list()).toEqual([]);
    expect(await readdir(join(ctx.hubDir, 'trash'))).toEqual([]);
  });
  it('restore refuses when original path exists', async () => {
    const { home, ctx } = await setup({ '~/s/dir/SKILL.md': 'a' });
    const t = new TrashStore(ctx);
    const { entryId } = await t.put([join(home, 's/dir')], 'remove');
    await mkdir(join(home, 's/dir'));
    await expect(t.restore(entryId)).rejects.toThrow(/já existe/);
    expect((await t.list()).length).toBe(1);
  });
  it('restore refuses when the parent dir is missing and moves nothing', async () => {
    const { home, ctx } = await setup({ '~/s/dir/SKILL.md': 'a', '~/u/f': 'f' });
    const t = new TrashStore(ctx);
    const { entryId } = await t.put([join(home, 's/dir'), join(home, 'u/f')], 'remove');
    const { rm } = await import('node:fs/promises');
    await rm(join(home, 'u'), { recursive: true });
    await expect(t.restore(entryId)).rejects.toThrow(/não existe/);
    await expect(lstat(join(home, 's/dir'))).rejects.toThrow();
    expect((await t.list()).length).toBe(1);
  });
  it("empty requires 'esvaziar'", async () => {
    const { home, ctx } = await setup({ '~/a': 'a', '~/b': 'b' });
    const t = new TrashStore(ctx);
    await t.put([join(home, 'a')], 'x');
    await t.put([join(home, 'b')], 'y');
    await expect(t.empty('sim')).rejects.toThrow();
    expect((await t.list()).length).toBe(2);
    expect(await t.empty('esvaziar')).toBe(2);
    expect(await t.list()).toEqual([]);
    expect(await t.empty('esvaziar')).toBe(0);
  });
  it('empty on a missing trash dir returns 0', async () => {
    const { ctx } = await setup();
    expect(await new TrashStore(ctx).empty('esvaziar')).toBe(0);
  });
  it('listWithSizes adds the byte size of each item (links not followed); list() stays without sizes', async () => {
    const { home, ctx } = await setup({
      '~/s/dir/SKILL.md': 'abcd',
      '~/s/dir/sub/x.txt': '123456',
      '~/s/big/a': 'x'.repeat(100),
      '~/s/link': { link: '~/s/big' },
    });
    const t = new TrashStore({ ...ctx, now: when });
    await t.put([join(home, 's/dir'), join(home, 's/link')], 'remove');
    const [e] = await t.listWithSizes();
    expect(e!.items[0]!.size).toBe(10);
    // a link counts its own size, never the 100 bytes it points to
    expect(e!.items[1]!.size).toBeLessThan(100);
    expect(e!.items[1]!.size).toBeGreaterThan(0);
    expect(e!.items.every((i) => i.capped === undefined)).toBe(true);
    const [plain] = await t.list();
    expect('size' in plain!.items[0]!).toBe(false);
  });
  it('listWithSizes stops counting a huge folder and marks it capped', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 30; i++) files[`~/s/dir/f${i}`] = 'ab';
    const { home, ctx } = await setup(files);
    const t = new TrashStore({ ...ctx, now: when }, { sizeLimit: 10 });
    await t.put([join(home, 's/dir')], 'remove');
    const [e] = await t.listWithSizes();
    expect(e!.items[0]!.capped).toBe(true);
    expect(e!.items[0]!.size).toBeLessThan(60);
  });
  it('listWithSizes caches finished entries by id (no second walk) and forgets them on restore and empty', async () => {
    const { home, ctx } = await setup({ '~/s/a/x': 'abc', '~/s/b': 'bb' });
    const walked: string[] = [];
    const t = new TrashStore({ ...ctx, now: when }, { onSizeWalk: (p) => walked.push(p) });
    const { entryId } = await t.put([join(home, 's/a')], 'remove');
    expect((await t.listWithSizes())[0]!.items[0]!.size).toBe(3);
    const first = walked.length;
    expect(first).toBeGreaterThan(0);
    expect((await t.listWithSizes())[0]!.items[0]!.size).toBe(3);
    expect(walked.length).toBe(first);
    await t.restore(entryId);
    // same second, same op: the new entry gets the same id and must be measured again
    await t.put([join(home, 's/b')], 'remove');
    expect((await t.listWithSizes())[0]!.items[0]!.size).toBe(2);
    expect(walked.length).toBeGreaterThan(first);
  });
  it('listWithSizes does not cache a partial entry', async () => {
    const { home, ctx } = await setup({ '~/s/a': 'abc' });
    const walked: string[] = [];
    const t = new TrashStore({ ...ctx, now: when }, { onSizeWalk: (p) => walked.push(p) });
    const { entryId } = await t.put([join(home, 's/a')], 'remove');
    const mf = join(ctx.hubDir, 'trash', entryId, 'manifest.json');
    await writeFile(mf, JSON.stringify({ ...JSON.parse(await readFile(mf, 'utf8')), status: 'partial' }));
    await t.listWithSizes();
    const n = walked.length;
    await t.listWithSizes();
    expect(walked.length).toBeGreaterThan(n);
  });
  it('listWithSizes shares one budget per call: past it, items are capped and not cached', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 6; i++) files[`~/s/d${i}/f`] = 'ab';
    const { home, ctx } = await setup(files);
    const t = new TrashStore({ ...ctx, now: when }, { sizeBudget: 5 });
    for (let i = 0; i < 6; i++) await t.put([join(home, `s/d${i}`)], `op${i}`);
    const list = await t.listWithSizes();
    const capped = list.flatMap((e) => e.items).filter((i) => i.capped);
    expect(capped.length).toBeGreaterThan(0);
    expect(list.flatMap((e) => e.items).filter((i) => !i.capped).length).toBeGreaterThan(0);
  });
  it('listWithSizes never walks a manifest item outside <trash>/<entryId>/items (size unknown)', async () => {
    const { home, ctx } = await setup({ '~/s/a': 'abc', '~/secret/big': 'x'.repeat(500) });
    const walked: string[] = [];
    const t = new TrashStore({ ...ctx, now: when }, { onSizeWalk: (p) => walked.push(p) });
    const { entryId } = await t.put([join(home, 's/a')], 'remove');
    const mf = join(ctx.hubDir, 'trash', entryId, 'manifest.json');
    const m = JSON.parse(await readFile(mf, 'utf8'));
    m.items.push({ from: join(home, 'x'), to: join(home, 'secret'), kind: 'dir' });
    m.items.push({ from: join(home, 'y'), to: join(ctx.hubDir, 'trash', entryId, 'items', '..', '..', '..', '..', 'secret'), kind: 'dir' });
    await writeFile(mf, JSON.stringify(m));
    const [e] = await t.listWithSizes();
    expect(e!.items.map((i) => i.size)).toEqual([3, null, null]);
    expect(walked.some((p) => p.includes('secret'))).toBe(false);
  });
});

describe('TrashStore safety', () => {
  const exdev = () => Object.assign(new Error('x'), { code: 'EXDEV' });
  it('put on cross-volume throws CROSS_VOLUME, leaves source intact and no entry', async () => {
    const { home, ctx } = await setup({ '~/s/dir/SKILL.md': 'a' });
    const t = new TrashStore(ctx, { rename: async () => { throw exdev(); } });
    await expect(t.put([join(home, 's/dir')], 'rm')).rejects.toMatchObject({ code: 'CROSS_VOLUME', message: 'Item em outro volume; mova manualmente' });
    expect(await readFile(join(home, 's/dir/SKILL.md'), 'utf8')).toBe('a');
    expect(await readdir(join(ctx.hubDir, 'trash'))).toEqual([]);
  });
  it('restore on cross-volume throws CROSS_VOLUME and keeps the item in trash', async () => {
    const { home, ctx } = await setup({ '~/s/dir/SKILL.md': 'a' });
    const { entryId } = await new TrashStore(ctx).put([join(home, 's/dir')], 'rm');
    const t = new TrashStore(ctx, { rename: async () => { throw exdev(); } });
    await expect(t.restore(entryId)).rejects.toMatchObject({ code: 'CROSS_VOLUME' });
    expect((await new TrashStore(ctx).list()).length).toBe(1);
    await expect(lstat(join(home, 's/dir'))).rejects.toThrow();
  });
  it('restore refuses when a destination appears just before its rename and undoes earlier moves', async () => {
    const { home, ctx } = await setup({ '~/s/a': 'a', '~/s/b': 'b' });
    const { entryId } = await new TrashStore(ctx).put([join(home, 's/a'), join(home, 's/b')], 'rm');
    let calls = 0;
    const t = new TrashStore(ctx, {
      rename: async (f, to) => {
        await rename(f, to);
        if (++calls === 1) await writeFile(join(home, 's/b'), 'novo');
      },
    });
    await expect(t.restore(entryId)).rejects.toThrow(/já existe/);
    expect(await readFile(join(home, 's/b'), 'utf8')).toBe('novo');
    await expect(lstat(join(home, 's/a'))).rejects.toThrow();
    expect((await new TrashStore(ctx).list())[0].items.length).toBe(2);
  });
  it('empty refuses when the trash dir is a symlink and deletes nothing', async () => {
    const { home, ctx } = await setup({ '~/victim/20261221-153005-x/manifest.json': '{}', '~/victim/keep': 'k' });
    await mkdir(ctx.hubDir, { recursive: true });
    await symlink(join(home, 'victim'), join(ctx.hubDir, 'trash'));
    await expect(new TrashStore(ctx).empty('esvaziar')).rejects.toThrow();
    expect(await readFile(join(home, 'victim/keep'), 'utf8')).toBe('k');
    expect(await readFile(join(home, 'victim/20261221-153005-x/manifest.json'), 'utf8')).toBe('{}');
  });
  it('empty with entries (id + createdAt) deletes only those (unknown ids ignored) and keeps the rest', async () => {
    const { home, ctx } = await setup({ '~/s/a': 'a', '~/s/b': 'b' });
    const t = new TrashStore({ ...ctx, now: () => new Date(2026, 11, 21, 15, 30, 5) });
    const a = await t.put([join(home, 's/a')], 'one');
    const b = await t.put([join(home, 's/b')], 'two');
    const ea = (await t.list()).find((e) => e.entryId === a.entryId)!;
    expect(await t.empty('esvaziar', [{ id: a.entryId, createdAt: ea.createdAt }, { id: '20991231-000000-nope', createdAt: ea.createdAt }])).toBe(1);
    expect((await t.list()).map((e) => e.entryId)).toEqual([b.entryId]);
    expect(await readFile(join(ctx.hubDir, 'trash', b.entryId, 'items', '1-b'), 'utf8')).toBe('b');
  });
  it('empty unlinks symlink children, skips non-entries, never touches link targets', async () => {
    const { home, ctx } = await setup({ '~/out/f': 'f', '~/a': 'a' });
    const t = new TrashStore(ctx);
    await t.put([join(home, 'a')], 'x');
    await symlink(join(home, 'out'), join(ctx.hubDir, 'trash', '20261221-153005-evil'));
    await writeFile(join(ctx.hubDir, 'trash', '.DS_Store'), 'ds');
    expect(await t.empty('esvaziar')).toBe(2);
    expect(await readFile(join(home, 'out/f'), 'utf8')).toBe('f');
    expect(await readdir(join(ctx.hubDir, 'trash'))).toEqual(['.DS_Store']);
  });
  it('rollback failure leaves a manifest listing the orphaned item', async () => {
    const { home, ctx } = await setup({ '~/s/a': 'a', '~/s/b': 'b' });
    let calls = 0;
    const t = new TrashStore(ctx, {
      rename: async (f, to) => {
        calls++;
        if (calls === 1) return rename(f, to);
        if (calls === 2) throw exdev();
        throw Object.assign(new Error('io'), { code: 'EIO' });
      },
    });
    await expect(t.put([join(home, 's/a'), join(home, 's/b')], 'rm')).rejects.toThrow(/falha ao desfazer.*s\/a/);
    const [entry] = await new TrashStore(ctx).list();
    expect(entry.items.map((i) => i.from)).toEqual([join(home, 's/a')]);
    expect(entry.status).toBe('partial');
    expect(await readFile(entry.items[0].to, 'utf8')).toBe('a');
    expect(await readFile(join(home, 's/b'), 'utf8')).toBe('b');
  });
});

describe('JournalStore', () => {
  it('journal json never contains request content (editFile/editInstructions)', async () => {
    const { ctx } = await setup();
    const j = new JournalStore(ctx);
    const id = await j.begin({
      ...plan([]),
      requests: [
        { op: 'editFile', copyId: 'c', relPath: 'SKILL.md', content: 'SEGREDO123', baseHash: 'h' },
        { op: 'editInstructions', content: 'SEGREDO123 two', baseHash: 'h' },
      ],
    });
    const raw = await readFile(join(ctx.hubDir, 'journal', `${id}.json`), 'utf8');
    expect(raw).not.toContain('SEGREDO123');
    expect((await j.get(id)).requests[0]).toMatchObject({ op: 'editFile', contentHash: expect.any(String), length: 10 });
  });
  const when = () => new Date(2026, 11, 21, 15, 30, 5);
  it('journal json never contains file content', async () => {
    const { home, ctx } = await setup({ '~/f.txt': 'SEGREDO123 antigo' });
    const j = new JournalStore({ ...ctx, now: when });
    const w = { kind: 'writeFile', path: join(home, 'f.txt'), content: 'SEGREDO123' } as const;
    const id = await j.begin(plan([w]));
    expect(id).toMatch(/^20261221-153005-[0-9a-f]{6}$/);
    const bk = await j.backup(id, join(home, 'f.txt'));
    await j.record(id, {
      step: w,
      undo: [{ kind: 'writeFile', path: join(home, 'f.txt'), content: 'SEGREDO123 antigo' }, { kind: 'writeFile', path: join(home, 'f.txt'), backupPath: bk }],
      after: { [join(home, 'f.txt')]: 'hash:abc' },
    });
    await j.finish(id, 'done');
    const raw = await readFile(join(ctx.hubDir, 'journal', `${id}.json`), 'utf8');
    expect(raw).not.toContain('SEGREDO123');
    const got = await j.get(id);
    expect(got.steps[0]).toMatchObject({ kind: 'writeFile', length: 10 });
    expect(got.entries[0].undo[1]).toEqual({ kind: 'writeFile', path: join(home, 'f.txt'), backupPath: bk });
    expect(got.status).toBe('done');
    expect(got.finishedAt).toBe(when().toISOString());
    expect(await mode(join(ctx.hubDir, 'journal', `${id}.json`))).toBe(0o600);
    expect(await mode(join(ctx.hubDir, 'journal'))).toBe(0o700);
  });
  it('backup copies bytes with mode 0600 and increments n', async () => {
    const { home, ctx } = await setup({ '~/f.txt': 'um' });
    const j = new JournalStore(ctx);
    const id = await j.begin(plan([]));
    const b1 = await j.backup(id, join(home, 'f.txt'));
    await writeFile(join(home, 'f.txt'), 'dois');
    const b2 = await j.backup(id, join(home, 'f.txt'));
    expect(b1).toBe(join(ctx.hubDir, 'backups', id, '1'));
    expect(b2).toBe(join(ctx.hubDir, 'backups', id, '2'));
    expect(await readFile(b1, 'utf8')).toBe('um');
    expect(await readFile(b2, 'utf8')).toBe('dois');
    expect(await mode(b1)).toBe(0o600);
    expect(await mode(join(ctx.hubDir, 'backups', id))).toBe(0o700);
  });
  it('list returns newest first with step counts; failed keeps error', async () => {
    const { ctx } = await setup();
    let t = 0;
    const j = new JournalStore({ ...ctx, now: () => new Date(2026, 11, 21, 10, 0, t++) });
    const a = await j.begin(plan([{ kind: 'mkdir', path: '/x' }]));
    const b = await j.begin(plan([]));
    await j.finish(a, 'failed', 'boom');
    const l = await j.list();
    expect(l.map((s) => s.id)).toEqual([b, a]);
    expect(l[1]).toMatchObject({ title: 'T', status: 'failed', steps: 1 });
    expect((await j.get(a)).error).toBe('boom');
  });
  it('concurrent records are not lost and bad ids are rejected', async () => {
    const { ctx } = await setup();
    const j = new JournalStore(ctx);
    const id = await j.begin(plan([]));
    await Promise.all([1, 2, 3, 4].map((n) => j.record(id, { step: { kind: 'mkdir', path: `/${n}` }, undo: [], after: {} })));
    expect((await j.get(id)).entries.length).toBe(4);
    await expect(j.get('../etc/passwd')).rejects.toThrow();
  });
});
