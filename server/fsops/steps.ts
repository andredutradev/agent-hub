import { cp, lstat, mkdir, readdir, readFile, readlink, realpath, rename, rmdir, symlink, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Ctx } from '../ctx.js';
import { hashDir, hashFile, MAX_BYTES, MAX_FILES } from '../discovery/hash.js';
import type { Step } from '../ops/types.js';
import { PolicyError, type PathPolicy } from '../security/paths.js';
import { writeFileAtomic } from './atomic.js';
import type { JournalStore, StoredStep } from './journal.js';
import { CrossVolumeError, type TrashStore } from './trash.js';

export type ExecCode = 'STALE' | 'BUSY' | 'NOT_A_LINK' | 'UNDO_DIVERGED' | 'EXISTS' | 'STEP_FAILED';

export class ExecError extends Error {
  readonly code: ExecCode;
  readonly paths?: string[];
  /** Paths a failed step changed and could not put back (the rollback is incomplete). */
  readonly leftover?: string[];
  constructor(code: ExecCode, message: string, o: { paths?: string[]; cause?: unknown; leftover?: string[] } = {}) {
    super(message, o.cause === undefined ? undefined : { cause: o.cause });
    this.name = 'ExecError';
    this.code = code;
    if (o.paths) this.paths = o.paths;
    if (o.leftover) this.leftover = o.leftover;
  }
}

export type StepDeps = {
  policy: PathPolicy;
  trash: TrashStore;
  journal: JournalStore;
  journalId: string;
  /** Label of the trash entries this step creates (R10: the plan title). */
  opLabel: string;
};

export type StepResult = {
  /** Undo as plain steps (a writeFile undo carries the backup content). */
  undo: Step[];
  /** Undo as stored in the journal: a writeFile undo points to the backup instead of carrying content. */
  journalUndo: StoredStep[];
  after: Record<string, string>;
};

const lst = (p: string) => lstat(p).catch(() => null);

/** 'absent' | 'link:<readlink>' | 'file:<sha256>' | 'dir:<hashDir>' (never follows the last component). */
async function fp(p: string): Promise<string> {
  const st = await lst(p);
  if (!st) return 'absent';
  if (st.isSymbolicLink()) return `link:${await readlink(p)}`;
  if (st.isDirectory()) return `dir:${await hashDir(p)}`;
  if (st.isFile()) return `file:${await hashFile(p)}`;
  return 'other';
}

/** For `after`, computed once the disk already changed: a failure must not hide the change from rollback. */
async function fpAfter(p: string): Promise<string> {
  return fp(p).catch(() => 'unknown');
}

export async function fingerprint(paths: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const p of paths) out[p] = await fp(p);
  return out;
}

const isLink = async (p: string) => (await lst(p))?.isSymbolicLink() ?? false;

async function mustNotExist(p: string): Promise<void> {
  if (await lst(p)) throw new ExecError('EXISTS', `o destino já existe: ${p}`, { paths: [p] });
}

async function parentMustExist(p: string): Promise<void> {
  if (!(await lst(dirname(p)))?.isDirectory())
    throw new ExecError('STEP_FAILED', `a pasta de destino não existe: ${dirname(p)}`, { paths: [p] });
}

/** A path that may be a link: the link itself is checked and acted on (R3), otherwise its real path. */
async function linkOrWritable(policy: PathPolicy, p: string): Promise<string> {
  return (await isLink(p)) ? policy.assertLinkPath(p) : policy.assertWritable(p);
}

/**
 * R1 fallback: a path outside the write roots may still be a writable agent's instructions path (PathPolicy only
 * registers those). Only for OUTSIDE_ROOTS: a READ_ONLY (or any other) refusal is never bypassed.
 */
function instructionsFallback(policy: PathPolicy, p: string, e: unknown): string | null {
  return e instanceof PolicyError && e.code === 'OUTSIDE_ROOTS' ? policy.instructionsPath(p) : null;
}

