import { lstat, mkdir, readdir, readFile, realpath, rename, rm, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { Ctx } from '../ctx.js';
import { hashDir, hashFile } from '../discovery/hash.js';
import { writeFileAtomic } from './atomic.js';

export type TrashItem = { from: string; to: string; kind: 'dir' | 'file' | 'link'; hash?: string };
export type TrashEntry = { entryId: string; op: string; createdAt: string; items: TrashItem[]; status?: 'partial' };
/**
 * What GET /api/trash shows: each item with its size in bytes. `capped`: counting stopped (huge folder or the
 * call's budget ran out), so `size` is a lower bound. `size: null`: unknown (the manifest points outside its entry).
 */
export type SizedTrashItem = TrashItem & { size: number | null; capped?: true };
export type TrashEntryView = Omit<TrashEntry, 'items'> & { items: SizedTrashItem[] };

/** Most filesystem entries counted per item: a huge folder (node_modules) never stalls the list. */
export const SIZE_LIMIT = 20_000;
/** Most filesystem entries counted per listWithSizes call, across all entries not in the cache. */
export const SIZE_BUDGET = 50_000;

/** Bytes under `p`, by lstat: links count their own size and are never followed. `budget.left` is shared. */
async function sizeOf(p: string, limit: number, budget: { left: number }): Promise<{ size: number; capped: boolean; byBudget: boolean }> {
  let size = 0;
  let seen = 0;
  const stack = [p];
  while (stack.length) {
    const cur = stack.pop()!;
    if (budget.left <= 0) return { size, capped: true, byBudget: true };
    if (++seen > limit) return { size, capped: true, byBudget: false };
    budget.left--;
    const st = await lstat(cur).catch(() => null);
    if (!st) continue;
    if (st.isDirectory()) {
      const names = await readdir(cur).catch(() => [] as string[]);
      for (const n of names) stack.push(join(cur, n));
    } else size += st.size;
  }
  return { size, capped: false, byBudget: false };
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export function stamp(d: Date): string {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

const exists = (p: string) => lstat(p).then(() => true, () => false);

export class CrossVolumeError extends Error {
  readonly code = 'CROSS_VOLUME';
  constructor() {
    super('Item em outro volume; mova manualmente');
  }
}

type Rename = (from: string, to: string) => Promise<void>;

/** rename only. A cross-volume move is refused and the source is left untouched. */
async function moveItem(rename_: Rename, from: string, to: string): Promise<void> {
  try {
    await rename_(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EXDEV') throw new CrossVolumeError();
    throw e;
  }
}

const ENTRY_RE = /^\d{8}-\d{6}-[a-z0-9-]+$/;

export class TrashStore {
  constructor(
    private ctx: Ctx,
    private deps: { rename?: Rename; sizeLimit?: number; sizeBudget?: number; onSizeWalk?: (path: string) => void } = {},
  ) {}

  /** Sizes of finished entries, by entry id + creation time (an id can come back after a restore). */
  private readonly sizeCache = new Map<string, SizedTrashItem[]>();

  private get rename(): Rename {
    return this.deps.rename ?? rename;
  }

  private get dir() {
    return join(this.ctx.hubDir, 'trash');
  }

  private async ensureDir() {
    await mkdir(this.ctx.hubDir, { recursive: true, mode: 0o700 });
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
  }

  private async saveManifest(m: TrashEntry) {
    await writeFileAtomic(join(this.dir, m.entryId, 'manifest.json'), JSON.stringify(m, null, 2) + '\n', 0o600);
  }

  async put(paths: string[], op: string): Promise<{ entryId: string; moved: { from: string; to: string }[] }> {
    await this.ensureDir();
    const safeOp = op.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'op';
    const base = `${stamp(this.ctx.now())}-${safeOp}`;
    let entryId = base;
    for (let n = 2; ; n++) {
      try {
        await mkdir(join(this.dir, entryId), { mode: 0o700 });
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        entryId = `${base}-${n}`;
      }
    }
    const entryDir = join(this.dir, entryId);
    const itemsDir = join(entryDir, 'items');
    await mkdir(itemsDir, { mode: 0o700 });

    // The manifest is written before each move, so anything inside items/ always has an entry.
    const manifest: TrashEntry = { entryId, op: safeOp, createdAt: this.ctx.now().toISOString(), items: [], status: 'partial' };
    const moved: TrashItem[] = [];
    try {
      await this.saveManifest(manifest);
      for (const [i, from] of paths.entries()) {
        const st = await lstat(from);
        const kind: TrashItem['kind'] = st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'dir' : 'file';
        const item: TrashItem = { from, to: join(itemsDir, `${i + 1}-${basename(from)}`), kind };
        if (kind === 'file') item.hash = await hashFile(from);
        else if (kind === 'dir') item.hash = await hashDir(from);
        manifest.items.push(item);
        await this.saveManifest(manifest);
        try {
          await moveItem(this.rename, from, item.to);
        } catch (e) {
          manifest.items.pop();
          await this.saveManifest(manifest).catch(() => {});
          throw e;
        }
        moved.push(item);
      }
      delete manifest.status;
      await this.saveManifest(manifest);
    } catch (e) {
      const orphans: TrashItem[] = [];
      for (const it of moved.reverse()) {
        try {
          if (await exists(it.from)) throw new Error('destino ocupado');
          await moveItem(this.rename, it.to, it.from);
        } catch {
          orphans.push(it);
        }
      }
      manifest.items = orphans;
      if (orphans.length === 0) {
        // the entry is empty again: remove it piece by piece, as restore() does (never recursive; anything
        // unexpected inside stays where it is)
        await this.removeEmptyEntry(entryId).catch(() => {});
        throw e;
      }
      await this.saveManifest(manifest).catch(() => {});
      const err = new Error(
        `${(e as Error).message}; falha ao desfazer, itens mantidos na lixeira (${entryId}): ${orphans.map((o) => o.from).join(', ')}`,
      );
      (err as NodeJS.ErrnoException).code = (e as NodeJS.ErrnoException).code;
      throw err;
    }
    return { entryId, moved: manifest.items.map(({ from, to }) => ({ from, to })) };
  }

  private async readEntry(entryId: string): Promise<TrashEntry> {
    if (!/^[A-Za-z0-9-]+$/.test(entryId)) throw new Error(`entrada inválida: ${entryId}`);
    return JSON.parse(await readFile(join(this.dir, entryId, 'manifest.json'), 'utf8')) as TrashEntry;
  }

  async list(): Promise<TrashEntry[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
    const out: TrashEntry[] = [];
    for (const n of names.sort().reverse()) {
      try {
        out.push(await this.readEntry(n));
      } catch {
        /* entry without a readable manifest is ignored */
      }
    }
    return out;
  }

  /**
   * list() plus the size of each item (only for display: planning and restoring use list()). Finished entries
   * are measured once and cached; one call walks at most `SIZE_BUDGET` filesystem entries in all.
   */
  async listWithSizes(): Promise<TrashEntryView[]> {
    const limit = this.deps.sizeLimit ?? SIZE_LIMIT;
    const budget = { left: this.deps.sizeBudget ?? SIZE_BUDGET };
    let realTrash: string | null = null;
    try {
      realTrash = await realpath(this.dir);
    } catch {
      /* no trash dir: nothing listed anyway */
    }
    const entries = await this.list();
    const live = new Set<string>();
    const out: TrashEntryView[] = [];
    for (const e of entries) {
      const key = `${e.entryId}|${e.createdAt}`;
      live.add(key);
      const cached = this.sizeCache.get(key);
      if (cached) {
        out.push({ ...e, items: cached });
        continue;
      }
      const items: SizedTrashItem[] = [];
      let complete = e.status !== 'partial';
      const itemsDir = realTrash === null ? null : await this.realItemsDir(realTrash, e.entryId);
      for (const it of e.items) {
        // a tampered manifest must not make the panel walk anything outside its own entry
        if (itemsDir === null || dirname(resolve(it.to)) !== itemsDir) {
          items.push({ ...it, size: null });
          continue;
        }
        this.deps.onSizeWalk?.(it.to);
        const { size, capped, byBudget } = await sizeOf(it.to, limit, budget);
        if (byBudget) complete = false;
        items.push(capped ? { ...it, size, capped: true } : { ...it, size });
      }
      if (complete) this.sizeCache.set(key, items);
      out.push({ ...e, items });
    }
    for (const k of this.sizeCache.keys()) if (!live.has(k)) this.sizeCache.delete(k);
    return out;
  }

  /** `<trash>/<entryId>/items` when it is a real folder right there (no link on the way), else null. */
  private async realItemsDir(realTrash: string, entryId: string): Promise<string | null> {
    if (!/^[A-Za-z0-9-]+$/.test(entryId)) return null;
    const want = join(realTrash, entryId, 'items');
    try {
      return (await realpath(join(this.dir, entryId, 'items'))) === want ? join(this.dir, entryId, 'items') : null;
    } catch {
      return null;
    }
  }

  private forgetSizes(entryId?: string): void {
    for (const k of this.sizeCache.keys()) if (entryId === undefined || k.startsWith(`${entryId}|`)) this.sizeCache.delete(k);
  }

  async restore(entryId: string): Promise<{ from: string; to: string }[]> {
    const entry = await this.readEntry(entryId);
    for (const it of entry.items) {
      if (await exists(it.from)) throw new Error(`o destino original já existe: ${it.from}`);
      if (!(await lstat(dirname(it.from)).then((s) => s.isDirectory(), () => false)))
        throw new Error(`a pasta de origem não existe: ${dirname(it.from)}`);
      if (!(await exists(it.to))) throw new Error(`item ausente na lixeira: ${it.to}`);
    }
    const done: TrashItem[] = [];
    try {
      for (const it of entry.items) {
        // re-check right before the rename: never overwrite something that appeared meanwhile
        if (await exists(it.from)) throw new Error(`o destino original já existe: ${it.from}`);
        await moveItem(this.rename, it.to, it.from);
        done.push(it);
      }
    } catch (e) {
      const failed: string[] = [];
      for (const it of done.reverse()) {
        try {
          if (await exists(it.to)) throw new Error('ocupado');
          await moveItem(this.rename, it.from, it.to);
        } catch {
          failed.push(it.from);
        }
      }
      if (failed.length === 0) throw e;
      const err = new Error(`${(e as Error).message}; falha ao desfazer, itens já restaurados em: ${failed.join(', ')}`);
      (err as NodeJS.ErrnoException).code = (e as NodeJS.ErrnoException).code;
      throw err;
    }
    this.forgetSizes(entryId);
    await this.removeEmptyEntry(entryId);
    return entry.items.map(({ to, from }) => ({ from: to, to: from }));
  }

  /** manifest, then the empty items/ folder, then the empty entry folder: rmdir fails if anything else is there. */
  private async removeEmptyEntry(entryId: string): Promise<void> {
    const entryDir = join(this.dir, entryId);
    await unlink(join(entryDir, 'manifest.json'));
    await rmdir(join(entryDir, 'items')).catch(() => {});
    await rmdir(entryDir);
  }

  /**
   * The only recursive delete in the app. Needs the literal confirmation 'esvaziar'. With `only`, deletes just
   * those entries (what the person saw): an entry goes only when its id and its manifest's createdAt both match,
   * so an id that came back after a restore (a new entry) stays. Unknown ids are ignored; every other entry stays.
   */
  async empty(confirm: string, only?: readonly { id: string; createdAt: string }[]): Promise<number> {
    if (confirm !== 'esvaziar') throw new Error("confirmação inválida: digite 'esvaziar'");
    const wanted = only === undefined ? null : new Map(only.map((e) => [e.id, e.createdAt]));
    this.forgetSizes();
    let hubSt, trashSt;
    try {
      hubSt = await lstat(this.ctx.hubDir);
      trashSt = await lstat(this.dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw e;
    }
    if (hubSt.isSymbolicLink() || trashSt.isSymbolicLink() || !trashSt.isDirectory())
      throw new Error('lixeira inválida: caminho é um link');
    const root = await realpath(this.dir);
    if (root !== join(await realpath(this.ctx.hubDir), 'trash')) throw new Error('lixeira fora do diretório do app');
    let count = 0;
    for (const name of await readdir(root)) {
      if (!ENTRY_RE.test(name)) continue;
      if (wanted !== null) {
        if (!wanted.has(name)) continue;
        const createdAt = await this.readEntry(name).then((m) => m.createdAt, () => null);
        if (createdAt === null || createdAt !== wanted.get(name)) continue;
      }
      const p = join(root, name);
      const st = await lstat(p);
      if (st.isSymbolicLink()) {
        await unlink(p); // never followed
        count++;
        continue;
      }
      if (!st.isDirectory() || !(await exists(join(p, 'manifest.json')))) continue;
      if (!(await realpath(p)).startsWith(root + sep)) continue;
      await rm(p, { recursive: true });
      count++;
    }
    return count;
  }
}
