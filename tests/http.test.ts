import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp, startServer } from '../server/app.js';
import { buildInventory } from '../server/discovery/inventory.js';
import { TrashStore } from '../server/fsops/trash.js';
import { withExecLock } from '../server/ops/executor.js';
import { makeFakeHome } from './helpers/fakeHome.js';

const TOKEN = 'a'.repeat(43);
const PORT = 4317;
const HOST = `127.0.0.1:${PORT}`;
const SECRET = 'sk-live-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456';
const md = (n: string) => `---\nname: ${n}\ndescription: d\n---\n`;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Never runs the real codex binary. */
const noCodex = async (): Promise<string> => {
  throw new Error('codex not run in tests');
};

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function setup(opts: { distDir?: string; port?: number; watch?: boolean; planTtlMs?: number; openerFails?: boolean } = {}) {
  const opened: string[][] = [];
  const fh = await makeFakeHome({
    '~/.agents/skills/neumorphism/SKILL.md': md('neumorphism'),
    '~/.agents/skills/neumorphism/notes/a.txt': 'nota',
    '~/.agents/AGENTS.md': 'instrucoes compartilhadas\n',
    '~/.claude/skills/graphify/SKILL.md': md('graphify'),
    '~/.claude/settings.json': JSON.stringify({ env: { API_KEY: SECRET } }, null, 2) + '\n',
    '~/.claude.json': JSON.stringify({ mcpServers: { gh: { command: 'npx', args: ['srv', `--api-key=${SECRET}`] } } }),
    '~/.codex/skills/own/SKILL.md': md('own'),
    '~/.codex/config.toml': `[mcp_servers.x]\ncommand = "x"\nenv = { TOKEN = "${SECRET}" }\n`,
    '~/outside/secret.txt': 'conteudo-de-fora-xyz',
  });
  cleanups.push(fh.cleanup);
  const app = await buildApp({
    ctx: fh.ctx,
    token: TOKEN,
    port: opts.port ?? PORT,
    verifyRunner: noCodex,
    opener: async (paths) => {
      if (opts.openerFails) throw new Error('no editor');
      opened.push(paths);
    },
    distDir: opts.distDir ?? join(fh.home, 'no-dist'),
    watch: opts.watch ?? false,
    planTtlMs: opts.planTtlMs,
  });
  cleanups.push(() => app.close());
  const p = (rel: string) => join(fh.home, rel);
  return { ...fh, app, p, opened };
}

/** A request that passes the guard unless the test overrides a header. */
function req(app: FastifyInstance, o: InjectOptions & { headers?: Record<string, string | undefined> }) {
  const headers: Record<string, string> = { host: HOST, 'x-agent-hub-token': TOKEN };
  for (const [k, v] of Object.entries(o.headers ?? {})) {
    if (v === undefined) delete headers[k];
    else headers[k] = v;
  }
  return app.inject({ ...o, headers });
}

const post = (app: FastifyInstance, url: string, body: unknown, headers: Record<string, string | undefined> = {}) =>
  req(app, { method: 'POST', url, payload: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });

async function copyId(ctx: Parameters<typeof buildInventory>[0], name: string, owner: string) {
  const inv = await buildInventory(ctx);
  return inv.skills.find((s) => s.name === name)!.copies.find((c) => c.root.owner === owner)!.id;
}

