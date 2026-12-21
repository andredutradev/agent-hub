import { randomBytes } from 'node:crypto';
import { open, rename, stat, unlink } from 'node:fs/promises';

/** Writes `content` to `p` via tmp file + fsync + rename. Keeps the mode of an existing file. */
export async function writeFileAtomic(p: string, content: string | Uint8Array, mode?: number): Promise<void> {
  let finalMode = mode ?? 0o644;
  try {
    finalMode = (await stat(p)).mode & 0o7777;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const tmp = `${p}.agent-hub-tmp-${randomBytes(6).toString('hex')}`;
  const fh = await open(tmp, 'wx', finalMode);
  try {
    await fh.writeFile(content);
    await fh.chmod(finalMode);
    await fh.sync();
    await fh.close();
    await rename(tmp, p);
  } catch (e) {
    await fh.close().catch(() => {});
    await unlink(tmp).catch(() => {});
    throw e;
  }
}
