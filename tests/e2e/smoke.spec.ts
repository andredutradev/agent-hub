import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { buildE2eHome } from '../helpers/e2eHome.js';

let server: ChildProcess | undefined;
let cleanup: (() => Promise<void>) | undefined;
let base = '';
let token = '';
let home = '';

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
  home = fake.home;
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

test('filtra por vários agentes e lembra o filtro ao reabrir', async ({ page, context }) => {
  const openSkills = async (p: Page) => {
    await p.goto(`${base}#${token}`);
    await p.getByRole('button', { name: 'Skills', exact: true }).click();
  };
  const columns = (p: Page) => p.getByRole('table', { name: 'Skills por agente' }).locator('thead th');
  const agent = (p: Page, name: string) => p.getByRole('group', { name: 'Agentes' }).getByRole('button', { name, exact: true });

  await openSkills(page);
  await expect(columns(page)).toHaveCount(6); // seleção, skill e 4 agentes
  await agent(page, 'Claude Code').click();
  await agent(page, 'Codex').click();
  await expect(columns(page)).toHaveCount(4);

  // fecha a aba e abre outra
  await page.close();
  const again = await context.newPage();
  await openSkills(again);
  await expect(columns(again)).toHaveCount(4);
  await expect(agent(again, 'Claude Code')).toHaveAttribute('aria-pressed', 'true');
  await expect(agent(again, 'Codex')).toHaveAttribute('aria-pressed', 'true');

  await agent(again, 'Todos').click();
  await expect(columns(again)).toHaveCount(6);
});

test('explica os estados, mostra onde a skill está, abre no editor e alterna para a árvore', async ({ page }) => {
  // nunca abre o VS Code de verdade: o pedido é respondido aqui
  const opened: string[] = [];
  await page.route('**/open-editor', (r) => {
    opened.push(r.request().method());
    return r.fulfill({ json: { opened: true } });
  });
  await page.goto(`${base}#${token}`);
  await page.getByRole('button', { name: 'Skills', exact: true }).click();

  const guide = page.getByRole('button', { name: 'O que significa cada estado' });
  await guide.click();
  await expect(page.getByRole('dialog').locator('dt')).toHaveCount(10);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(guide).toBeFocused();

  await page.getByRole('button', { name: /^ui-review no Claude Code: Ligada/ }).click();
  const popup = page.getByRole('dialog');
  await expect(popup).toContainText('~/.claude/skills/ui-review');
  await expect(popup).toContainText('~/.agents/skills/ui-review');
  await popup.getByRole('button', { name: 'Abrir no VS Code' }).click();
  await expect.poll(() => opened).toEqual(['POST']);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Árvore' }).click();
  const tree = page.getByRole('list', { name: 'Skills por pasta' });
  await expect(tree.getByRole('button', { name: 'Abrir brainstorming-lite no VS Code' })).toBeVisible();
  await expect(tree.getByRole('button', { name: 'Abrir superpowers:brainstorming no VS Code' })).toHaveCount(0); // plugins começam fechados
  await page.getByRole('button', { name: 'Abrir todas as pastas' }).click();
  await expect(tree.getByRole('button', { name: /brainstorming no VS Code/ })).toHaveCount(1);
});

test('sem token mostra a tela de abrir pelo link do terminal', async ({ page }) => {
  const outside = guardNetwork(page);
  await page.goto(base);
  await expect(page.getByRole('heading', { name: 'Abra pelo link impresso no terminal' })).toBeVisible();
  expect(outside).toEqual([]);
});

const openPackages = async (page: Page) => {
  await page.goto(`${base}#${token}`);
  await page.getByRole('navigation').getByRole('button', { name: 'Pacotes', exact: true }).click();
  await expect(page.locator('.react-flow__node-object').first()).toBeVisible();
};
const object = (page: Page, name: string) => page.locator('.react-flow__node-object').filter({ has: page.getByText(name, { exact: true }) });
const skill = (page: Page, name: string) => page.locator('.react-flow__node-skill').filter({ has: page.getByText(name, { exact: true }) });
const placeOf = (l: ReturnType<Page['locator']>) => l.evaluate((e) => (e as HTMLElement).style.transform);
/** The canvas saves by itself shortly after a change. */
const saved = (page: Page) => page.waitForResponse((r) => r.url().endsWith('/api/canvas') && r.request().method() === 'POST' && r.ok());

