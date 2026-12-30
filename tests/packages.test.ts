import { mkdir, readdir, readFile, readlink, rename, rm, symlink, writeFile, cp } from 'node:fs/promises';
import { join } from 'node:path';
import type { InjectOptions } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../server/app.js';
import { loadAgentsConfig } from '../server/config.js';
import { buildInventory } from '../server/discovery/inventory.js';
import type { ExecResult } from '../server/ops/executor.js';
import type { Plan } from '../server/ops/types.js';
import { buildCatalog } from '../server/packages/catalog.js';
import { parseBlock, quotedPaths, replaceBlock, row } from '../server/packages/playbook.js';
import type { Catalog } from '../server/packages/types.js';
import { PathPolicy } from '../server/security/paths.js';
import { startWatcher } from '../server/watch.js';
import { makeFakeHome, type FakeHomeSpec } from './helpers/fakeHome.js';
import { HAND_PLAYBOOK, PACKAGES_HOME } from './helpers/packagesHome.js';

const TOKEN = 'a'.repeat(43);
const HOST = '127.0.0.1:4317';
const LIB = 'dev/skill-packages';
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function setup(extra: FakeHomeSpec = {}, base: FakeHomeSpec = PACKAGES_HOME) {
  const fh = await makeFakeHome({ '~/.agents/skills/a/SKILL.md': '---\nname: a\ndescription: d\n---\n', '~/.claude/skills/b/SKILL.md': '---\nname: b\ndescription: d\n---\n', ...base, ...extra });
  cleanups.push(fh.cleanup);
  const opened: string[][] = [];
  const app = await buildApp({
    ctx: fh.ctx,
    token: TOKEN,
    port: 4317,
    verifyRunner: async () => {
      throw new Error('codex not run in tests');
    },
    opener: async (p) => void opened.push(p),
    distDir: join(fh.home, 'no-dist'),
    watch: false,
  });
  cleanups.push(() => app.close());
  const call = async <T = any>(method: 'GET' | 'POST', url: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const o: InjectOptions = { method, url, headers: { host: HOST, 'x-agent-hub-token': TOKEN, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) } };
    if (method === 'POST') o.payload = JSON.stringify(body ?? {});
    const r = await app.inject(o);
    return { status: r.statusCode, body: r.json() as T };
  };
  const run = async (request: unknown) => {
    const plan = await call<Plan>('POST', '/api/plan', { requests: [request] });
    if (plan.status !== 200) return { plan, exec: null };
    return { plan, exec: await call<ExecResult>('POST', '/api/execute', { planId: plan.body.id }) };
  };
  const cat = () => buildCatalog(fh.ctx);
  const p = (rel: string) => join(fh.home, rel);
  return { ...fh, call, run, cat, p, opened };
}

const idOf = (c: Catalog, name: string) => c.skills.find((s) => s.name === name)!.id;
const save = (name: string, refs: string[], baseHash: string | null = null, description = 'Conjunto de teste') => ({ op: 'savePlaybook', name, description, refs, baseHash });

describe('config', () => {
  it('keeps playbooks inside root and root inside home', async () => {
    const fh = await makeFakeHome({});
    cleanups.push(fh.cleanup);
    const raw = JSON.parse(await readFile('agents.config.json', 'utf8'));
    const load = async (packages: unknown) => {
      await writeFile(join(fh.home, 'c.json'), JSON.stringify({ ...raw, packages }));
      return loadAgentsConfig(fh.home, join(fh.home, 'c.json'));
    };
    expect((await load({ root: '~/p', playbooks: '~/p/playbooks' })).packages).toEqual({ root: join(fh.home, 'p'), playbooks: join(fh.home, 'p/playbooks') });
    expect((await load(undefined)).packages).toBeUndefined();
    await expect(load({ root: '/etc', playbooks: '/etc/x' })).rejects.toThrow(/outside home/);
    await expect(load({ root: '~/p', playbooks: '~/p' })).rejects.toThrow(/inside packages.root/);
    await expect(load({ root: '~/p', playbooks: '~/q' })).rejects.toThrow(/inside packages.root/);
  });
});

