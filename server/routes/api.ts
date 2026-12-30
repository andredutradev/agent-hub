import { createHash } from 'node:crypto';
import { open, readdir, realpath, lstat, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { FastifyError, FastifyInstance, FastifyReply } from 'fastify';
import type { Ctx } from '../ctx.js';
import { MAX_FILES } from '../discovery/hash.js';
import { findHealthIssues } from '../discovery/health.js';
import { buildInventory, instructionsInfo } from '../discovery/inventory.js';
import type { SkillCopy } from '../discovery/types.js';
import { TomlInvalid } from '../edits/codexToml.js';
import { SettingsInvalid } from '../edits/settingsJson.js';
import type { JournalStore } from '../fsops/journal.js';
import { CrossVolumeError, type TrashStore } from '../fsops/trash.js';
import { PlanError } from '../ops/errors.js';
import { ExecError, withExecLock, type Executor } from '../ops/executor.js';
import { editorPaths, type Opener } from '../ops/openEditor.js';
import { resolveSkillFile } from '../ops/planFiles.js';
import { findCopy } from '../ops/planLinks.js';
import { planOps } from '../ops/planner.js';
import type { OpRequest, Plan } from '../ops/types.js';
import { CANVAS_SCHEMA, CanvasStale, type CanvasInput, type CanvasStore } from '../packages/canvas.js';
import { buildCatalog } from '../packages/catalog.js';
import { PLAYBOOK_FILE } from '../packages/playbook.js';
import { securityHeaders } from '../security/guard.js';
import { InvalidName, PolicyError } from '../security/paths.js';
import { maskCatalog, maskedFileView, maskHealth, maskInventory, maskSecrets } from '../security/redact.js';

export const MAX_READ = 1024 * 1024;
export const HEARTBEAT_MS = 25_000;

/** An HTTP answer decided by a route (not a domain error). */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

// ---------- errors ----------

const firstLine = (s: string) => s.split('\n')[0]!;

type ErrorBody = { error: string; message: string; suggest?: unknown; paths?: string[] };

/** Domain error → status and body. Unknown errors are 500 with a generic message (detail goes to the log only). */
export function toHttp(e: unknown): { status: number; body: ErrorBody } {
  const out = (status: number, error: string, message: string, extra: Partial<ErrorBody> = {}) => ({
    status,
    body: { error, message, ...extra },
  });
  if (e instanceof HttpError) return out(e.status, e.code, e.message);
  if (e instanceof PolicyError) return out(403, e.code, e.message);
  if (e instanceof PlanError) {
    const status = e.code === 'STALE' ? 409 : e.code === 'INVALID_INPUT' ? 400 : 422;
    return out(status, e.code, e.message, e.suggest ? { suggest: e.suggest } : {});
  }
  if (e instanceof ExecError) {
    const status = e.code === 'STALE' || e.code === 'UNDO_DIVERGED' ? 409 : e.code === 'BUSY' ? 423 : 422;
    return out(status, e.code, e.message, e.paths ? { paths: e.paths } : {});
  }
  if (e instanceof CanvasStale) return out(409, 'STALE', e.message);
  if (e instanceof InvalidName) return out(400, 'INVALID_NAME', e.message.replace(/^InvalidName: /, ''));
  // parser messages may quote the file: first line only, masked
  if (e instanceof TomlInvalid) return out(422, 'TOML_INVALID', maskSecrets(firstLine(e.message)));
  if (e instanceof SettingsInvalid) return out(422, 'SETTINGS_INVALID', maskSecrets(firstLine(e.message)));
  if (e instanceof CrossVolumeError) return out(422, e.code, e.message);
  const fe = e as FastifyError;
  if (fe?.validation) return out(400, 'INVALID_INPUT', `requisição inválida: ${fe.message}`);
  if (typeof fe?.statusCode === 'number' && fe.statusCode >= 400 && fe.statusCode < 500) {
    const code =
      fe.statusCode === 415 ? 'UNSUPPORTED_MEDIA_TYPE' : fe.statusCode === 413 ? 'TOO_LARGE' : fe.statusCode === 404 ? 'NOT_FOUND' : 'INVALID_INPUT';
    return out(fe.statusCode, code, 'requisição inválida');
  }
  return out(500, 'INTERNAL', 'erro interno do Agent Hub; veja o terminal onde ele está rodando');
}

// ---------- schemas ----------

const str = (maxLength: number, extra: object = {}) => ({ type: 'string', maxLength, ...extra });
const obj = (properties: Record<string, object>, required = Object.keys(properties)) => ({
  type: 'object',
  additionalProperties: false,
  required,
  properties,
});
const COPY_ID = str(12, { pattern: '^[0-9a-f]{12}$' });
const AGENT = str(64);
const SKILL = str(256);
const CONTENT = str(1_000_000);
const HASH = str(128);
const op = (name: string) => ({ const: name });

const OP_REQUEST = {
  oneOf: [
    obj({ op: { enum: ['activate', 'deactivate'] }, skill: SKILL, agent: AGENT }),
    obj({ op: op('promote'), copyId: COPY_ID }),
    obj({ op: op('makeOwn'), skill: SKILL, agent: AGENT }),
    obj({ op: op('copyTo'), copyId: COPY_ID, agent: AGENT }),
    obj({ op: op('remove'), copyId: COPY_ID }),
    obj({ op: op('create'), name: str(64), owner: AGENT, description: str(1024) }),
    obj({ op: op('rename'), copyId: COPY_ID, newName: str(64) }),
    obj(
      { op: op('editFile'), copyId: COPY_ID, relPath: str(1024), content: CONTENT, baseHash: HASH, confirmExternal: { type: 'boolean' } },
      ['op', 'copyId', 'relPath', 'content', 'baseHash'],
    ),
    obj({ op: op('editInstructions'), content: CONTENT, baseHash: HASH }),
    obj({ op: op('togglePlugin'), agent: AGENT, pluginId: str(512), enabled: { type: 'boolean' } }),
    obj({ op: op('restoreTrash'), entryId: str(128, { pattern: '^[A-Za-z0-9-]+$' }) }),
    obj({ op: op('fix'), issueId: str(2048) }),
    obj({
      op: op('savePlaybook'),
      name: str(64),
      description: str(1024),
      refs: { type: 'array', maxItems: 1000, items: COPY_ID },
      baseHash: { type: ['string', 'null'], maxLength: 128 },
    }),
    obj({ op: op('activatePackage'), skillId: COPY_ID, target: AGENT }),
  ],
};
const JOURNAL_ID = str(32, { pattern: '^\\d{8}-\\d{6}-[0-9a-f]{6}$' });
const COPY_PARAMS = obj({ copyId: COPY_ID });
const JOURNAL_PARAMS = obj({ id: JOURNAL_ID });

// ---------- plans kept between preview and execute ----------

export class PlanStore {
  private readonly plans = new Map<string, { plan: Plan; expires: number }>();
  constructor(
    private readonly ttlMs = 10 * 60_000,
    private readonly max = 50,
  ) {}

  put(plan: Plan): void {
    const now = Date.now();
    for (const [id, v] of this.plans) if (v.expires <= now) this.plans.delete(id);
    while (this.plans.size >= this.max) this.plans.delete(this.plans.keys().next().value!);
    this.plans.set(plan.id, { plan, expires: now + this.ttlMs });
  }

  /** A plan runs once: taking it removes it. */
  take(id: string): Plan | null {
    const v = this.plans.get(id);
    this.plans.delete(id);
    return v && v.expires > Date.now() ? v.plan : null;
  }
}

// ---------- reading files ----------


/** Reads at most MAX_READ bytes of a regular file; larger is refused. */
async function readCapped(path: string): Promise<Buffer> {
  const fh = await open(path, 'r');
  try {
    if (!(await fh.stat()).isFile()) throw new HttpError(404, 'NOT_FOUND', 'não é um arquivo comum');
    const buf = Buffer.alloc(MAX_READ + 1);
    let n = 0;
    while (n < buf.length) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
      if (bytesRead === 0) break;
      n += bytesRead;
    }
    if (n > MAX_READ) throw new HttpError(422, 'TOO_LARGE', 'arquivo maior que 1 MB; abra-o no editor');
    return buf.subarray(0, n);
  } finally {
    await fh.close();
  }
}

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function copyOr404(ctxInv: Parameters<typeof findCopy>[0], copyId: string): SkillCopy {
  try {
    return findCopy(ctxInv, copyId).copy;
  } catch (e) {
    if (e instanceof PlanError && e.code === 'NOT_FOUND') throw new HttpError(404, 'NOT_FOUND', e.message);
    throw e;
  }
}

