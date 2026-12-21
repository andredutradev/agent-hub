import { cp, lstat, mkdir, readdir, readFile, readlink, realpath, rename, rm, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import type { Ctx } from '../ctx.js';
import { hashDir, hashFile } from '../discovery/hash.js';
import { writeFileAtomic } from './atomic.js';

export type TrashItem = { from: string; to: string; kind: 'dir' | 'file' | 'link'; hash?: string };
export type TrashEntry = { entryId: string; op: string; createdAt: string; items: TrashItem[] };

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export function stamp(d: Date): string {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

const exists = (p: string) => lstat(p).then(() => true, () => false);

async function digest(p: string, kind: TrashItem['kind']): Promise<string> {
  if (kind === 'link') return `link:${await readlink(p)}`;
  return kind === 'dir' ? await hashDir(p) : await hashFile(p);
}

/** rename; on EXDEV copy, verify the hash, and only then remove the source. */
async function moveVerified(from: string, to: string, kind: TrashItem['kind']): Promise<void> {
  try {
    await rename(from, to);
    return;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
  }
  const before = await digest(from, kind);
  try {
    await cp(from, to, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
    if ((await digest(to, kind)) !== before) throw new Error(`verificação de cópia falhou: ${from}`);
  } catch (e) {
    await rm(to, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
  if (kind === 'dir') await rm(from, { recursive: true });
  else await unlink(from);
}

export class TrashStore {
  constructor(private ctx: Ctx) {}

  private get dir() {
    return join(this.ctx.hubDir, 'trash');
  }

  private async ensureDir() {
    await mkdir(this.ctx.hubDir, { recursive: true, mode: 0o700 });
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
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

    const items: TrashItem[] = [];
    try {
      for (const [i, from] of paths.entries()) {
        const st = await lstat(from);
        const kind: TrashItem['kind'] = st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'dir' : 'file';
        const to = join(itemsDir, `${i + 1}-${basename(from)}`);
        const item: TrashItem = { from, to, kind };
        if (kind === 'file') item.hash = await hashFile(from);
        else if (kind === 'dir') item.hash = await hashDir(from);
        await moveVerified(from, to, kind);
        items.push(item);
      }
      const manifest: TrashEntry = { entryId, op: safeOp, createdAt: this.ctx.now().toISOString(), items };
      await writeFileAtomic(join(entryDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 0o600);
    } catch (e) {
      for (const it of items.reverse()) await moveVerified(it.to, it.from, it.kind).catch(() => {});
      await rmdir(itemsDir).catch(() => {});
      await rmdir(entryDir).catch(() => {});
      throw e;
    }
    return { entryId, moved: items.map(({ from, to }) => ({ from, to })) };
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
        await moveVerified(it.to, it.from, it.kind);
        done.push(it);
      }
    } catch (e) {
      for (const it of done.reverse()) await moveVerified(it.from, it.to, it.kind).catch(() => {});
      throw e;
    }
    const entryDir = join(this.dir, entryId);
    await unlink(join(entryDir, 'manifest.json'));
    await rmdir(join(entryDir, 'items')).catch(() => {});
    await rmdir(entryDir);
    return entry.items.map(({ to, from }) => ({ from: to, to: from }));
  }

  /** The only recursive delete in the app. Needs the literal confirmation 'esvaziar'. */
  async empty(confirm: string): Promise<number> {
    if (confirm !== 'esvaziar') throw new Error("confirmação inválida: digite 'esvaziar'");
    let root: string;
    try {
      root = await realpath(this.dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw e;
    }
    let count = 0;
    for (const name of await readdir(root)) {
      const p = join(root, name);
      const real = await realpath(p);
      if (!real.startsWith(root + sep)) throw new Error(`fora da lixeira: ${p}`);
      // a symlink child is removed as a link, never followed
      if ((await lstat(p)).isSymbolicLink()) await unlink(p);
      else await rm(real, { recursive: true });
      count++;
    }
    return count;
  }
}