describe('path policy', () => {
  it('writes only in playbooks; the library is not a known root', async () => {
    const { ctx, p } = await setup();
    const policy = new PathPolicy(ctx);
    await expect(policy.assertWritable(p(`${LIB}/playbooks/novo/PLAYBOOK.md`))).resolves.toBeTruthy();
    for (const rel of [LIB, `${LIB}/README.md`, `${LIB}/design/unslop/skills/unslop/SKILL.md`, `${LIB}/novo`, `${LIB}/playbooks-2/x`]) {
      await expect(policy.assertWritable(p(rel))).rejects.toMatchObject({ code: 'OUTSIDE_ROOTS' });
    }
    expect(policy.isInsideKnownRoot(p(`${LIB}/design/unslop`))).toBe(false);
  });
});

describe('catalog', () => {
  it('lists packages and their own skills, not the copies', async () => {
    const c = await (await setup()).cat();
    expect(c.present).toBe(true);
    expect(c.groups).toEqual(['design', 'dev']);
    const names = (id: string) => c.packages.find((p) => p.id === id)!.skillIds.map((s) => c.skills.find((x) => x.id === s)!.name).sort();
    expect(c.packages.map((p) => p.id)).toEqual(['design/antialgorithm', 'design/so-referencias', 'design/taste', 'design/unslop', 'dev/everything', 'dev/understand']);
    expect(names('design/unslop')).toEqual(['unslop']);
    expect(names('design/taste')).toEqual(['design-taste', 'taste-brand-mark']);
    expect(names('design/antialgorithm')).toEqual(['antialgorithm']);
    expect(names('design/so-referencias')).toEqual([]);
    expect(names('dev/everything')).toEqual(['review', 'tdd']);
    expect(names('dev/understand')).toEqual(['explain']);
  });

  it('takes a package placed directly in the root', async () => {
    const c = await (await setup({ [`~/${LIB}/solto/SKILL.md`]: '---\nname: solto\n---\n' })).cat();
    expect(c.packages.find((p) => p.id === 'solto')).toMatchObject({ group: '', name: 'solto' });
  });

  it('is empty, without error, when the folder or the config is missing', async () => {
    const { ctx, cat } = await setup({}, {});
    expect(await cat()).toMatchObject({ present: false, packages: [], playbooks: [] });
    const { packages: _, ...config } = ctx.config;
    expect(await buildCatalog({ ...ctx, config })).toMatchObject({ root: null, present: false });
  });

  it('does not change the inventory of installed skills', async () => {
    const { ctx } = await setup();
    expect((await buildInventory(ctx)).skills.map((s) => s.name)).toEqual(['a', 'b']);
  });

  it('reads the skill paths quoted by a hand-written playbook', async () => {
    const c = await (await setup()).cat();
    const pb = c.playbooks.find((p) => p.name === 'refatoracao')!;
    expect(pb).toMatchObject({ title: 'Playbook: Refatoração', description: 'Plano escrito à mão, em fases.', editable: false });
    expect(pb.refs.map((r) => r.name).sort()).toEqual(['design-taste', 'taste-brand-mark', 'unslop']);
  });

  it('masks secrets in descriptions', async () => {
    const secret = 'sk-live-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456';
    const { call } = await setup({ [`~/${LIB}/design/s/SKILL.md`]: `---\nname: s\ndescription: use ${secret}\n---\n` });
    const r = await call('GET', '/api/packages');
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toContain(secret);
  });
});