/** For reading only: an installed copy, or a skill of the package library. Write operations never look in the library. */
async function readableCopyOr404(ctx: Ctx, copyId: string): Promise<SkillCopy> {
  const listed = (await buildCatalog(ctx)).skills.find((s) => s.id === copyId);
  return listed ? listed.copy : copyOr404(await buildInventory(ctx), copyId);
}

/** A file of a skill copy: same path rules as editFile; settings.json / config.toml are shown masked (`masked`). */
async function readSkillFile(copy: SkillCopy, rel: string): Promise<{ content: string; masked: boolean; hash: string }> {
  let real: string;
  try {
    real = (await resolveSkillFile(copy, rel)).real;
  } catch (e) {
    if (e instanceof PlanError && e.code === 'NOT_FOUND') throw new HttpError(404, 'NOT_FOUND', e.message);
    throw e;
  }
  const bytes = await readCapped(real);
  return { ...maskedFileView(real, bytes.toString('utf8')), hash: sha256(bytes) };
}

/** Regular files of a copy (links inside it count only when they stay inside it; linked folders are not entered). */
async function listSkillFiles(copy: SkillCopy): Promise<{ relPath: string; size: number }[]> {
  if (copy.realPath === null) throw new HttpError(404, 'NOT_FOUND', `${copy.name}: o link está quebrado`);
  const root = await realpath(copy.realPath);
  const out: { relPath: string; size: number }[] = [];
  const stack = [root];
  while (stack.length && out.length < MAX_FILES) {
    const dir = stack.pop()!;
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      continue;
    }
    for (const n of names) {
      const p = join(dir, n);
      const st = await lstat(p).catch(() => null);
      if (!st) continue;
      if (st.isDirectory()) stack.push(p);
      else if (st.isFile()) out.push({ relPath: relative(root, p).split(sep).join('/'), size: st.size });
      else if (st.isSymbolicLink()) {
        const target = await realpath(p).catch(() => null);
        if (!target || !target.startsWith(root + sep)) continue;
        const ts = await stat(target).catch(() => null);
        if (ts?.isFile()) out.push({ relPath: relative(root, p).split(sep).join('/'), size: ts.size });
      }
      if (out.length >= MAX_FILES) break;
    }
  }
  return out.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
}