async function drag(page: Page, from: ReturnType<Page['locator']>, by: { x: number; y: number }) {
  const b = (await from.boundingBox())!;
  const at = { x: b.x + 40, y: b.y + b.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + by.x / 2, at.y + by.y / 2, { steps: 5 });
  await page.mouse.move(at.x + by.x, at.y + by.y, { steps: 5 });
  await page.mouse.up();
}

test('biblioteca: move um pacote com suas skills e guarda a posição; mostra as ligações', async ({ page }) => {
  await openPackages(page);
  await expect(page.locator('.react-flow__node-skill')).toHaveCount(0);

  // o clique mostra as skills do playbook, ligadas também aos pacotes de onde vêm
  await object(page, 'refatoracao').click();
  await expect(page.locator('.react-flow__node-skill')).toHaveCount(3);
  await expect(page.locator('.react-flow__edge')).toHaveCount(6);
  await page.keyboard.press('Escape');
  await expect(page.locator('.canvas-side')).toHaveCount(0);

  // pelo teclado: Enter abre, as setas movem, Esc fecha e o foco volta ao objeto
  const pkg = object(page, 'antialgorithm');
  const start = await placeOf(pkg);
  await pkg.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.canvas-side')).toHaveCount(1);
  const keyed = saved(page);
  await page.keyboard.press('ArrowRight');
  await keyed;
  expect(await placeOf(pkg)).not.toBe(start);
  await page.keyboard.press('Escape');
  await expect(page.locator('.canvas-side')).toHaveCount(0);
  await expect(pkg).toBeFocused();

  const before = { pkg: await placeOf(object(page, 'unslop')), skill: await placeOf(skill(page, 'unslop')) };
  const done = saved(page);
  await drag(page, object(page, 'unslop'), { x: 60, y: 90 });
  await done;
  const after = { pkg: await placeOf(object(page, 'unslop')), skill: await placeOf(skill(page, 'unslop')) };
  expect(after.pkg).not.toBe(before.pkg);
  expect(after.skill).not.toBe(before.skill);

  await openPackages(page);
  expect(await placeOf(object(page, 'unslop'))).toBe(after.pkg);
  expect(await placeOf(skill(page, 'unslop'))).toBe(after.skill);

  // arrastar o título da área leva tudo o que está nela
  const group = saved(page);
  await drag(page, page.locator('.canvas-area-title', { hasText: 'design' }), { x: 30, y: 20 });
  await group;
  expect(await placeOf(object(page, 'taste'))).not.toBe(before.pkg);
  expect(await placeOf(object(page, 'unslop'))).not.toBe(after.pkg);
});

