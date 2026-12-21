import { spawn } from 'node:child_process';
import { createServer as createHttpServer } from 'node:http';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { makeFakeHome } from './helpers/fakeHome.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TSX = fileURLToPath(new URL('../node_modules/.bin/tsx', import.meta.url));

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function occupy(server: Server | ReturnType<typeof createHttpServer>): Promise<number> {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  return (server.address() as AddressInfo).port;
}

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

function runMain(port: number, home: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(TSX, ['server/index.ts'], {
      cwd: ROOT,
      env: { ...process.env, NODE_ENV: 'test', AGENT_HUB_HOME: home, AGENT_HUB_PORT: String(port), AGENT_HUB_NO_OPEN: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    const t = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`main did not exit; stdout=${out} stderr=${err}`));
    }, 15000);
    child.on('exit', (code) => {
      clearTimeout(t);
      resolve({ code, out, err });
    });
  });
}

describe('startup', () => {
  it('free port: prints the URL with the token, answers ping, stops on SIGTERM', async () => {
    const fh = await makeFakeHome({ '~/.agents/AGENTS.md': 'x' });
    cleanups.push(fh.cleanup);
    const port = await freePort();
    const child = spawn(TSX, ['server/index.ts'], {
      cwd: ROOT,
      env: { ...process.env, NODE_ENV: 'test', AGENT_HUB_HOME: fh.home, AGENT_HUB_PORT: String(port), AGENT_HUB_NO_OPEN: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    cleanups.push(async () => child.kill('SIGKILL'));
    let out = '';
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`no URL printed: ${out}`)), 15000);
      child.stdout.on('data', (d) => {
        out += d;
        if (out.includes('#token=')) {
          clearTimeout(t);
          resolve();
        }
      });
    });
    expect(out).toMatch(new RegExp(`Agent Hub: http://127\\.0\\.0\\.1:${port}/#token=[A-Za-z0-9_-]{43}\\n`));
    const ping = await fetch(`http://127.0.0.1:${port}/api/ping`);
    expect(await ping.json()).toEqual({ app: 'agent-hub' });
    const exited = new Promise<number | null>((r) => child.on('exit', (code) => r(code)));
    child.kill('SIGTERM');
    expect(await exited).toBe(0);
  }, 20000);


  it('port taken by another server: exits 1 with a "porta" message and no stack trace', async () => {
    const fh = await makeFakeHome({ '~/.agents/AGENTS.md': 'x' });
    cleanups.push(fh.cleanup);
    // a plain TCP server that closes every connection (not an Agent Hub)
    const port = await occupy(createServer((s) => s.destroy()));
    const r = await runMain(port, fh.home);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`porta ${port} ocupada, use AGENT_HUB_PORT`);
    expect(r.err + r.out).not.toMatch(/\n\s+at /);
    expect(r.out).not.toContain('#token=');
  }, 20000);

  it('port taken by another Agent Hub: says it is already running', async () => {
    const fh = await makeFakeHome({ '~/.agents/AGENTS.md': 'x' });
    cleanups.push(fh.cleanup);
    const port = await occupy(
      createHttpServer((req, res) => {
        res.setHeader('content-type', 'application/json');
        res.end(req.url === '/api/ping' ? JSON.stringify({ app: 'agent-hub' }) : '{}');
      }),
    );
    const r = await runMain(port, fh.home);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`Agent Hub já está rodando em http://127.0.0.1:${port}/`);
    expect(r.err + r.out).not.toMatch(/\n\s+at /);
  }, 20000);
});