describe('guard', () => {
  it('401 without token', async () => {
    const { app } = await setup();
    const r = await req(app, { url: '/api/inventory', headers: { 'x-agent-hub-token': undefined } });
    expect(r.statusCode).toBe(401);
    expect(r.json().error).toBe('UNAUTHORIZED');
  });

  it('401 with wrong token of same length', async () => {
    const { app } = await setup();
    const r = await req(app, { url: '/api/inventory', headers: { 'x-agent-hub-token': 'b'.repeat(43) } });
    expect(r.statusCode).toBe(401);
  });

  it('401 with token of different length', async () => {
    const { app } = await setup();
    const r = await req(app, { url: '/api/inventory', headers: { 'x-agent-hub-token': 'a' } });
    expect(r.statusCode).toBe(401);
  });

  it('403 Host evil.com:4317', async () => {
    const { app } = await setup();
    const r = await req(app, { url: '/api/inventory', headers: { host: 'evil.com:4317' } });
    expect(r.statusCode).toBe(403);
    const s = await req(app, { url: '/', headers: { host: 'evil.com:4317' } });
    expect(s.statusCode).toBe(403);
    const ping = await req(app, { url: '/api/ping', headers: { host: 'evil.com:4317' } });
    expect(ping.statusCode).toBe(403);
  });

  it('403 Host on another port, 200 on localhost:<port>', async () => {
    const { app } = await setup();
    expect((await req(app, { url: '/api/health', headers: { host: '127.0.0.1:9999' } })).statusCode).toBe(403);
    expect((await req(app, { url: '/api/health', headers: { host: `localhost:${PORT}` } })).statusCode).toBe(200);
  });

  it('403 Origin http://evil.com on POST', async () => {
    const { app } = await setup();
    const r = await post(app, '/api/plan', { requests: [{ op: 'activate', skill: 'neumorphism', agent: 'claude' }] }, { origin: 'http://evil.com' });
    expect(r.statusCode).toBe(403);
  });

  it('403 Origin http://evil.com on GET too; allowed origin passes', async () => {
    const { app } = await setup();
    expect((await req(app, { url: '/api/health', headers: { origin: 'http://evil.com' } })).statusCode).toBe(403);
    expect((await req(app, { url: '/api/health', headers: { origin: `http://localhost:${PORT}` } })).statusCode).toBe(200);
  });

  it('403 Sec-Fetch-Site cross-site / same-site on /api; POST without Origin needs same-origin or no Sec-Fetch-Site', async () => {
    const { app } = await setup();
    expect((await req(app, { url: '/api/health', headers: { 'sec-fetch-site': 'cross-site' } })).statusCode).toBe(403);
    expect((await req(app, { url: '/api/health', headers: { 'sec-fetch-site': 'same-site' } })).statusCode).toBe(403);
    const body = { requests: [{ op: 'activate', skill: 'neumorphism', agent: 'claude' }] };
    expect((await post(app, '/api/plan', body, { 'sec-fetch-site': 'none' })).statusCode).toBe(403);
    expect((await post(app, '/api/plan', body, { 'sec-fetch-site': 'same-origin' })).statusCode).toBe(200);
    expect((await post(app, '/api/plan', body)).statusCode).toBe(200);
  });

  it('415 POST text/plain', async () => {
    const { app } = await setup();
    const r = await req(app, { method: 'POST', url: '/api/plan', payload: '{}', headers: { 'content-type': 'text/plain' } });
    expect(r.statusCode).toBe(415);
    const none = await req(app, { method: 'POST', url: '/api/trash/empty', payload: '' });
    expect(none.statusCode).toBe(415);
  });

  it('no Access-Control-Allow-Origin header ever', async () => {
    const { app } = await setup();
    const rs = [
      await req(app, { url: '/api/inventory', headers: { origin: `http://127.0.0.1:${PORT}` } }),
      await req(app, { method: 'OPTIONS', url: '/api/plan', headers: { origin: 'http://evil.com', 'access-control-request-method': 'POST' } }),
      await req(app, { method: 'OPTIONS', url: '/api/plan', headers: { origin: `http://127.0.0.1:${PORT}`, 'access-control-request-method': 'POST' } }),
      await req(app, { url: '/' }),
      await req(app, { url: '/api/nope' }),
    ];
    for (const r of rs) {
      expect(r.headers['access-control-allow-origin']).toBeUndefined();
      expect(r.headers['access-control-allow-credentials']).toBeUndefined();
    }
  });

  it('CSP, X-Frame-Options DENY, Referrer-Policy no-referrer present on / and /api', async () => {
    const { app } = await setup();
    const csp =
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
    for (const url of ['/', '/api/inventory', '/api/ping']) {
      const r = await req(app, { url });
      expect(r.statusCode).toBe(200);
      expect(r.headers['content-security-policy']).toBe(csp);
      expect(r.headers['x-frame-options']).toBe('DENY');
      expect(r.headers['referrer-policy']).toBe('no-referrer');
      expect(r.headers['x-content-type-options']).toBe('nosniff');
    }
    expect((await req(app, { url: '/api/inventory' })).headers['cache-control']).toBe('no-store');
    // error responses carry them too
    const denied = await req(app, { url: '/api/inventory', headers: { host: 'evil.com' } });
    expect(denied.headers['content-security-policy']).toBe(csp);
    expect(denied.headers['cache-control']).toBe('no-store');
  });

  it('GET /api/ping needs no token and returns only {app}', async () => {
    const { app } = await setup();
    const r = await req(app, { url: '/api/ping', headers: { 'x-agent-hub-token': undefined } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ app: 'agent-hub' });
  });

  it('static / needs no token; without dist shows the build hint', async () => {
    const { app } = await setup();
    const r = await req(app, { url: '/', headers: { 'x-agent-hub-token': undefined } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/html/);
    expect(r.body).toContain('npm run build');
  });

  it('serves dist/ when it exists', async () => {
    const dist = await mkdtemp(join(tmpdir(), 'agent-hub-dist-'));
    cleanups.push(() => rm(dist, { recursive: true, force: true }));
    await writeFile(join(dist, 'index.html'), '<!doctype html><title>hub</title>');
    await mkdir(join(dist, 'assets'));
    await writeFile(join(dist, 'assets', 'app.js'), 'console.log(1)');
    const { app } = await setup({ distDir: dist });
    const r = await req(app, { url: '/', headers: { 'x-agent-hub-token': undefined } });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('<title>hub</title>');
    const js = await req(app, { url: '/assets/app.js', headers: { 'x-agent-hub-token': undefined } });
    expect(js.statusCode).toBe(200);
    expect(js.headers['x-frame-options']).toBe('DENY');
  });
});

describe('validation and errors', () => {
  it('400 on unknown op, extra properties, oversized strings, too many requests', async () => {
    const { app } = await setup();
    const bad = [
      { requests: [{ op: 'nuke' }] },
      { requests: [{ op: 'activate', skill: 'neumorphism', agent: 'claude', extra: 1 }] },
      { requests: [{ op: 'activate', skill: 'x'.repeat(10_000), agent: 'claude' }] },
      { requests: Array.from({ length: 201 }, () => ({ op: 'activate', skill: 'neumorphism', agent: 'claude' })) },
      { requests: [], other: true },
      { requests: [{ op: 'editInstructions', content: 'x'.repeat(1_000_001), baseHash: 'a' }] },
    ];
    for (const b of bad) {
      const r = await post(app, '/api/plan', b);
      expect(r.statusCode, JSON.stringify(b).slice(0, 80)).toBe(400);
      expect(r.json().error).toBe('INVALID_INPUT');
    }
  });

  it('400 InvalidName on create with a bad name', async () => {
    const { app } = await setup();
    const r = await post(app, '/api/plan', { requests: [{ op: 'create', name: 'Bad Name', owner: 'shared', description: 'd' }] });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe('INVALID_NAME');
  });

  it('422 PlanError with its code', async () => {
    const { app } = await setup();
    const r = await post(app, '/api/plan', { requests: [{ op: 'create', name: 'neumorphism', owner: 'shared', description: 'd' }] });
    expect(r.statusCode).toBe(422);
    expect(r.json()).toMatchObject({ error: 'NAME_TAKEN' });
    expect(typeof r.json().message).toBe('string');
  });

  it('422 with pt-BR message when config.toml is invalid', async () => {
    const { app, p } = await setup();
    await writeFile(p('.codex/config.toml'), '[[[ broken');
    const r = await post(app, '/api/plan', { requests: [{ op: 'deactivate', skill: 'own', agent: 'codex' }] });
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toBe('TOML_INVALID');
    expect(r.json().message).toMatch(/^config\.toml inválido/);
  });

  it('unknown api route → 404 json', async () => {
    const { app } = await setup();
    const r = await req(app, { url: '/api/nope' });
    expect(r.statusCode).toBe(404);
    expect(r.json().error).toBe('NOT_FOUND');
  });
});

describe('routes', () => {
  it('plan→execute activates a skill end-to-end on fake home', async () => {
    const { app, p } = await setup();
    const plan = await post(app, '/api/plan', { requests: [{ op: 'activate', skill: 'neumorphism', agent: 'claude' }] });
    expect(plan.statusCode).toBe(200);
    const { id, steps } = plan.json();
    expect(steps).toEqual([{ kind: 'symlink', link: p('.claude/skills/neumorphism'), target: p('.agents/skills/neumorphism') }]);
    const ex = await post(app, '/api/execute', { planId: id });
    expect(ex.statusCode).toBe(200);
    expect(ex.json()).toMatchObject({ status: 'done' });
    expect((await lstat(p('.claude/skills/neumorphism'))).isSymbolicLink()).toBe(true);
    expect(await readlink(p('.claude/skills/neumorphism'))).toBe(p('.agents/skills/neumorphism'));

    const journal = await req(app, { url: '/api/journal' });
    expect(journal.json()).toHaveLength(1);
    const jid = ex.json().journalId;
    expect((await req(app, { url: `/api/journal/${jid}` })).json().status).toBe('done');

    // a plan runs once
    expect((await post(app, '/api/execute', { planId: id })).statusCode).toBe(404);

    // undo
    const undo = await post(app, `/api/journal/${jid}/undo-plan`, {});
    expect(undo.statusCode).toBe(200);
    expect((await post(app, '/api/execute', { planId: undo.json().id })).statusCode).toBe(200);
    await expect(lstat(p('.claude/skills/neumorphism'))).rejects.toThrow();
  });

  it('execute unknown planId → 404', async () => {
    const { app } = await setup();
    const r = await post(app, '/api/execute', { planId: '00000000-0000-0000-0000-000000000000' });
    expect(r.statusCode).toBe(404);
    expect(r.json().error).toBe('PLAN_NOT_FOUND');
  });

  it('expired plan → 404', async () => {
    const { app } = await setup({ planTtlMs: 1 });
    const plan = await post(app, '/api/plan', { requests: [{ op: 'activate', skill: 'neumorphism', agent: 'claude' }] });
    await new Promise((r) => setTimeout(r, 10));
    expect((await post(app, '/api/execute', { planId: plan.json().id })).statusCode).toBe(404);
  });

  it('STALE → 409 after external change between plan and execute', async () => {
    const { app, p } = await setup();
    const plan = await post(app, '/api/plan', { requests: [{ op: 'activate', skill: 'neumorphism', agent: 'claude' }] });
    await mkdir(p('.claude/skills/neumorphism'));
    const r = await post(app, '/api/execute', { planId: plan.json().id });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe('STALE');
  });

  it('journal unknown id → 404, malformed id → 400', async () => {
    const { app } = await setup();
    expect((await req(app, { url: '/api/journal/20261221-120000-abcdef' })).statusCode).toBe(404);
    expect((await req(app, { url: '/api/journal/..%2F..%2Fetc' })).statusCode).toBe(400);
  });

  it('I2: names with digits survive masking; free text is still masked; ops on that name work', async () => {
    const { app, p } = await setup();
    const name = 'superpowers-requesting-code-review-v2';
    await mkdir(p(`.agents/skills/${name}`), { recursive: true });
    await writeFile(p(`.agents/skills/${name}/SKILL.md`), `---\nname: ${name}\ndescription: usa Bearer ${SECRET}\n---\n`);
    await symlink(p('.agents/skills/nowhere-0123456789abcdefghijklmnopqrstuv'), p(`.claude/skills/${name}-broken-link-0123456789`));
    const r = await req(app, { url: '/api/inventory' });
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain(SECRET);
    const skill = r.json().skills.find((s: { name: string }) => s.name === name);
    expect(skill).toBeDefined();
    const copy = skill.copies[0];
    expect(copy.path).toBe(p(`.agents/skills/${name}`));
    expect(copy.realPath).toBe(p(`.agents/skills/${name}`));
    expect(copy.frontmatter.name).toBe(name);
    expect(copy.frontmatter.description).toContain('••••');
    const plan = await post(app, '/api/plan', { requests: [{ op: 'activate', skill: name, agent: 'claude' }] });
    expect(plan.statusCode).toBe(200);
    expect(plan.json().steps[0]).toMatchObject({ kind: 'symlink', link: p(`.claude/skills/${name}`) });
    // health: ids and paths intact (a fix needs the exact id), free text masked
    const h = await req(app, { url: '/api/health' });
    expect(h.body).not.toContain(SECRET);
    const broken = h.json().find((i: { kind: string }) => i.kind === 'broken-link');
    expect(broken.paths).toEqual([p(`.claude/skills/${name}-broken-link-0123456789`)]);
    expect(broken.id).toBe(`broken-link:${p(`.claude/skills/${name}-broken-link-0123456789`)}`);
    const fix = await post(app, '/api/plan', { requests: [{ op: 'fix', issueId: broken.id }] });
    expect(fix.statusCode).toBe(200);
  });

  it('F5: a link inside a skill to /etc or to a folder outside is refused by editFile and by the file route', async () => {
    const { app, ctx, p } = await setup();
    await symlink('/etc/hosts', p('.claude/skills/graphify/hosts'));
    await symlink('/etc', p('.claude/skills/graphify/etc'));
    await symlink(p('outside'), p('.claude/skills/graphify/outdir'));
    const id = await copyId(ctx, 'graphify', 'claude');
    for (const rel of ['hosts', 'etc/hosts', 'outdir/secret.txt']) {
      const read = await req(app, { url: `/api/skills/${id}/file?rel=${encodeURIComponent(rel)}` });
      expect(read.statusCode).toBe(400);
      expect(read.json().error).toBe('INVALID_INPUT');
      expect(read.body).not.toContain('conteudo-de-fora-xyz');
      expect(read.body).not.toContain('localhost');
      const edit = await post(app, '/api/plan', {
        requests: [{ op: 'editFile', copyId: id, relPath: rel, content: 'hack', baseHash: sha256('x') }],
      });
      expect(edit.statusCode).toBe(400);
      expect(edit.json().error).toBe('INVALID_INPUT');
    }
    expect(await readFile(p('outside/secret.txt'), 'utf8')).toBe('conteudo-de-fora-xyz');
  });

  it('inventory masks secrets present in mcp command', async () => {
    const { app } = await setup();
    const r = await req(app, { url: '/api/inventory' });
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain(SECRET);
    const inv = r.json();
    expect(inv.mcp.find((m: { name: string }) => m.name === 'gh').command).toContain('••••');
    expect(inv.skills.map((s: { name: string }) => s.name)).toContain('neumorphism');
  });

  it('health lists issues', async () => {
    const { app } = await setup();
    const r = await req(app, { url: '/api/health' });
    expect(r.statusCode).toBe(200);
    expect(Array.isArray(r.json())).toBe(true);
    expect(r.body).not.toContain(SECRET);
  });

  it('skill files and file content (hash matches editFile baseHash)', async () => {
    const { app, ctx } = await setup();
    const id = await copyId(ctx, 'neumorphism', 'shared');
    const files = await req(app, { url: `/api/skills/${id}/files` });
    expect(files.statusCode).toBe(200);
    expect(files.json()).toEqual([
      { relPath: 'SKILL.md', size: md('neumorphism').length },
      { relPath: 'notes/a.txt', size: 4 },
    ]);
    const f = await req(app, { url: `/api/skills/${id}/file?rel=SKILL.md` });
    expect(f.json()).toEqual({ content: md('neumorphism'), masked: false, hash: sha256(md('neumorphism')) });

    // the hash is the baseHash editFile expects
    const plan = await post(app, '/api/plan', {
      requests: [{ op: 'editFile', copyId: id, relPath: 'SKILL.md', content: md('neumorphism') + 'x\n', baseHash: f.json().hash }],
    });
    expect(plan.statusCode).toBe(200);
  });

  it('file: traversal → 400, link out of the copy → 400, missing → 404, unknown copy → 404', async () => {
    const { app, ctx, p } = await setup();
    await symlink(p('outside/secret.txt'), p('.agents/skills/neumorphism/escape.txt'));
    const id = await copyId(ctx, 'neumorphism', 'shared');
    expect((await req(app, { url: `/api/skills/${id}/file?rel=../../../outside/secret.txt` })).statusCode).toBe(400);
    expect((await req(app, { url: `/api/skills/${id}/file?rel=${encodeURIComponent(p('outside/secret.txt'))}` })).statusCode).toBe(400);
    const esc = await req(app, { url: `/api/skills/${id}/file?rel=escape.txt` });
    expect(esc.statusCode).toBe(400);
    expect(esc.body).not.toContain('conteudo-de-fora-xyz');
    expect((await req(app, { url: `/api/skills/${id}/file?rel=nope.md` })).statusCode).toBe(404);
    expect((await req(app, { url: `/api/skills/abcdefabcdef/file?rel=SKILL.md` })).statusCode).toBe(404);
    // the listing does not follow the escaping link
    const files = await req(app, { url: `/api/skills/${id}/files` });
    expect(files.json().map((f: { relPath: string }) => f.relPath)).not.toContain('escape.txt');
  });

  it('file: content over 1 MB is refused', async () => {
    const { app, ctx, p } = await setup();
    await writeFile(p('.agents/skills/neumorphism/big.txt'), 'x'.repeat(1024 * 1024 + 1));
    const id = await copyId(ctx, 'neumorphism', 'shared');
    const r = await req(app, { url: `/api/skills/${id}/file?rel=big.txt` });
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toBe('TOO_LARGE');
  });

  it('file named settings.json / config.toml inside a skill is masked', async () => {
    const { app, ctx, p } = await setup();
    await writeFile(p('.agents/skills/neumorphism/settings.json'), JSON.stringify({ apiKey: SECRET }));
    const id = await copyId(ctx, 'neumorphism', 'shared');
    const r = await req(app, { url: `/api/skills/${id}/file?rel=settings.json` });
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain(SECRET);
    expect(r.json().masked).toBe(true);
    expect((await req(app, { url: `/api/skills/${id}/file?rel=SKILL.md` })).json().masked).toBe(false);
  });

  it('editing a masked file is refused: saving the masked text would overwrite the secrets', async () => {
    const { app, ctx, p } = await setup();
    const real = JSON.stringify({ apiKey: SECRET });
    await writeFile(p('.agents/skills/neumorphism/settings.json'), real);
    const id = await copyId(ctx, 'neumorphism', 'shared');
    const f = (await req(app, { url: `/api/skills/${id}/file?rel=settings.json` })).json();
    const r = await post(app, '/api/plan', {
      requests: [{ op: 'editFile', copyId: id, relPath: 'settings.json', content: f.content, baseHash: f.hash }],
    });
    expect(r.statusCode).toBe(422);
    expect(r.json()).toMatchObject({ error: 'READ_ONLY', message: 'Arquivo com segredos mascarados; edite fora do painel' });
    expect(await readFile(p('.agents/skills/neumorphism/settings.json'), 'utf8')).toBe(real);
  });

  it('a settings.json without secrets inside a skill stays editable', async () => {
    const { app, ctx, p } = await setup();
    await writeFile(p('.agents/skills/neumorphism/settings.json'), '{"a":1}');
    const id = await copyId(ctx, 'neumorphism', 'shared');
    const f = (await req(app, { url: `/api/skills/${id}/file?rel=settings.json` })).json();
    expect(f.masked).toBe(false);
    const r = await post(app, '/api/plan', {
      requests: [{ op: 'editFile', copyId: id, relPath: 'settings.json', content: '{"a":2}', baseHash: f.hash }],
    });
    expect(r.statusCode).toBe(200);
  });

  it('diff returns both sides', async () => {
    const { app, ctx } = await setup();
    const a = await copyId(ctx, 'neumorphism', 'shared');
    const b = await copyId(ctx, 'graphify', 'claude');
    const r = await req(app, { url: `/api/diff?a=${a}&b=${b}&rel=SKILL.md` });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ a: md('neumorphism'), b: md('graphify') });
  });

  it('instructions returns content, hash and info', async () => {
    const { app } = await setup();
    const r = await req(app, { url: '/api/instructions' });
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.content).toBe('instrucoes compartilhadas\n');
    expect(j.hash).toBe(sha256('instrucoes compartilhadas\n'));
    expect(j.info.path).toMatch(/AGENTS\.md$/);
  });

  it('config files are read-only and masked', async () => {
    const { app } = await setup();
    for (const which of ['claude-settings', 'codex-config']) {
      const r = await req(app, { url: `/api/config/${which}` });
      expect(r.statusCode).toBe(200);
      expect(r.body).not.toContain(SECRET);
      expect(r.json().content).toContain('••••');
    }
    expect((await req(app, { url: '/api/config/other' })).statusCode).toBe(400);
    expect((await req(app, { method: 'PUT', url: '/api/config/claude-settings', payload: '{}', headers: { 'content-type': 'application/json' } })).statusCode).toBe(404);
  });

  it('plan preview masks secrets in config file contents', async () => {
    const { app, p } = await setup();
    const r = await post(app, '/api/plan', { requests: [{ op: 'deactivate', skill: 'own', agent: 'codex' }] });
    expect(r.statusCode).toBe(200);
    const step = r.json().steps[0];
    expect(step).toMatchObject({ kind: 'writeFile', path: p('.codex/config.toml') });
    expect(step.content).toContain('[[skills.config]]');
    expect(r.body).not.toContain(SECRET);
    // the stored plan keeps the real text: executing writes the secret back untouched
    expect((await post(app, '/api/execute', { planId: r.json().id })).statusCode).toBe(200);
    expect(await readFile(p('.codex/config.toml'), 'utf8')).toContain(SECRET);
  });

  it('trash empty deletes only the entries it was sent (id + createdAt); the rest stays and is counted', async () => {
    const { app, ctx, p } = await setup();
    await writeFile(p('a.txt'), 'a');
    await mkdir(p('d'));
    await writeFile(p('d/x'), 'x');
    await writeFile(p('d/y'), 'y');
    const t = new TrashStore(ctx);
    const shown = await t.put([p('a.txt')], 'shown');
    await t.put([p('d/x'), p('d/y')], 'arrived-later');
    const seen = (await t.list()).find((e) => e.entryId === shown.entryId)!;
    // same id, other createdAt (an id that came back after a restore): nothing deleted
    const stale = await post(app, '/api/trash/empty', { confirm: 'esvaziar', entries: [{ id: seen.entryId, createdAt: '2000-01-01T00:00:00.000Z' }] });
    expect(stale.json()).toEqual({ removed: 0, skipped: 3 });
    const r = await post(app, '/api/trash/empty', { confirm: 'esvaziar', entries: [{ id: seen.entryId, createdAt: seen.createdAt }] });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ removed: 1, skipped: 2 });
    expect((await t.list()).map((e) => e.op)).toEqual(['arrived-later']);
  });

  it('trash list and empty (needs the literal confirmation)', async () => {
    const { app } = await setup();
    expect((await req(app, { url: '/api/trash' })).json()).toEqual([]);
    const bad = await post(app, '/api/trash/empty', { confirm: 'sim' });
    expect(bad.statusCode).toBe(400);
    // R19: never while an execute runs (its rollback may need what is in the trash)
    let release!: () => void;
    const held = withExecLock(() => new Promise<void>((r) => (release = r)));
    const busy = await post(app, '/api/trash/empty', { confirm: 'esvaziar', entries: [] });
    release();
    await held;
    expect(busy.statusCode).toBe(423);
    expect(busy.json().error).toBe('BUSY');
    const ok = await post(app, '/api/trash/empty', { confirm: 'esvaziar', entries: [] });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ removed: 0, skipped: 0 });
    // entries is required and checked: {id, createdAt} only
    expect((await post(app, '/api/trash/empty', { confirm: 'esvaziar' })).statusCode).toBe(400);
    expect((await post(app, '/api/trash/empty', { confirm: 'esvaziar', entryIds: [] })).statusCode).toBe(400);
    const bad2 = (entries: unknown) => post(app, '/api/trash/empty', { confirm: 'esvaziar', entries });
    expect((await bad2([{ id: '../x', createdAt: '2026-12-21T15:30:05.000Z' }])).statusCode).toBe(400);
    expect((await bad2(['20261221-153005-x'])).statusCode).toBe(400);
    expect((await bad2([{ id: '20261221-153005-x' }])).statusCode).toBe(400);
    expect((await bad2([{ id: '20261221-153005-x', createdAt: 'x', extra: 1 }])).statusCode).toBe(400);
  });
});

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

