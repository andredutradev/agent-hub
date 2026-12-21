import { execFile } from 'node:child_process';
import { access, constants } from 'node:fs/promises';

export type VerifyResult = 'ok' | 'mismatch' | 'unavailable';
export type Runner = (bin: string, args: string[]) => Promise<string>;

/** Where the codex binary may live. Fixed: never taken from PATH, config or user input. */
export const CODEX_BINS: readonly string[] = ['/opt/homebrew/bin/codex', '/usr/local/bin/codex'];
/** The only arguments ever passed: no user input goes into the command line. */
const ARGS: readonly string[] = ['debug', 'prompt-input'];

/** The app's only external command (besides `open` at startup, R7): no shell, bounded time and output. */
export const defaultRunner: Runner = (bin, args) =>
  new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: 60000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) =>
      err ? reject(err) : resolve(stdout),
    );
  });

export async function findCodex(bins: readonly string[] = CODEX_BINS): Promise<string | null> {
  for (const b of bins) {
    try {
      await access(b, constants.X_OK);
      return b;
    } catch {
      /* next */
    }
  }
  return null;
}

const fold = (s: string) => s.normalize('NFC').toLowerCase();

/**
 * Asks Codex what it puts in the prompt and checks whether `skillMd` is there (`expectVisible`) or not.
 * Missing binary or any failure → 'unavailable'; never throws.
 */
export async function verifyCodexSkill(
  skillMd: string,
  expectVisible: boolean,
  run: Runner = defaultRunner,
  o: { bins?: readonly string[] } = {},
): Promise<VerifyResult> {
  try {
    const bin = await findCodex(o.bins);
    if (!bin) return 'unavailable';
    const stdout = await run(bin, [...ARGS]);
    return fold(stdout).includes(fold(skillMd)) === expectVisible ? 'ok' : 'mismatch';
  } catch {
    return 'unavailable';
  }
}