/** What a trash step may move: a link itself (R3), a writable path, or a plain file at an agent's instructions path (R1). */
async function trashable(policy: PathPolicy, p: string): Promise<string> {
  if (await isLink(p)) return policy.assertLinkPath(p);
  try {
    return await policy.assertWritable(p);
  } catch (e) {
    const inst = instructionsFallback(policy, p, e);
    if (inst !== null && (await lst(inst))?.isFile()) return inst;
    throw e;
  }
}

/** Where restoreTrash may put a plain file back: a writable path, or a writable agent's instructions path (R1). */
async function restorableFile(policy: PathPolicy, p: string): Promise<void> {
  try {
    await policy.assertWritable(p);
  } catch (e) {
    if (instructionsFallback(policy, p, e) === null) throw e;
  }
}

/** Copy source: writable, or anything readable inside a known root (a plugin skill, for example). */
async function readableSource(policy: PathPolicy, from: string): Promise<string | null> {
  try {
    return await policy.assertWritable(from);
  } catch (e) {
    if (!(e instanceof PolicyError)) throw e;
    let real: string | null = null;
    try {
      real = await realpath(from);
    } catch {
      /* missing (yet) */
    }
    if (policy.isInsideKnownRoot(from) || (real !== null && policy.isInsideKnownRoot(real))) return real;
    throw e;
  }
}

/**
 * True when the tree under `dir` stays within MAX_FILES entries and MAX_BYTES (by lstat; links inside are counted,
 * never followed). Stops counting as soon as a limit is passed.
 */
async function withinCopyLimits(dir: string): Promise<boolean> {
  let files = 0;
  let bytes = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const d of await readdir(cur, { withFileTypes: true })) {
      const p = join(cur, d.name);
      if (d.isDirectory()) {
        stack.push(p);
        continue;
      }
      files++;
      if (d.isFile()) bytes += (await lstat(p)).size;
      if (files > MAX_FILES || bytes > MAX_BYTES) return false;
    }
  }
  return true;
}

/** Policy-only check of one step, with no side effects. Run for every step before any is applied. */
export async function validateStep(step: Step, policy: PathPolicy, trash: TrashStore): Promise<void> {
  switch (step.kind) {
    case 'mkdir':
    case 'rmdir':
      await policy.assertWritable(step.path, { emptyDir: true });
      return;
    case 'writeFile': {
      const real = await policy.assertWritable(step.path, { allowExternal: step.allowExternal });
      if (step.allowExternal) await externalMustExist(real, step.path);
      return;
    }
    case 'symlink':
    case 'unlink':
      // an earlier step may still move a folder away from the link path: only the location is checked here
      await policy.assertLinkPath(step.link, { skipKindCheck: true });
      return;
    case 'move':
      await anyOf(policy, step.from);
      await policy.assertWritable(step.to);
      return;
    case 'copyDir':
      await readableSource(policy, step.from);
      await policy.assertWritable(step.to);
      return;
    case 'trash':
      if (await lst(step.path)) await trashable(policy, step.path);
      else await anyOf(policy, step.path);
      return;
    case 'restoreTrash': {
      const entry = (await trash.list()).find((x) => x.entryId === step.entryId);
      if (!entry) throw new ExecError('STEP_FAILED', `entrada da lixeira não encontrada: ${step.entryId}`);
      for (const it of entry.items) {
        if (it.kind === 'link') await policy.assertLinkPath(it.from, { skipKindCheck: true });
        else if (it.kind === 'dir') await policy.assertWritable(it.from);
        else await restorableFile(policy, it.from);
      }
      return;
    }
  }
}

/** R13: through allowExternal only an existing regular file may be written, never a new one (no safe undo). */
async function externalMustExist(real: string, p: string): Promise<void> {
  if (!(await lst(real))?.isFile())
    throw new ExecError('STEP_FAILED', `fora das pastas conhecidas só é possível editar um arquivo que já existe: ${p}`, {
      paths: [p],
    });
}

