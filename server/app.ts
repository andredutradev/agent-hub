import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Ctx } from './ctx.js';
import { JournalStore } from './fsops/journal.js';
import { TrashStore } from './fsops/trash.js';
import type { Runner } from './ops/codexVerify.js';
import { Executor } from './ops/executor.js';
import { openInVsCode, type Opener } from './ops/openEditor.js';
import { CanvasStore } from './packages/canvas.js';
import { EventHub, PlanStore, registerApi, toHttp } from './routes/api.js';
import { isApi, registerGuard } from './security/guard.js';
import { startWatcher } from './watch.js';

export const DEFAULT_DIST = fileURLToPath(new URL('../dist', import.meta.url));
export const BODY_LIMIT = 2 * 1024 * 1024;

const NO_BUILD_PAGE = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><title>Agent Hub</title></head>
<body><h1>Agent Hub</h1><p>A interface ainda não foi gerada. Rode <code>npm run build</code> e abra o endereço de novo.</p></body></html>
`;

export type AppOptions = {
  ctx: Ctx;
  token: string;
  /** The port the server answers on: the only Host/Origin accepted. */
  port: number;
  verifyRunner?: Runner;
  /** Opens a skill in the editor (default: VS Code). Tests always inject one. */
  opener?: Opener;
  /** Built interface; when the folder does not exist, `/` shows how to build it. */
  distDir?: string;
  /** Live updates from disk (default true). */
  watch?: boolean;
  planTtlMs?: number;
  /** Where the detail of an unexpected error goes (never the request body). */
  logError?: (err: unknown) => void;
};

export async function buildApp(o: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    bodyLimit: BODY_LIMIT,
    forceCloseConnections: true,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false, useDefaults: false, allErrors: false } },
  });
  // JSON only: no other body is ever parsed
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: BODY_LIMIT }, (_req, body, done) => {
    try {
      done(null, JSON.parse(body as string));
    } catch {
      const err = new Error('JSON inválido') as Error & { statusCode: number };
      err.statusCode = 400;
      done(err, undefined);
    }
  });

  registerGuard(app, { token: o.token, port: o.port });

  const logError = o.logError ?? ((err: unknown) => console.error('Agent Hub: erro interno:', err));
  app.setErrorHandler((err, _req, reply) => {
    const { status, body } = toHttp(err);
    if (status >= 500) logError(err);
    return reply.code(status).send(body);
  });
  app.setNotFoundHandler((req, reply) =>
    isApi(req)
      ? reply.code(404).send({ error: 'NOT_FOUND', message: 'rota não encontrada' })
      : reply.code(404).type('text/plain; charset=utf-8').send('não encontrado'),
  );

  const trash = new TrashStore(o.ctx);
  const journal = new JournalStore(o.ctx);
  const executor = new Executor(o.ctx, { trash, journal, ...(o.verifyRunner ? { verifyRunner: o.verifyRunner } : {}) });
  const events = new EventHub();
  registerApi(app, { ctx: o.ctx, executor, trash, journal, plans: new PlanStore(o.planTtlMs), events, opener: o.opener ?? openInVsCode, canvas: new CanvasStore(o.ctx) });

  const dist = o.distDir ?? DEFAULT_DIST;
  if (existsSync(dist)) {
    await app.register(fastifyStatic, { root: dist, wildcard: true, dotfiles: 'deny' });
  } else {
    app.get('/', (_req, reply) => reply.type('text/html; charset=utf-8').send(NO_BUILD_PAGE));
  }

  if (o.watch ?? true) {
    const watcher = startWatcher(o.ctx, () => events.emit('inventory-changed'));
    app.addHook('preClose', async () => {
      events.closeAll();
      await watcher.close();
    });
  } else {
    app.addHook('preClose', async () => events.closeAll());
  }
  return app;
}

/** Always 127.0.0.1: never reachable from another machine. */
export async function startServer(app: FastifyInstance, port: number): Promise<string> {
  return app.listen({ host: '127.0.0.1', port });
}
