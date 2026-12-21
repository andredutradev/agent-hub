import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, readlink } from 'node:fs/promises';
import { join } from 'node:path';

export const MAX_FILES = 2000;
export const MAX_BYTES = 5 * 1024 * 1024;

export async function hashFile(p: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(p)) h.update(chunk as Buffer);
  return h.digest('hex');
}

type Entry = { rel: string; kind: 'file' | 'link'; abs: string };

/** Deterministic hash of a directory tree. Links inside are hashed by their target string, never followed. */
export async function hashDir(root: string): Promise<string | 'too-large'> {
  const entries: Entry[] = [];
  let bytes = 0;

  async function walk(dir: string, rel: string): Promise<boolean> {
    for (const d of await readdir(dir, { withFileTypes: true })) {
      const abs = join(dir, d.name);
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isSymbolicLink()) {
        entries.push({ rel: r, kind: 'link', abs });
      } else if (d.isDirectory()) {
        if (!(await walk(abs, r))) return false;
        continue;
      } else if (d.isFile()) {
        bytes += (await lstat(abs)).size;
        entries.push({ rel: r, kind: 'file', abs });
      } else continue;
      if (entries.length > MAX_FILES || bytes > MAX_BYTES) return false;
    }
    return true;
  }

  if (!(await walk(root, ''))) return 'too-large';
  entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const h = createHash('sha256');
  for (const e of entries) {
    const content = e.kind === 'link' ? createHash('sha256').update(await readlink(e.abs)).digest('hex') : await hashFile(e.abs);
    h.update(`${e.kind}\0${e.rel}\0${content}\n`);
  }
  return h.digest('hex');
}