/** Dry-pass check of a path that a link-aware step acts on: link path or writable path. */
async function anyOf(policy: PathPolicy, p: string): Promise<void> {
  if (await lst(p)) {
    await linkOrWritable(policy, p);
    return;
  }
  try {
    await policy.assertWritable(p);
  } catch (e) {
    // not there yet (an earlier step creates it): a link location is fine too
    await policy.assertLinkPath(p, { skipKindCheck: true }).catch(() => {
      throw e;
    });
  }
}

function renameOrCrossVolume(from: string, to: string): Promise<void> {
  return rename(from, to).catch((e: NodeJS.ErrnoException) => {
    throw e.code === 'EXDEV' ? new CrossVolumeError() : e;
  });
}

const same = (s: Step): StepResult['journalUndo'] => [s as StoredStep];

async function trashPath(p: string, deps: StepDeps): Promise<StepResult> {
  const target = await trashable(deps.policy, p);
  if (!(await lst(target))) throw new ExecError('STEP_FAILED', `não existe: ${p}`, { paths: [p] });
  const { entryId } = await deps.trash.put([target], deps.opLabel);
  const undo: Step = { kind: 'restoreTrash', entryId };
  return { undo: [undo], journalUndo: same(undo), after: { [target]: 'absent' } };
}

/**
 * Applies one step. Every kind asks the PathPolicy first. Never deletes: removal is trash, unlink of a link
 * itself, or rmdir of an empty folder.
 */
