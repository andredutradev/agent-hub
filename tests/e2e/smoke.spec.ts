import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { buildE2eHome } from '../helpers/e2eHome.js';

let server: ChildProcess | undefined;
let cleanup: (() => Promise<void>) | undefined;
let base = '';
let token = '';

async function freePort(): Promise<number> {
  for (;;) {
    const port = await new Promise<number>((resolve, reject) => {
      const s = createServer();
      s.once('error', reject);
      s.listen(0, '127.0.0.1', () => {
        const p = (s.address() as { port: number }).port;
        s.close(() => resolve(p));
      });
    });
    if (port !== 4399 && port !== 4411) return port;
  }
}

test.beforeAll(async () => {
  const fake = await buildE2eHome();
  cleanup = fake.cleanup;
  const port = await freePort();
  server = spawn('npx', ['tsx', 'server/index.ts'], {
    env: { ...process.env, AGENT_HUB_HOME: fake.home, AGENT_HUB_NO_OPEN: '1', AGENT_HUB_PORT: String(port), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  let out = '';
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`servidor não iniciou:\n${out}`)), 30_000);
    const on = (b: Buffer) => {
      out += b.toString();
      const m = /Agent Hub: (http:\/\/127\.0\.0\.1:\d+\/#token=\S+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]!);
      }
    };
    server!.stdout!.on('data', on);
    server!.stderr!.on('data', on);
    server!.once('exit', () => reject(new Error(`servidor encerrou:\n${out}`)));
  });
  const u = new URL(url);
  base = `${u.protocol}//${u.host}/`;
  token = u.hash.slice(1);
});

test.afterAll(async () => {
  if (server?.pid) {
    try {
      process.kill(-server.pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
  }
  await cleanup?.();
});

function guardNetwork(page: Page): string[] {
  const outside: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.protocol === 'data:' || u.protocol === 'blob:' || u.protocol === 'about:') return;
    if (u.hostname !== '127.0.0.1') outside.push(r.url());
  });
  return outside;
}

test('abre com o token, ativa e desfaz neumorphism, e nunca sai de 127.0.0.1', async ({ page }) => {
  const outside = guardNetwork(page);
  await page.goto(`${base}#${token}`);

  // Visão geral com 4 agentes
  await expect(page.getByRole('heading', { name: 'Visão geral' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Agentes' }).locator('article')).toHaveCount(4);
  // o token sai do fragmento da URL
  await expect.poll(() => page.url()).not.toContain('token=');

  // matriz: ativar neumorphism no Claude
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  const sw = page.getByRole('switch', { name: 'Ativar neumorphism no Claude Code' });
  await expect(sw).toBeVisible();
  await sw.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const confirm = dialog.getByRole('button', { name: 'Confirmar', exact: true });
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(page.getByRole('switch', { name: 'Desativar neumorphism no Claude Code' })).toBeVisible();

  // desfazer
  await page.getByRole('button', { name: 'Desfazer', exact: true }).click();
  const undo = page.getByRole('dialog').getByRole('button', { name: 'Confirmar desfazer' });
  await expect(undo).toBeEnabled();
  await undo.click();
  await expect(page.getByRole('switch', { name: 'Ativar neumorphism no Claude Code' })).toBeVisible();

  expect(outside, `pedidos fora de 127.0.0.1: ${outside.join(', ')}`).toEqual([]);
});

test('sem token mostra a tela de abrir pelo link do terminal', async ({ page }) => {
  const outside = guardNetwork(page);
  await page.goto(base);
  await expect(page.getByRole('heading', { name: 'Abra pelo link impresso no terminal' })).toBeVisible();
  expect(outside).toEqual([]);
});