describe('playbook text', () => {
  it('round-trips rows, also with odd paths', () => {
    const r = row('a|b`c', 'g/p', '../../g/p (v2)/skills/á');
    const text = `x\n<!-- agent-hub:skills -->\n${r.line}\n<!-- /agent-hub:skills -->\n`;
    expect(parseBlock(text)!.rows).toEqual([{ name: 'a b c', rel: '../../g/p (v2)/skills/á', line: r.line }]);
  });

  it('needs exactly one pair of markers, in order', () => {
    const s = '<!-- agent-hub:skills -->';
    const e = '<!-- /agent-hub:skills -->';
    for (const t of ['', s, e, `${e}${s}`, `${s}${e}${s}${e}`]) expect(parseBlock(t)).toBeNull();
  });

  it('replaces only the block, byte for byte, keeping CRLF', () => {
    const before = '# T\r\n\r\nmeu texto  \r\n<!-- agent-hub:skills -->\r\nvelho\r\n<!-- /agent-hub:skills -->';
    const next = replaceBlock(`${before}\r\n\tfim\r\n`, [])!;
    expect(next.startsWith('# T\r\n\r\nmeu texto  \r\n<!--')).toBe(true);
    expect(next.endsWith('<!-- /agent-hub:skills -->\r\n\tfim\r\n')).toBe(true);
    expect(next.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('quotes whole paths only', () => {
    const rels = ['g/p', 'g/p/skills/a', 'solto'];
    expect(quotedPaths('usa /x/g/p/skills/a/SKILL.md', rels)).toEqual(['g/p/skills/a']);
    expect(quotedPaths('usa g/p.', rels)).toEqual(['g/p']);
    expect(quotedPaths('g/p-2 xg/p g/p/skills/ab solto', rels)).toEqual([]);
  });
});

describe('savePlaybook', () => {
  it('creates one file, shows its links, and undoes to nothing', async () => {
    const { run, cat, p, call } = await setup();
    const c = await cat();
    const refs = [idOf(c, 'unslop'), idOf(c, 'tdd')];
    const { exec } = await run(save('landing-page', refs));
    expect(exec!.status).toBe(200);
    expect(await readdir(p(`${LIB}/playbooks/landing-page`))).toEqual(['PLAYBOOK.md']);
    const text = await readFile(p(`${LIB}/playbooks/landing-page/PLAYBOOK.md`), 'utf8');
    expect(text).toContain('| `unslop` | `design/unslop` | [SKILL.md](../../design/unslop/skills/unslop/SKILL.md) |');
    const pb = (await cat()).playbooks.find((x) => x.name === 'landing-page')!;
    expect(pb).toMatchObject({ editable: true, description: 'Conjunto de teste' });
    expect(pb.refs.map((r) => r.id)).toEqual(refs);
    expect(pb.refs.every((r) => r.id === r.skillId)).toBe(true);

    const undo = await call<Plan>('POST', `/api/journal/${exec!.body.journalId}/undo-plan`);
    expect((await call('POST', '/api/execute', { planId: undo.body.id })).status).toBe(200);
    expect(await readdir(p(`${LIB}/playbooks`))).toEqual(['README.md', 'refatoracao']);
  });

  it('creates the playbooks folder when it is missing', async () => {
    const { run, cat, p } = await setup();
    await rm(p(`${LIB}/playbooks`), { recursive: true });
    expect((await run(save('x', [idOf(await cat(), 'tdd')]))).exec!.status).toBe(200);
  });

  it('updates only the block and keeps what was written around it', async () => {
    const { run, cat, p } = await setup();
    const c = await cat();
    await run(save('x', [idOf(c, 'unslop'), idOf(c, 'tdd')]));
    const file = p(`${LIB}/playbooks/x/PLAYBOOK.md`);
    await writeFile(file, `${await readFile(file, 'utf8')}\n## Minhas notas\n\nintocadas\n`);
    const hash = (await cat()).playbooks.find((x) => x.name === 'x')!.hash;
    expect((await run(save('x', [idOf(c, 'tdd'), idOf(c, 'explain')], hash))).exec!.status).toBe(200);
    const text = await readFile(file, 'utf8');
    expect(text).toContain('## Minhas notas\n\nintocadas\n');
    expect(text).not.toContain('unslop');
    expect((await cat()).playbooks.find((x) => x.name === 'x')!.refs.map((r) => r.name)).toEqual(['tdd', 'explain']);
  });

  it('refuses a taken or invalid name, an unknown skill, a stale file and a hand-written playbook', async () => {
    const { run, cat, p } = await setup();
    const c = await cat();
    const tdd = idOf(c, 'tdd');
    const code = async (r: unknown) => ((await run(r)).plan.body as unknown as { error: string }).error;
    expect(await code(save('refatoracao', [tdd]))).toBe('NAME_TAKEN');
    for (const bad of ['../x', 'Com Espaço', '', '.oculto']) expect(await code(save(bad, [tdd]))).toBe('INVALID_INPUT');
    expect(await code(save('x', ['0123456789ab']))).toBe('NOT_FOUND');
    expect(await code(save('x', [tdd], null, 'a\nb'))).toBe('INVALID_INPUT');
    expect(await code(save('x', [tdd], null, '<!-- agent-hub:skills -->'))).toBe('INVALID_INPUT');
    expect(await code(save('refatoracao', [tdd], c.playbooks[0]!.hash))).toBe('READ_ONLY');
    expect(await readFile(p(`${LIB}/playbooks/refatoracao/PLAYBOOK.md`), 'utf8')).toBe(HAND_PLAYBOOK);
    await run(save('x', [tdd]));
    expect(await code(save('x', [], 'f'.repeat(64)))).toBe('STALE');
  });

  it('warns before dropping lines written by hand inside the block', async () => {
    const { run, cat, p } = await setup();
    await run(save('x', [idOf(await cat(), 'tdd')]));
    const file = p(`${LIB}/playbooks/x/PLAYBOOK.md`);
    await writeFile(file, (await readFile(file, 'utf8')).replace('<!-- /agent', 'minha linha\n<!-- /agent'));
    const pb = (await cat()).playbooks.find((x) => x.name === 'x')!;
    expect((await run(save('x', [], pb.hash))).plan.body.warnings.join()).toMatch(/1 linha escrita à mão/);
  });

  it('keeps ids and links when skills are moved or copied into the folder, or go missing', async () => {
    const { run, cat, p } = await setup();
    const c = await cat();
    const [unslop, tdd, explain] = ['unslop', 'tdd', 'explain'].map((n) => idOf(c, n)) as [string, string, string];
    await run(save('x', [unslop, tdd, explain]));
    const dir = p(`${LIB}/playbooks/x`);
    await rename(p(`${LIB}/design/unslop/skills/unslop`), join(dir, 'unslop'));
    await cp(p(`${LIB}/dev/everything/skills/tdd`), join(dir, 'tdd'), { recursive: true });
    await rm(p(`${LIB}/dev/understand/plugin/skills/explain`), { recursive: true });
    const after = await cat();
    const pb = after.playbooks.find((x) => x.name === 'x')!;
    expect(pb.refs.map((r) => r.id)).toEqual([unslop, tdd, explain]);
    const target = (id: string) => after.skills.find((s) => s.id === pb.refs.find((r) => r.id === id)!.skillId)?.copy.path;
    expect(target(unslop)).toBe(join(dir, 'unslop'));
    expect(target(tdd)).toBe(p(`${LIB}/dev/everything/skills/tdd`));
    expect(target(explain)).toBeUndefined();
    // saving again keeps the three rows as they were
    const before = await readFile(join(dir, 'PLAYBOOK.md'), 'utf8');
    await run(save('x', [unslop, tdd, explain], pb.hash));
    expect(await readFile(join(dir, 'PLAYBOOK.md'), 'utf8')).toBe(before);
  });

  it('lists a skill dropped into the folder by hand', async () => {
    const { run, cat, p } = await setup();
    await run(save('x', []));
    await mkdir(p(`${LIB}/playbooks/x/minha`), { recursive: true });
    await writeFile(p(`${LIB}/playbooks/x/minha/SKILL.md`), '---\nname: minha\n---\n');
    expect((await cat()).playbooks.find((x) => x.name === 'x')!.refs.map((r) => r.name)).toEqual(['minha']);
  });
});

describe('activatePackage', () => {
  it('links the skill by its own name, shown as external, and undoes', async () => {
    const { run, cat, p, ctx, call } = await setup();
    const id = idOf(await cat(), 'design-taste');
    const { exec } = await run({ op: 'activatePackage', skillId: id, target: 'claude' });
    expect(exec!.status).toBe(200);
    expect(await readlink(p('.claude/skills/design-taste'))).toBe(p(`${LIB}/design/taste/skills/taste-skill`));
    const inv = await buildInventory(ctx);
    expect(inv.skills.find((s) => s.name === 'design-taste')!.cells.claude!.states).toEqual(['external']);
    const again = await run({ op: 'activatePackage', skillId: id, target: 'claude' });
    expect(again.plan.body).toMatchObject({ error: 'ALREADY_ACTIVE' });
    const undo = await call<Plan>('POST', `/api/journal/${exec!.body.journalId}/undo-plan`);
    await call('POST', '/api/execute', { planId: undo.body.id });
    await expect(readlink(p('.claude/skills/design-taste'))).rejects.toThrow();
  });

  it('refuses a taken name, a read-only agent and an unknown skill', async () => {
    const { run, cat } = await setup({ '~/.agents/skills/tdd/SKILL.md': '---\nname: tdd\n---\n' });
    const c = await cat();
    const code = async (skillId: string, target: string) => (await run({ op: 'activatePackage', skillId, target })).plan.body;
    expect(await code(idOf(c, 'tdd'), 'shared')).toMatchObject({ error: 'NAME_TAKEN' });
    expect(await code(idOf(c, 'unslop'), 'antigravity')).toMatchObject({ error: 'READ_ONLY_AGENT' });
    expect(await code('0123456789ab', 'claude')).toMatchObject({ error: 'NOT_FOUND' });
  });
});

describe('reading routes', () => {
  it('reads and opens library skills by id; write operations refuse them', async () => {
    const { call, run, cat, opened, p } = await setup();
    const id = idOf(await cat(), 'unslop');
    expect((await call('GET', `/api/skills/${id}/files`)).body).toEqual([{ relPath: 'SKILL.md', size: expect.any(Number) }]);
    const file = await call('GET', `/api/skills/${id}/file?rel=SKILL.md`);
    expect(file.body.content).toContain('# unslop');
    expect((await call('POST', `/api/skills/${id}/open-editor`)).status).toBe(200);
    expect(opened[0]![0]).toBe(p(`${LIB}/design/unslop/skills/unslop`));
    expect((await run({ op: 'editFile', copyId: id, relPath: 'SKILL.md', content: 'x', baseHash: file.body.hash })).plan.body).toMatchObject({ error: 'NOT_FOUND' });
    expect((await run({ op: 'remove', copyId: id })).plan.body).toMatchObject({ error: 'NOT_FOUND' });
  });

  it('opens a playbook by name, never a path', async () => {
    const { call, opened, p } = await setup();
    expect((await call('POST', '/api/packages/playbooks/refatoracao/open-editor')).status).toBe(200);
    expect(opened).toEqual([[p(`${LIB}/playbooks/refatoracao`), p(`${LIB}/playbooks/refatoracao/PLAYBOOK.md`)]]);
    for (const n of ['nada', '..%2Fdesign', '..']) expect((await call('POST', `/api/packages/playbooks/${n}/open-editor`)).status).toBe(404);
    expect(opened).toHaveLength(1);
  });
});

describe('canvas', () => {
  const board = { positions: { 'pkg:design/unslop': { x: 10, y: -5.5 } }, shown: [] };

  it('saves, reloads and refuses an old revision', async () => {
    const { call } = await setup();
    expect((await call('GET', '/api/canvas')).body).toEqual({ rev: 0, library: { positions: {}, shown: [] }, tabs: [] });
    expect((await call('POST', '/api/canvas', { rev: 0, library: board, tabs: [] })).body).toEqual({ rev: 1 });
    expect((await call('GET', '/api/canvas')).body).toEqual({ rev: 1, library: board, tabs: [] });
    expect((await call('POST', '/api/canvas', { rev: 0, library: board, tabs: [] })).status).toBe(409);
  });

  it('lets only one of two simultaneous saves win', async () => {
    const { call } = await setup();
    const r = await Promise.all([1, 2].map(() => call('POST', '/api/canvas', { rev: 0, library: board, tabs: [] })));
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
  });

  it('refuses unknown fields and bad numbers', async () => {
    const { call } = await setup();
    for (const library of [{ ...board, x: 1 }, { positions: { a: { x: 'a', y: 0 } }, shown: [] }, { positions: {}, shown: [{ id: '../x', name: '' }] }]) {
      expect((await call('POST', '/api/canvas', { rev: 0, library, tabs: [] })).status).toBe(400);
    }
  });

  it('sets an unreadable file aside instead of overwriting it', async () => {
    const { call, p } = await setup({ '~/.agent-hub/canvas.json': '{oops' });
    expect((await call('GET', '/api/canvas')).body).toMatchObject({ rev: 0, recovered: true });
    const aside = (await readdir(p('.agent-hub'))).find((n) => n.startsWith('canvas.json.corrompido-'))!;
    expect(await readFile(p(`.agent-hub/${aside}`), 'utf8')).toBe('{oops');
    expect((await call('POST', '/api/canvas', { rev: 0, library: board, tabs: [] })).status).toBe(200);
  });
});

describe('after the server review', () => {
  const skillMd = (name: string) => `---\nname: ${name}\ndescription: d\n---\n`;

  it('neither lists nor writes playbooks through a linked folder', async () => {
    const { run, cat, p, ctx } = await setup();
    await rm(p(`${LIB}/playbooks`), { recursive: true });
    await symlink('design', p(`${LIB}/playbooks`));
    const c = await cat();
    expect(c.playbooks).toEqual([]);
    expect((await run(save('novo', [idOf(c, 'tdd')]))).plan.body).toMatchObject({ error: 'READ_ONLY' });
    await expect(new PathPolicy(ctx).assertWritable(p(`${LIB}/design/novo`))).rejects.toMatchObject({ code: 'OUTSIDE_ROOTS' });
  });

  it('treats a linked library as missing, in the list and when saving', async () => {
    const { run, cat, p, ctx } = await setup();
    await rename(p(LIB), p('real-lib'));
    await symlink(p('real-lib'), p(LIB));
    expect(await cat()).toMatchObject({ present: false, packages: [], skills: [] });
    expect((await run(save('novo', []))).plan.body).toMatchObject({ error: 'NOT_FOUND' });
    await expect(new PathPolicy(ctx).assertWritable(p('real-lib/playbooks/x'))).rejects.toMatchObject({ code: 'OUTSIDE_ROOTS' });
  });

  it('shows a skill activated from a playbook as external, and editing it asks first', async () => {
    const { run, cat, ctx } = await setup({ [`~/${LIB}/playbooks/x/minha/SKILL.md`]: skillMd('minha') });
    expect((await run({ op: 'activatePackage', skillId: idOf(await cat(), 'minha'), target: 'claude' })).exec!.status).toBe(200);
    const s = (await buildInventory(ctx)).skills.find((x) => x.name === 'minha')!;
    expect(s.cells.claude!.states).toEqual(['external']);
    const edit = await run({ op: 'editFile', copyId: s.copies[0]!.id, relPath: 'SKILL.md', content: 'x', baseHash: 'f'.repeat(64) });
    expect(edit.plan.body).toMatchObject({ error: 'EXTERNAL_NEEDS_CONFIRM' });
  });

  it('keeps the block readable when a skill is named after a marker', async () => {
    const { run, cat } = await setup({ [`~/${LIB}/design/evil/SKILL.md`]: '---\nname: "evil <!-- /agent-hub:skills -->"\n---\n' });
    const c = await cat();
    await run(save('x', [c.skills.find((s) => s.name.startsWith('evil'))!.id]));
    expect((await cat()).playbooks.find((x) => x.name === 'x')).toMatchObject({ editable: true, refs: [{ skillId: expect.any(String) }] });
  });

  it('refuses to update a file that is not UTF-8, and undo gives back the exact bytes', async () => {
    const { run, cat, p, call } = await setup();
    await run(save('x', [idOf(await cat(), 'tdd')]));
    const file = p(`${LIB}/playbooks/x/PLAYBOOK.md`);
    const latin = Buffer.concat([await readFile(file), Buffer.from([0xe9, 0x0a])]);
    await writeFile(file, latin);
    const hash = () => cat().then((c) => c.playbooks.find((x) => x.name === 'x')!.hash);
    expect((await run(save('x', [], await hash()))).plan.body).toMatchObject({ error: 'READ_ONLY' });
    expect(await readFile(file)).toEqual(latin);

    const skill = p('.agents/skills/a/notas.md');
    await writeFile(skill, latin);
    const inv = (await call('GET', '/api/inventory')).body;
    const id = inv.skills.find((s: any) => s.name === 'a').copies[0].id;
    const f = (await call('GET', `/api/skills/${id}/file?rel=notas.md`)).body;
    const { exec } = await run({ op: 'editFile', copyId: id, relPath: 'notas.md', content: 'novo', baseHash: f.hash });
    expect(await readFile(skill, 'utf8')).toBe('novo');
    const undo = await call<Plan>('POST', `/api/journal/${exec!.body.journalId}/undo-plan`);
    expect((await call('POST', '/api/execute', { planId: undo.body.id })).status).toBe(200);
    expect(await readFile(skill)).toEqual(latin);
  });

  it('turns the skill back on in Codex, with or without a new link', async () => {
    const { run, cat, ctx, p } = await setup({ '~/.codex/config.toml': 'model = "x"\n' });
    const id = idOf(await cat(), 'tdd');
    const act = (target: string) => run({ op: 'activatePackage', skillId: id, target });
    const state = async () => (await buildInventory(ctx)).skills.find((s) => s.name === 'tdd')?.cells.codex!.states;
    await act('shared');
    expect((await act('codex')).plan.body).toMatchObject({ error: 'ALREADY_ACTIVE' });
    await run({ op: 'deactivate', skill: 'tdd', agent: 'codex' });
    expect(await state()).toEqual(['disabled']);
    expect((await act('codex')).exec!.status).toBe(200);
    expect(await state()).not.toContain('disabled');
    await expect(readlink(p('.codex/skills/tdd'))).rejects.toThrow();

    await run({ op: 'deactivate', skill: 'tdd', agent: 'codex' });
    await rm(p('.agents/skills/tdd'));
    expect((await act('shared')).plan.body.warnings.join()).toMatch(/continua desativada no Codex/);
    await rm(p('.agents/skills/tdd'));
    expect((await act('codex')).exec!.status).toBe(200);
    expect(await state()).toEqual(['external']);
  });

  it('creates a missing skills folder that is meant to hold read-only ones', async () => {
    const { run, cat, p } = await setup();
    await rm(p('.claude/skills'), { recursive: true });
    expect((await run({ op: 'activatePackage', skillId: idOf(await cat(), 'tdd'), target: 'claude' })).exec!.status).toBe(200);
  });

  it('explains why a folder with other files stays when a creation is undone', async () => {
    const { run, p, call } = await setup();
    const { exec } = await run(save('x', []));
    await writeFile(p(`${LIB}/playbooks/x/.DS_Store`), '');
    const undo = await call<Plan>('POST', `/api/journal/${exec!.body.journalId}/undo-plan`);
    const r = await call('POST', '/api/execute', { planId: undo.body.id });
    expect(r.body.message).toMatch(/tem outros arquivos \(\.DS_Store\)/);
    expect(await readdir(p(`${LIB}/playbooks/x`))).toContain('PLAYBOOK.md');
  });

  it('tells the page about a set-aside canvas even when a save found it first', async () => {
    const { call, p } = await setup();
    const input = { rev: 0, library: { positions: {}, shown: [] }, tabs: [] };
    for (const bad of ['{oops', JSON.stringify({ version: 1, rev: 1, library: { positions: null, shown: [] }, tabs: [] }), JSON.stringify({ version: 1, ...input, rev: 1, tabs: [null] })]) {
      await mkdir(p('.agent-hub'), { recursive: true });
      await writeFile(p('.agent-hub/canvas.json'), bad);
      await call('POST', '/api/canvas', { ...input, rev: 7 });
      expect((await call('GET', '/api/canvas')).body).toEqual({ ...input, recovered: true });
      expect((await call('GET', '/api/canvas')).body).toEqual(input);
    }
  });

  it('cuts a very long name so the canvas can store it', async () => {
    const { cat } = await setup({ [`~/${LIB}/design/longo/SKILL.md`]: skillMd('n'.repeat(400)) });
    expect((await cat()).skills.find((s) => s.package === 'design/longo')!.name).toHaveLength(200);
  });

  it('notices skills added deep in a package or a playbook', async () => {
    const { ctx, p } = await setup();
    let seen = 0;
    const w = startWatcher(ctx, () => void seen++);
    cleanups.push(() => w.close());
    await new Promise((r) => setTimeout(r, 400));
    for (const dir of [`${LIB}/dev/everything/skills/nova`, `${LIB}/playbooks/refatoracao/minha`]) {
      const before = seen;
      await mkdir(p(dir));
      await expect.poll(() => seen, { timeout: 4000 }).toBeGreaterThan(before);
    }
  });
});
