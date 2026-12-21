import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createCtx, type Ctx } from '../../server/ctx.js';

export type FakeHomeSpec = Record<string, string | { link: string }>;

export async function makeFakeHome(
  spec: FakeHomeSpec,
): Promise<{ home: string; ctx: Ctx; cleanup(): Promise<void> }> {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'agent-hub-home-')));
  const expand = (p: string) => (p === '~' ? home : p.startsWith('~/') ? join(home, p.slice(2)) : join(home, p));
  for (const [key, value] of Object.entries(spec)) {
    const path = expand(key);
    await mkdir(dirname(path), { recursive: true });
    if (typeof value === 'string') await writeFile(path, value);
    else await symlink(expand(value.link), path);
  }
  return { home, ctx: createCtx(home), cleanup: () => rm(home, { recursive: true, force: true }) };
}