export async function applyStep(
  step: Step,
  _ctx: Ctx,
  deps: StepDeps,
  o: { allowDangling?: boolean } = {},
): Promise<StepResult> {
  const { policy } = deps;
  switch (step.kind) {
    case 'mkdir': {
      const real = await policy.assertWritable(step.path, { emptyDir: true });
      await mustNotExist(real);
      await parentMustExist(real);
      await mkdir(real);
      const undo: Step = { kind: 'rmdir', path: real };
      return { undo: [undo], journalUndo: same(undo), after: { [real]: await fpAfter(real) } };
    }
    case 'rmdir': {
      const real = await policy.assertWritable(step.path, { emptyDir: true });
      const st = await lst(real);
      if (!st?.isDirectory()) throw new ExecError('STEP_FAILED', `não é uma pasta: ${step.path}`, { paths: [step.path] });
      try {
        await rmdir(real); // never recursive
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw e;
        const inside = (await readdir(real)).slice(0, 3).join(', ');
        throw new ExecError('STEP_FAILED', `a pasta tem outros arquivos (${inside}) e não foi removida: ${step.path}`, { paths: [step.path] });
      }
      const undo: Step = { kind: 'mkdir', path: real };
      return { undo: [undo], journalUndo: same(undo), after: { [real]: 'absent' } };
    }
    case 'symlink': {
      const link = await policy.assertLinkPath(step.link);
      await mustNotExist(link);
      if (!o.allowDangling) {
        try {
          await realpath(resolve(dirname(link), step.target));
        } catch {
          throw new ExecError('STEP_FAILED', `o alvo do link não existe: ${step.target}`, { paths: [step.target] });
        }
      }
      await symlink(step.target, link);
      const undo: Step = { kind: 'unlink', link };
      return { undo: [undo], journalUndo: same(undo), after: { [link]: `link:${step.target}` } };
    }
    case 'unlink': {
      const st = await lst(step.link);
      if (!st?.isSymbolicLink()) throw new ExecError('NOT_A_LINK', `não é um link: ${step.link}`, { paths: [step.link] });
      const link = await policy.assertLinkPath(step.link);
      const target = await readlink(link);
      await unlink(link); // the link only, never its target
      const undo: Step = { kind: 'symlink', link, target };
      return { undo: [undo], journalUndo: same(undo), after: { [link]: 'absent' } };
    }
    case 'move': {
      const from = await linkOrWritable(policy, step.from);
      const to = await policy.assertWritable(step.to);
      if (!(await lst(from))) throw new ExecError('STEP_FAILED', `não existe: ${step.from}`, { paths: [step.from] });
      await mustNotExist(to);
      await renameOrCrossVolume(from, to);
      const undo: Step = { kind: 'move', from: to, to: from };
      return { undo: [undo], journalUndo: same(undo), after: { [from]: 'absent', [to]: await fpAfter(to) } };
    }
    case 'copyDir': {
      const src = await readableSource(policy, step.from);
      const to = await policy.assertWritable(step.to);
      if (!src || !(await lstat(src)).isDirectory())
        throw new ExecError('STEP_FAILED', `a origem não é uma pasta: ${step.from}`, { paths: [step.from] });
      await mustNotExist(to);
      await parentMustExist(to);
      // a link may lead to any folder (a repository, node_modules): cap what gets copied through it
      if ((await isLink(step.from)) && !(await withinCopyLimits(src))) {
        throw new ExecError(
          'STEP_FAILED',
          `a origem é grande demais para copiar pelo painel (mais de ${MAX_FILES} arquivos ou ${MAX_BYTES / (1024 * 1024)} MB): ${step.from}`,
          { paths: [step.from] },
        );
      }
      try {
        await cp(src, to, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
      } catch (e) {
        // a partial copy goes to the trash, so the disk is as before
        if (await lst(to)) {
          try {
            await deps.trash.put([to], deps.opLabel);
          } catch (ce) {
            throw new ExecError(
              'STEP_FAILED',
              `${(e as Error).message}; cópia parcial não removida (${(ce as Error).message}): ${to}`,
              { paths: [to], leftover: [to], cause: e },
            );
          }
        }
        throw e;
      }
      const undo: Step = { kind: 'trash', path: to };
      return { undo: [undo], journalUndo: same(undo), after: { [to]: await fpAfter(to) } };
    }
    case 'trash':
      return trashPath(step.path, deps);
    case 'writeFile': {
      const real = await policy.assertWritable(step.path, { allowExternal: step.allowExternal });
      if (step.allowExternal) await externalMustExist(real, step.path);
      const st = await lst(real);
      if (st && !st.isFile()) throw new ExecError('STEP_FAILED', `não é um arquivo: ${step.path}`, { paths: [step.path] });
      const ext = step.allowExternal ? { allowExternal: true } : {};
      let undo: Step;
      let journalUndo: StoredStep;
      if (st) {
        const backupPath = await deps.journal.backup(deps.journalId, real);
        undo = { kind: 'writeFile', path: step.path, content: await readFile(backupPath, 'utf8'), ...ext };
        journalUndo = { kind: 'writeFile', path: step.path, backupPath, ...ext };
      } else {
        await parentMustExist(real);
        undo = { kind: 'trash', path: real }; // R4
        journalUndo = undo;
      }
      await writeFileAtomic(real, step.backupPath === undefined ? step.content : await readFile(step.backupPath));
      const after: Record<string, string> = { [real]: await fpAfter(real) };
      if (step.path !== real) after[step.path] = await fpAfter(step.path);
      return { undo: [undo], journalUndo: [journalUndo], after };
    }
    case 'restoreTrash': {
      const restored = await deps.trash.restore(step.entryId);
      const after: Record<string, string> = {};
      const undo: Step[] = [];
      for (const { to } of restored) {
        after[to] = await fpAfter(to);
        undo.push({ kind: 'trash', path: to });
      }
      return { undo, journalUndo: undo as StoredStep[], after };
    }
  }
}

/**
 * Applies a journaled undo step. A writeFile undo that points to a backup is restored byte for byte; a link is
 * recreated even if its target is gone (it was like that before).
 */
export async function revertStep(u: Step | StoredStep, ctx: Ctx, deps: StepDeps): Promise<void> {
  if (u.kind === 'writeFile' && 'backupPath' in u && u.backupPath !== undefined) {
    const real = await deps.policy.assertWritable(u.path, { allowExternal: u.allowExternal });
    await writeFileAtomic(real, await readFile(u.backupPath));
    return;
  }
  if (u.kind === 'writeFile' && !('content' in u)) throw new Error('passo de desfazer sem conteúdo');
  await applyStep(u as Step, ctx, deps, { allowDangling: true });
}