describe('network', () => {
  it('listens only on 127.0.0.1', async () => {
    const { app } = await setup({ port: 0 });
    await startServer(app, 0);
    const addr = app.server.address() as AddressInfo;
    expect(addr.address).toBe('127.0.0.1');
  });

  it('events stream: needs token, sends inventory-changed after a change', async () => {
    const port = await freePort();
    const { app, p } = await setup({ port, watch: true });
    await startServer(app, port);
    const base = `http://127.0.0.1:${port}`;
    expect((await fetch(`${base}/api/events`)).status).toBe(401);

    const ac = new AbortController();
    cleanups.push(async () => ac.abort());
    const res = await fetch(`${base}/api/events`, { headers: { 'x-agent-hub-token': TOKEN }, signal: ac.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = '';
    const got = (async () => {
      while (!text.includes('event: inventory-changed')) {
        const { value, done } = await reader.read();
        if (done) break;
        text += dec.decode(value);
      }
    })();
    // the watcher needs a moment to be ready; keep touching until the event arrives
    const deadline = Date.now() + 8000;
    let n = 0;
    while (!text.includes('event: inventory-changed') && Date.now() < deadline) {
      await writeFile(p(`.agents/skills/neumorphism/touch-${n++}.md`), 'x');
      await new Promise((r) => setTimeout(r, 400));
    }
    expect(text).toContain('event: inventory-changed');
    ac.abort();
    await got.catch(() => {});
  }, 15000);
});

describe('open-editor', () => {
  it('opens the real folder and its SKILL.md, following a link', async () => {
    const { app, ctx, p, opened } = await setup();
    await symlink('../../.agents/skills/neumorphism', p('.claude/skills/neumorphism'));
    const id = await copyId(ctx, 'neumorphism', 'claude');
    const r = await post(app, `/api/skills/${id}/open-editor`, {});
    expect(r.statusCode).toBe(200);
    const inv = await buildInventory(ctx);
    const folder = inv.skills.find((s) => s.name === 'neumorphism')!.copies.find((c) => c.id === id)!.realPath!;
    expect(opened).toEqual([[folder, join(folder, 'SKILL.md')]]);
  });

  it('refuses unknown ids, broken links, extra fields and calls without token, and opens nothing', async () => {
    const { app, ctx, p, opened } = await setup();
    await symlink('../../.agents/skills/gone', p('.claude/skills/gone'));
    const own = await copyId(ctx, 'graphify', 'claude');
    expect((await post(app, '/api/skills/000000000000/open-editor', {})).statusCode).toBe(404);
    expect((await post(app, `/api/skills/${await copyId(ctx, 'gone', 'claude')}/open-editor`, {})).statusCode).toBe(404);
    expect((await post(app, `/api/skills/${own}/open-editor`, { path: '/etc' })).statusCode).toBe(400);
    expect((await post(app, `/api/skills/${own}/open-editor`, {}, { 'x-agent-hub-token': undefined })).statusCode).toBe(401);
    expect((await post(app, `/api/skills/${own}/open-editor`, {}, { origin: 'https://evil.example' })).statusCode).toBe(403);
    expect(opened).toEqual([]);
  });

  it('says so when the editor does not open', async () => {
    const { app, ctx } = await setup({ openerFails: true });
    const r = await post(app, `/api/skills/${await copyId(ctx, 'graphify', 'claude')}/open-editor`, {});
    expect(r.statusCode).toBe(422);
    expect(r.json()).toMatchObject({ error: 'EDITOR_FAILED' });
  });
});