test('aba de trabalho: arrasta skills para uma pasta, salva, vê na biblioteca e desfaz', async ({ page }) => {
  await openPackages(page);
  await page.getByRole('button', { name: 'Nova aba' }).click();
  await page.getByRole('button', { name: 'Nova pasta', exact: true }).click();
  await page.getByLabel('Nome', { exact: true }).fill('Página de vendas');
  await page.getByRole('button', { name: 'Criar pasta' }).click();
  const folder = object(page, 'pagina-de-vendas');
  // the canvas slides the new folder to the middle: aim only once it is there
  const middle = async (l: ReturnType<Page['locator']>) => {
    const b = (await l.boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  await expect
    .poll(async () => {
      const [f, c] = [await middle(folder), await middle(page.locator('.react-flow'))];
      return Math.hypot(f.x - c.x, f.y - c.y);
    })
    .toBeLessThan(2);

  // da lista direto para cima da pasta
  const tray = page.getByRole('complementary', { name: 'Lista de skills' });
  await tray.getByRole('searchbox').fill('tdd');
  await tray.locator('.tray-item').first().dragTo(folder);
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);

  // da lista para o canva, e depois a linha até a pasta
  await tray.getByRole('searchbox').fill('unslop');
  await tray.locator('.tray-item').first().dragTo(page.locator('.react-flow__pane'), { targetPosition: { x: 120, y: 150 } });
  await expect(skill(page, 'unslop')).toBeVisible();
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await skill(page, 'unslop').hover();
  const h = (await skill(page, 'unslop').locator('.handle-link').boundingBox())!;
  const f = (await folder.boundingBox())!;
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(f.x + 60, f.y + 30, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);

  // sem arrastar: pelo botão da lista
  await tray.getByRole('searchbox').fill('explain');
  await tray.getByRole('button', { name: 'Adicionar explain a uma pasta' }).click();
  await page.getByRole('checkbox', { name: 'pagina-de-vendas' }).check();
  await page.keyboard.press('Escape');
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);

  await folder.click();
  await page.getByRole('button', { name: 'Salvar pasta' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Detalhes de pagina-de-vendas' }).getByText('Salvo', { exact: true })).toBeVisible();

  await page.getByRole('tab', { name: 'Biblioteca' }).click();
  await expect(object(page, 'pagina-de-vendas')).toContainText('3 skills');

  await page.getByRole('button', { name: 'Desfazer', exact: true }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar desfazer' }).click();
  await expect(object(page, 'pagina-de-vendas')).toHaveCount(0);
  // o rascunho continua na aba
  await page.getByRole('tab', { name: /Aba 1/ }).click();
  await expect(folder).toContainText('Não está mais no disco');
});

test('tela Skills: pacotes na tabela e na árvore, ativar e desativar com desfazer', async ({ page }) => {
  await page.goto(`${base}#${token}`);
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  const table = page.getByRole('table', { name: 'Skills por agente' });
  const group = table.getByRole('button', { name: /^Pacotes/ });
  await expect(group).toHaveAttribute('aria-expanded', 'false');
  await group.click();

  const sw = (verb: string) => table.getByRole('switch', { name: `${verb} explain, de dev/understand, no Claude Code` });
  await sw('Ativar').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(sw('Desativar')).toBeVisible();
  await sw('Desativar').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(sw('Ativar')).toBeVisible();

  await table.getByRole('button', { name: 'Abrir o detalhe de explain, de dev/understand' }).click();
  const drawer = page.getByRole('complementary', { name: 'Detalhe da skill explain' });
  await expect(drawer.getByText('Skill de dev/understand')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);

  // só os pacotes, em árvore
  await page.getByRole('group', { name: 'Origem' }).getByRole('button', { name: /^Pacotes/ }).click();
  await page.getByRole('group', { name: 'Visualização' }).getByRole('button', { name: 'Árvore' }).click();
  const tree = page.getByRole('list', { name: 'Skills por pasta' });
  await expect(tree.getByRole('button', { expanded: false })).toHaveCount(1);
  await tree.getByRole('button', { name: /^Pacotes/ }).click();
  await tree.getByRole('button', { name: /dev\/understand/ }).click();
  await expect(tree.getByRole('button', { name: 'explain', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Limpar filtros' }).first().click();
  await page.getByRole('group', { name: 'Visualização' }).getByRole('button', { name: 'Tabela' }).click();
});

// ---------- found in review ----------

const newFolder = async (page: Page, name: string) => {
  await page.getByRole('button', { name: 'Nova pasta', exact: true }).click();
  await page.getByLabel('Nome', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Criar pasta' }).click();
  await expect(object(page, name)).toBeVisible();
  await page.waitForTimeout(500); // slides to the middle
};
/** Puts a skill in a folder with the button of the list. */
const addTo = async (page: Page, skillName: string, folder: string) => {
  const tray = page.getByRole('complementary', { name: 'Lista de skills' });
  await tray.getByRole('searchbox').fill(skillName);
  await tray.getByRole('button', { name: `Adicionar ${skillName} a uma pasta` }).click();
  await page.getByRole('checkbox', { name: folder }).check();
  await page.keyboard.press('Escape');
};
const confirmSave = async (page: Page) => {
  await page.getByRole('button', { name: 'Salvar pasta' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
};
const panel = (page: Page, name: string) => page.getByRole('complementary', { name: `Detalhes de ${name}` });
const view = (page: Page) => page.locator('.react-flow__viewport').evaluate((e) => (e as HTMLElement).style.transform);

test('canva: guarda o enquadramento e só apaga com o foco no canva', async ({ page }) => {
  await openPackages(page);
  await page.getByRole('button', { name: 'Nova aba' }).click();
  await newFolder(page, 'foco');
  await page.getByRole('button', { name: 'Fechar a lista de skills' }).click();

  const done = saved(page);
  await page.mouse.move(700, 600);
  await page.mouse.wheel(150, 90);
  await done;
  const kept = await view(page);
  await page.getByRole('tab', { name: 'Biblioteca' }).click();
  await expect(object(page, 'unslop')).toBeVisible();
  await page.getByRole('tab', { name: /Aba/ }).last().click();
  await expect(object(page, 'foco')).toBeVisible();
  await page.waitForTimeout(500);
  expect(await view(page)).toBe(kept);

  // atrás da prévia
  await object(page, 'foco').click();
  await page.getByRole('button', { name: 'Salvar pasta' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(object(page, 'foco')).toBeVisible();
  // com o painel fechado no X
  await page.getByRole('button', { name: 'Fechar detalhes' }).click();
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(200);
  await expect(object(page, 'foco')).toBeVisible();
  // com ela aberta, sim, e dá para desfazer
  await object(page, 'foco').click();
  await page.keyboard.press('Backspace');
  await expect(object(page, 'foco')).toHaveCount(0);
  await page.getByRole('button', { name: 'Desfazer', exact: true }).last().click();
  await expect(object(page, 'foco')).toBeVisible();
});

test('canva: soltar várias skills numa pasta liga todas; as setas levam as skills junto; tirar da aba tem desfazer', async ({ page }) => {
  await openPackages(page);
  await page.getByRole('button', { name: 'Nova aba' }).click();
  await newFolder(page, 'varias');
  const tray = page.getByRole('complementary', { name: 'Lista de skills' });
  for (const [i, n] of ['tdd', 'review'].entries()) {
    await tray.getByRole('searchbox').fill(n);
    await tray.locator('.tray-item').first().dragTo(page.locator('.react-flow__pane'), { targetPosition: { x: 120, y: 140 + i * 90 } });
    await expect(skill(page, n)).toBeVisible();
  }
  await page.getByRole('button', { name: 'Fechar a lista de skills' }).click();
  await skill(page, 'tdd').click();
  await skill(page, 'review').click({ modifiers: ['Meta'] });
  await page.waitForTimeout(400);
  const from = (await skill(page, 'review').boundingBox())!;
  const to = (await object(page, 'varias').boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);

  await page.locator('.react-flow__pane').click({ position: { x: 20, y: 300 } });
  const was = await placeOf(skill(page, 'tdd'));
  await object(page, 'varias').focus();
  await page.keyboard.press('Enter');
  const done = saved(page);
  await page.keyboard.press('ArrowDown');
  await done;
  expect(await placeOf(skill(page, 'tdd'))).not.toBe(was);

  await skill(page, 'tdd').click();
  await page.getByRole('button', { name: 'Tirar da aba' }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await page.getByRole('button', { name: 'Desfazer', exact: true }).last().click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
});

test('duas janelas: nenhuma perde o que fez, e a pasta salva continua salva', async ({ page, context }) => {
  await openPackages(page);
  await page.getByRole('button', { name: 'Nova aba' }).click();
  const first = saved(page);
  await newFolder(page, 'janela-b');
  await first;
  await addTo(page, 'unslop', 'janela-b');
  await page.waitForTimeout(700);

  // a outra janela põe mais uma skill na pasta e move um pacote
  const other = await context.newPage();
  await openPackages(other);
  await other.getByRole('tab', { name: /Aba/ }).last().click();
  await other.getByRole('button', { name: 'Skills', exact: true }).last().click();
  const added = saved(other);
  await addTo(other, 'antialgorithm', 'janela-b');
  await added;
  await other.getByRole('tab', { name: 'Biblioteca' }).click();
  await other.getByRole('button', { name: 'Fechar a lista de skills' }).click();
  const moved = saved(other);
  await drag(other, object(other, 'understand'), { x: 40, y: 60 });
  await moved;
  const place = await placeOf(object(other, 'understand'));

  // esta, que ainda não sabe de nada disso, salva a pasta e move outro pacote
  await object(page, 'janela-b').click();
  await confirmSave(page);
  await expect(panel(page, 'janela-b').getByText('Alterações não salvas')).toBeVisible();
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
  await confirmSave(page);
  await expect(panel(page, 'janela-b').getByText('Salvo', { exact: true })).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(panel(page, 'janela-b').getByText('Salvo', { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Biblioteca' }).click();
  await expect(object(page, 'janela-b')).toBeVisible();
  expect(await placeOf(object(page, 'understand'))).toBe(place);
  const again = saved(other);
  await drag(other, object(other, 'understand'), { x: -30, y: 20 });
  await again;
  const place2 = await placeOf(object(other, 'understand'));
  await drag(page, object(page, 'taste'), { x: -20, y: 30 });
  await expect.poll(() => placeOf(object(page, 'understand'))).toBe(place2);
  await other.close();
});

test('skill movida para dentro da pasta continua a mesma, e não trava os próximos salvamentos', async ({ page }) => {
  await openPackages(page);
  await page.getByRole('button', { name: 'Nova aba' }).click();
  await newFolder(page, 'com-arquivos');
  await addTo(page, 'explain', 'com-arquivos');
  await addTo(page, 'antialgorithm', 'com-arquivos');
  await object(page, 'com-arquivos').click();
  await confirmSave(page);
  const side = panel(page, 'com-arquivos');
  await expect(side.getByText('Salvo', { exact: true })).toBeVisible();

  const lib = join(home, 'dev/skill-packages');
  await rename(join(lib, 'dev/understand/plugin/skills/explain'), join(lib, 'playbooks/com-arquivos/explain'));
  await expect(side.getByText('nesta pasta')).toBeVisible();
  await expect(side.getByText('Salvo', { exact: true })).toBeVisible();
  await expect(page.locator('.react-flow__node-skill')).toHaveCount(2);

  for (const n of ['antialgorithm', 'unslop']) {
    if (n === 'unslop') await addTo(page, n, 'com-arquivos');
    else await side.getByRole('button', { name: `Desligar ${n} da pasta` }).click();
    await object(page, 'com-arquivos').click();
    await confirmSave(page);
    await expect(side.getByText('Salvo', { exact: true })).toBeVisible();
    await page.waitForTimeout(600);
  }
  const text = await readFile(join(lib, 'playbooks/com-arquivos/PLAYBOOK.md'), 'utf8');
  expect(text).toContain('`unslop`');
  expect(text).toContain('`explain`');
  expect(text).not.toContain('antialgorithm');
});

test('canva: arrastar um objeto não leva as skills do que estava aberto; a seleção em caixa move com as setas e salva', async ({ page }) => {
  await openPackages(page);
  await page.getByRole('button', { name: 'Nova aba' }).click();
  await newFolder(page, 'aberta');
  await addTo(page, 'unslop', 'aberta');
  await newFolder(page, 'arrastada');
  await page.getByRole('button', { name: 'Fechar a lista de skills' }).click();
  await page.getByRole('button', { name: 'Organizar' }).click();
  await page.waitForTimeout(600);
  await object(page, 'aberta').click();
  await page.waitForTimeout(500);
  const kept = await placeOf(skill(page, 'unslop'));
  const done = saved(page);
  await drag(page, object(page, 'arrastada'), { x: 30, y: 60 });
  await done;
  expect(await placeOf(skill(page, 'unslop'))).toBe(kept);

  const b = (await object(page, 'arrastada').boundingBox())!;
  await page.keyboard.down('Shift');
  await page.mouse.move(b.x - 25, b.y - 25);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width + 25, b.y + b.height + 25, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const was = await placeOf(object(page, 'arrastada'));
  const keys = saved(page);
  await page.keyboard.press('ArrowDown');
  await keys;
  const now = await placeOf(object(page, 'arrastada'));
  expect(now).not.toBe(was);
  await page.getByRole('tab', { name: 'Biblioteca' }).click();
  await page.getByRole('tab', { name: /Aba/ }).last().click();
  await expect(object(page, 'arrastada')).toBeVisible();
  expect(await placeOf(object(page, 'arrastada'))).toBe(now);
});

test('canva: resposta perdida não duplica a aba, e o desfazer vale depois de salvar', async ({ page }) => {
  await openPackages(page);
  let first = true;
  await page.route('**/api/canvas', async (r) => {
    if (r.request().method() !== 'POST' || !first) return r.continue();
    first = false;
    await r.fetch();
    return r.abort();
  });
  const tabs = await page.getByRole('tab').count();
  await page.getByRole('button', { name: 'Nova aba' }).click();
  await expect(page.getByText('O canva não foi salvo')).toBeVisible();
  await saved(page); // tenta de novo sozinho
  await expect(page.getByRole('tab')).toHaveCount(tabs + 1);

  await newFolder(page, 'volta');
  await addTo(page, 'unslop', 'volta');
  await addTo(page, 'antialgorithm', 'volta');
  const side = panel(page, 'volta');
  const save = async () => {
    await object(page, 'volta').click();
    await confirmSave(page);
    await expect(side.getByText('Salvo', { exact: true })).toBeVisible();
    await page.waitForTimeout(1200);
  };
  await save();
  await skill(page, 'unslop').click();
  await page.getByRole('button', { name: 'Tirar da aba' }).click();
  await save();
  await page.locator('.toasts > div > div').filter({ hasText: 'unslop saiu da aba' }).getByRole('button', { name: 'Desfazer' }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
  await expect(side.getByText('Alterações não salvas')).toBeVisible();
});

test('canva em janela estreita: o objeto aberto continua à vista e os avisos não cobrem os botões', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 800 });
  await openPackages(page);
  await page.getByRole('button', { name: 'Nova aba' }).click();
  await newFolder(page, 'estreita');
  await object(page, 'estreita').click({ position: { x: 20, y: 20 } });
  const side = page.locator('.canvas-details');
  await expect(side).toBeVisible();
  await page.waitForTimeout(600);
  const o = (await object(page, 'estreita').boundingBox())!;
  expect(o.x + o.width / 2).toBeLessThan((await side.boundingBox())!.x);
  await confirmSave(page);
  await expect(page.locator('.toasts > div > div').first()).toBeVisible();
  await page.waitForTimeout(300);
  for (const b of await side.getByRole('button').all()) {
    const free = await b.evaluate((e) => {
      const q = e.getBoundingClientRect();
      return e.contains(document.elementFromPoint(q.x + q.width / 2, q.y + q.height / 2));
    });
    expect(free, await b.innerText()).toBe(true);
  }
});

test('linha acrescentada por fora ao PLAYBOOK.md sobrevive a salvar de novo', async ({ page }) => {
  await openPackages(page);
  await page.getByRole('button', { name: 'Nova aba' }).click();
  await newFolder(page, 'por-fora');
  await addTo(page, 'unslop', 'por-fora');
  await object(page, 'por-fora').click();
  await confirmSave(page);
  const side = panel(page, 'por-fora');
  await expect(side.getByText('Salvo', { exact: true })).toBeVisible();
  await page.waitForTimeout(1200);
  await addTo(page, 'antialgorithm', 'por-fora');
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);

  const file = join(home, 'dev/skill-packages/playbooks/por-fora/PLAYBOOK.md');
  const line = '| `design-taste` | `design/taste` | [SKILL.md](../../design/taste/skills/taste-skill/SKILL.md) |';
  await writeFile(file, (await readFile(file, 'utf8')).replace('<!-- /agent-hub:skills -->', `${line}\n<!-- /agent-hub:skills -->`));
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);
  await object(page, 'por-fora').click();
  await confirmSave(page);
  await expect(side.getByText('Salvo', { exact: true })).toBeVisible();
  await page.waitForTimeout(1200);
  await expect(side.getByText('Salvo', { exact: true })).toBeVisible();
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);
  const text = await readFile(file, 'utf8');
  for (const n of ['unslop', 'antialgorithm', 'design-taste']) expect(text).toContain(`\`${n}\``);
});

test('canva: seta e logo em seguida arrastar salva os dois; desfazer vale depois de sair da tela', async ({ page }) => {
  await openPackages(page);
  await object(page, 'everything').click();
  await page.waitForTimeout(600);
  await object(page, 'everything').focus();
  await page.keyboard.press('ArrowDown');
  await drag(page, object(page, 'everything'), { x: 40, y: 50 });
  await page.waitForTimeout(900);
  const place = await placeOf(object(page, 'everything'));
  await page.goto('about:blank');
  await openPackages(page);
  expect(await placeOf(object(page, 'everything'))).toBe(place);

  await page.getByRole('button', { name: 'Nova aba' }).click();
  await newFolder(page, 'ida-e-volta');
  await page.getByRole('button', { name: 'Fechar a lista de skills' }).click();
  await object(page, 'ida-e-volta').click();
  await page.getByRole('button', { name: 'Tirar da aba' }).click();
  await expect(object(page, 'ida-e-volta')).toHaveCount(0);
  const nav = page.getByRole('navigation');
  await nav.getByRole('button', { name: 'Skills', exact: true }).click();
  await nav.getByRole('button', { name: 'Pacotes', exact: true }).click();
  await expect(page.getByRole('tab', { name: /Aba/ }).last()).toBeVisible();
  await page.getByRole('button', { name: 'Desfazer', exact: true }).last().click();
  await expect(object(page, 'ida-e-volta')).toBeVisible();
});