/** What the preview shows: the text of config files masked (the stored plan keeps the real text). */
function forDisplay(plan: Plan): Plan {
  return {
    ...plan,
    steps: plan.steps.map((s) => (s.kind === 'writeFile' ? { ...s, content: maskedFileView(s.path, s.content).content } : s)),
  };
}

function configPath(ctx: Ctx, which: 'claude-settings' | 'codex-config'): string | null {
  for (const a of ctx.config.agents) {
    if (which === 'claude-settings' && a.plugins?.kind === 'claude') return a.plugins.settings;
    if (which === 'codex-config' && a.plugins?.kind === 'codex') return a.plugins.config;
  }
  return null;
}

const isEnoent = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';

// ---------- live events ----------

export class EventHub {
  private readonly clients = new Set<(event: string) => void>();
  private readonly closers = new Set<() => void>();

  subscribe(send: (event: string) => void, close: () => void): () => void {
    this.clients.add(send);
    this.closers.add(close);
    return () => {
      this.clients.delete(send);
      this.closers.delete(close);
    };
  }

  emit(event: string): void {
    for (const c of this.clients) c(event);
  }

  closeAll(): void {
    for (const c of [...this.closers]) c();
  }
}

// ---------- routes ----------

export type ApiDeps = { ctx: Ctx; executor: Executor; trash: TrashStore; journal: JournalStore; plans: PlanStore; events: EventHub; opener: Opener; canvas: CanvasStore };

