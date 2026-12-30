import { execFile } from 'node:child_process';
import { access, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { SkillCopy } from '../discovery/types.js';

/** Opens these absolute paths (a skill folder and its SKILL.md) in the person's editor. */
export type Opener = (paths: string[]) => Promise<void>;

/** VS Code by bundle id: fixed binary and arguments, no shell; the paths are absolute, so none reads as an option. */
export const openInVsCode: Opener = (paths) =>
  new Promise((resolve, reject) => {
    execFile('/usr/bin/open', ['-b', 'com.microsoft.VSCode', ...paths], { timeout: 15_000 }, (err) => (err ? reject(err) : resolve()));
  });

/** What to open for a copy: the real folder (links followed) and its SKILL.md. Null when the link is broken. */
export async function editorPaths(copy: SkillCopy): Promise<string[] | null> {
  if (copy.realPath === null) return null;
  const folder = await realpath(copy.realPath).catch(() => null);
  if (folder === null) return null;
  const main = join(folder, 'SKILL.md');
  return access(main).then(
    () => [folder, main],
    () => [folder],
  );
}
