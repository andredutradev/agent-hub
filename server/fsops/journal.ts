import { createHash, randomBytes } from 'node:crypto';
import { copyFile, chmod, mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Ctx } from '../ctx.js';
import type { OpRequest, Plan, Step } from '../ops/types.js';
import { writeFileAtomic } from './atomic.js';
import { stamp } from './trash.js';

export type StoredStep =
  | Exclude<Step, { kind: 'writeFile' }>
  | { kind: 'writeFile'; path: string; allowExternal?: boolean; contentHash: string; length: number }
  | { kind: 'writeFile'; path: string; backupPath: string; allowExternal?: boolean };

export type JournalStatus = 'running' | 'done' | 'rolled-back' | 'failed';
export type JournalEntry = { step: StoredStep; undo: StoredStep[]; after: Record<string, string> };
export type JournalFile = {
  id: string;
  title: string;
  requests: StoredRequest[];
  steps: StoredStep[];
  status: JournalStatus;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  entries: JournalEntry[];
};
export type JournalSummary = { id: string; title: string; status: JournalStatus; startedAt: string; steps: number };
export type RecordEntry = { step: Step | StoredStep; undo: (Step | StoredStep)[]; after: Record<string, string> };

/** Never lets file content reach disk: replaces `content` by its sha256 and length. */
export function sanitizeStep(s: Step | StoredStep): StoredStep {
  if (s.kind === 'writeFile' && 'content' in s) {
    const { content, ...rest } = s;
    return { ...rest, contentHash: createHash('sha256').update(content).digest('hex'), length: Buffer.byteLength(content) };
  }
  return s as StoredStep;
}

export type StoredRequest =
  | Exclude<OpRequest, { op: 'editFile' | 'editInstructions' }>
  | (Omit<Extract<OpRequest, { op: 'editFile' }>, 'content'> & { contentHash: string; length: number })
  | (Omit<Extract<OpRequest, { op: 'editInstructions' }>, 'content'> & { contentHash: string; length: number });

/** Requests carry file content too (editFile, editInstructions): same treatment as steps. */
export function sanitizeRequest(r: OpRequest): StoredRequest {
  if ((r.op === 'editFile' || r.op === 'editInstructions') && 'content' in r) {
    const { content, ...rest } = r;
    return { ...rest, contentHash: createHash('sha256').update(content).digest('hex'), length: Buffer.byteLength(content) } as StoredRequest;
  }
  return r as StoredRequest;
}

const ID_RE = /^\d{8}-\d{6}-[0-9a-f]{6}$/;

export class JournalStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private ctx: Ctx) {}

  private get journalDir() {
    return join(this.ctx.hubDir, 'journal');
  }
  private file(id: string) {
    if (!ID_RE.test(id)) throw new Error(`id de histórico inválido: ${id}`);
    return join(this.journalDir, `${id}.json`);
  }
  private async ensure(dir: string) {
    await mkdir(this.ctx.hubDir, { recursive: true, mode: 0o700 });
    await mkdir(dir, { recursive: true, mode: 0o700 });
  }
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }
  private async save(j: JournalFile) {
    await writeFileAtomic(this.file(j.id), JSON.stringify(j, null, 2) + '\n', 0o600);
  }
  private async mutate(id: string, fn: (j: JournalFile) => void) {
    await this.serial(async () => {
      const j = await this.get(id);
      fn(j);
      await this.save(j);
    });
  }

  async begin(plan: Plan): Promise<string> {
    await this.ensure(this.journalDir);
    const id = `${stamp(this.ctx.now())}-${randomBytes(3).toString('hex')}`;
    const j: JournalFile = {
      id,
      title: plan.title,
      requests: plan.requests.map(sanitizeRequest),
      steps: plan.steps.map(sanitizeStep),
      status: 'running',
      startedAt: this.ctx.now().toISOString(),
      entries: [],
    };
    await this.serial(() => this.save(j));
    return id;
  }

  record(id: string, entry: RecordEntry): Promise<void> {
    return this.mutate(id, (j) =>
      j.entries.push({ step: sanitizeStep(entry.step), undo: entry.undo.map(sanitizeStep), after: entry.after }),
    );
  }

  finish(id: string, status: 'done' | 'rolled-back' | 'failed', error?: string): Promise<void> {
    return this.mutate(id, (j) => {
      j.status = status;
      j.finishedAt = this.ctx.now().toISOString();
      if (error !== undefined) j.error = error;
    });
  }

  async get(id: string): Promise<JournalFile> {
    return JSON.parse(await readFile(this.file(id), 'utf8')) as JournalFile;
  }

  async list(): Promise<JournalSummary[]> {
    let names: string[];
    try {
      names = await readdir(this.journalDir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
    const out: JournalSummary[] = [];
    for (const n of names.filter((x) => x.endsWith('.json')).sort().reverse()) {
      try {
        const j = await this.get(n.slice(0, -5));
        out.push({ id: j.id, title: j.title, status: j.status, startedAt: j.startedAt, steps: j.steps.length });
      } catch {
        /* unreadable journal file is skipped */
      }
    }
    return out;
  }

  /** Copies the current bytes of `path` to backups/<id>/<n> (mode 0600) and returns that path. */
  backup(id: string, path: string): Promise<string> {
    return this.serial(async () => {
      this.file(id); // validates id
      const dir = join(this.ctx.hubDir, 'backups', id);
      await mkdir(this.ctx.hubDir, { recursive: true, mode: 0o700 });
      await mkdir(join(this.ctx.hubDir, 'backups'), { recursive: true, mode: 0o700 });
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const dest = join(dir, String((await readdir(dir)).length + 1));
      await copyFile(path, dest);
      await chmod(dest, 0o600);
      return dest;
    });
  }
}