export function registerApi(app: FastifyInstance, d: ApiDeps): void {
  const { ctx } = d;

  const openEditor = async (paths: string[]) => {
    await d.opener(paths).catch(() => {
      throw new HttpError(422, 'EDITOR_FAILED', 'não foi possível abrir o VS Code; confira se ele está instalado');
    });
    return { opened: true };
  };

  app.get('/api/ping', async () => ({ app: 'agent-hub' }));

  app.get('/api/inventory', async () => maskInventory(await buildInventory(ctx)));

  app.get('/api/health', async () => maskHealth(await findHealthIssues(await buildInventory(ctx), ctx)));

  app.get<{ Params: { copyId: string } }>('/api/skills/:copyId/files', { schema: { params: COPY_PARAMS } }, async (req) =>
    listSkillFiles(await readableCopyOr404(ctx, req.params.copyId)),
  );

  app.get<{ Params: { copyId: string }; Querystring: { rel: string } }>(
    '/api/skills/:copyId/file',
    { schema: { params: COPY_PARAMS, querystring: obj({ rel: str(1024) }) } },
    async (req) => readSkillFile(await readableCopyOr404(ctx, req.params.copyId), req.query.rel),
  );

  // the page names a copy, never a path: only what the inventory lists can be opened
  app.post<{ Params: { copyId: string } }>(
    '/api/skills/:copyId/open-editor',
    { schema: { params: COPY_PARAMS, body: { type: 'object', additionalProperties: false, maxProperties: 0 } } },
    async (req) => {
      const paths = await editorPaths(await readableCopyOr404(ctx, req.params.copyId));
      if (paths === null) throw new HttpError(404, 'NOT_FOUND', 'a pasta desta skill não existe mais');
      return openEditor(paths);
    },
  );

  app.get('/api/packages', async () => maskCatalog(await buildCatalog(ctx)));

  app.post<{ Params: { name: string } }>(
    '/api/packages/playbooks/:name/open-editor',
    { schema: { params: obj({ name: str(255) }), body: { type: 'object', additionalProperties: false, maxProperties: 0 } } },
    async (req) => {
      const found = (await buildCatalog(ctx)).playbooks.find((p) => p.name === req.params.name);
      if (!found) throw new HttpError(404, 'NOT_FOUND', 'este playbook não existe mais');
      const dir = join(ctx.config.packages!.playbooks, found.name);
      return openEditor(found.hash === null ? [dir] : [dir, join(dir, PLAYBOOK_FILE)]);
    },
  );

  app.get('/api/canvas', async () => d.canvas.load());

  // the panel's own state (positions, drafts): saved as it changes, no preview or history
  app.post<{ Body: CanvasInput }>('/api/canvas', { schema: { body: CANVAS_SCHEMA } }, async (req) => ({ rev: await d.canvas.save(req.body) }));

  app.get<{ Querystring: { a: string; b: string; rel: string } }>(
    '/api/diff',
    { schema: { querystring: obj({ a: COPY_ID, b: COPY_ID, rel: str(1024) }) } },
    async (req) => {
      const inv = await buildInventory(ctx);
      const side = async (id: string) =>
        readSkillFile(copyOr404(inv, id), req.query.rel).then(
          (f) => f.content,
          (e) => {
            if (e instanceof HttpError && e.code === 'NOT_FOUND') return null;
            throw e;
          },
        );
      return { a: await side(req.query.a), b: await side(req.query.b) };
    },
  );

  app.get('/api/instructions', async () => {
    const info = await instructionsInfo(ctx);
    if (info.realPath === null) return { content: null, hash: null, info };
    const bytes = await readCapped(info.realPath);
    return { content: bytes.toString('utf8'), hash: sha256(bytes), info };
  });

  app.get<{ Params: { which: 'claude-settings' | 'codex-config' } }>(
    '/api/config/:which',
    { schema: { params: obj({ which: { enum: ['claude-settings', 'codex-config'] } }) } },
    async (req) => {
      const path = configPath(ctx, req.params.which);
      if (!path) throw new HttpError(404, 'NOT_FOUND', 'agente sem este arquivo');
      const bytes = await readCapped(path).catch((e) => {
        if (isEnoent(e)) throw new HttpError(404, 'NOT_FOUND', 'arquivo não existe');
        throw e;
      });
      return { path, content: maskSecrets(bytes.toString('utf8')) };
    },
  );

  app.get('/api/trash', async () => d.trash.listWithSizes());

  app.post<{ Body: { confirm: string; entries: { id: string; createdAt: string }[] } }>(
    '/api/trash/empty',
    {
      schema: {
        body: obj({
          confirm: str(64),
          // R28: only the entries the person saw in the dialog; anything that arrived later stays. createdAt
          // too: an id that came back after a restore is another entry and is not deleted (F10)
          entries: {
            type: 'array',
            maxItems: 10_000,
            items: obj({ id: str(128, { pattern: '^[A-Za-z0-9-]+$' }), createdAt: str(64) }),
          },
        }),
      },
    },
    async (req) => {
      if (req.body.confirm !== 'esvaziar') throw new HttpError(400, 'INVALID_INPUT', "para esvaziar a Lixeira, digite 'esvaziar'");
      // R19: an execute that fails may still restore from the trash: never empty it meanwhile
      return withExecLock(async () => {
        const removed = await d.trash.empty(req.body.confirm, req.body.entries);
        const skipped = (await d.trash.list()).reduce((n, e) => n + e.items.length, 0);
        return { removed, skipped };
      });
    },
  );

  app.get('/api/journal', async () => d.journal.list());

  const journalOr404 = (id: string) =>
    d.journal.get(id).catch((e) => {
      if (isEnoent(e)) throw new HttpError(404, 'NOT_FOUND', 'operação não encontrada');
      throw e;
    });

  app.get<{ Params: { id: string } }>('/api/journal/:id', { schema: { params: JOURNAL_PARAMS } }, async (req) =>
    journalOr404(req.params.id),
  );

  app.post<{ Params: { id: string } }>(
    '/api/journal/:id/undo-plan',
    { schema: { params: JOURNAL_PARAMS, body: { type: 'object', additionalProperties: false, maxProperties: 0 } } },
    async (req) => {
      const j = await journalOr404(req.params.id);
      if (j.status !== 'done') throw new HttpError(422, 'NOT_UNDOABLE', `só é possível desfazer uma operação concluída (status: ${j.status})`);
      const plan = await d.executor.planUndo(req.params.id);
      d.plans.put(plan);
      return forDisplay(plan);
    },
  );

  app.post<{ Body: { requests: OpRequest[] } }>(
    '/api/plan',
    { schema: { body: obj({ requests: { type: 'array', minItems: 1, maxItems: 200, items: OP_REQUEST } }) } },
    async (req) => {
      const plan = await planOps(req.body.requests, ctx);
      d.plans.put(plan);
      return forDisplay(plan);
    },
  );

  app.post<{ Body: { planId: string } }>(
    '/api/execute',
    { schema: { body: obj({ planId: str(64) }) } },
    async (req) => {
      const plan = d.plans.take(req.body.planId);
      if (!plan) throw new HttpError(404, 'PLAN_NOT_FOUND', 'a prévia expirou ou já foi usada; gere outra');
      return d.executor.execute(plan);
    },
  );

  app.get('/api/events', (req, reply: FastifyReply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      ...securityHeaders(true),
      'content-type': 'text/event-stream; charset=utf-8',
      connection: 'keep-alive',
    });
    res.write(': conectado\n\n');
    const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
    heartbeat.unref();
    const unsubscribe = d.events.subscribe(
      (event) => res.write(`event: ${event}\ndata: {}\n\n`),
      () => res.end(),
    );
    req.raw.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });
}
