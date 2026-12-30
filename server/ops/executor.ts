import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve, sep } from 'node:path';
import type { Ctx } from '../ctx.js';
import { JournalStore, type StoredStep } from '../fsops/journal.js';
import {
  applyStep,
  ExecError,
  fingerprint,
  revertStep,
  validateStep,
  type StepDeps,
  type StepResult,
} from '../fsops/steps.js';
import { CrossVolumeError, TrashStore } from '../fsops/trash.js';
import { PathPolicy, PolicyError } from '../security/paths.js';
import { defaultRunner, verifyCodexSkill, type Runner, type VerifyResult } from './codexVerify.js';
import type { Plan, Step } from './types.js';

export { ExecError, fingerprint } from '../fsops/steps.js';

/** One app-wide lock: a second execute while one runs is refused at once. */
let busy = false;

/**
 * Runs `fn` holding the app-wide lock; BUSY at once if it is taken. Used by execute and by anything that must not
 * run during one (R19: emptying the trash while a failing execute may still restore from it).
 */
export async function withExecLock<T>(fn: () => Promise<T>): Promise<T> {
  if (busy) throw new ExecError('BUSY', 'outra operação está em andamento');
  busy = true;
  try {
    return await fn();
  } finally {
    busy = false;
  }
}

async function staleKeys(expected: Record<string, string>): Promise<string[]> {
  const now = await fingerprint(Object.keys(expected));
  return Object.keys(expected).filter((k) => now[k] !== expected[k]);
}

function passThrough(e: unknown): unknown {
  if (e instanceof ExecError || e instanceof PolicyError || e instanceof CrossVolumeError) return e;
  return new ExecError('STEP_FAILED', (e as Error)?.message ?? String(e), { cause: e });
}

const refuseOtherHome: Runner = async () => {
  throw new Error('codex só é consultado quando a home é a real');
};

/** `warning`: the change is on disk, but something after it failed (e.g. the journal could not be marked done). */
export type ExecResult = { journalId: string; status: 'done'; verify?: Record<string, VerifyResult>; warning?: string };

export class Executor {
  private readonly trash: TrashStore;
  private readonly journal: JournalStore;
  private readonly policy: () => PathPolicy;
  private readonly verifyRunner: Runner;
  private readonly codexBins: readonly string[] | undefined;

  constructor(
    private readonly ctx: Ctx,
    deps: {
      trash?: TrashStore;
      journal?: JournalStore;
      policy?: () => PathPolicy;
      verifyRunner?: Runner;
      codexBins?: readonly string[];
    } = {},
  ) {
    this.trash = deps.trash ?? new TrashStore(ctx);
    this.journal = deps.journal ?? new JournalStore(ctx);
    this.policy = deps.policy ?? (() => new PathPolicy(ctx));
    // R18: the real codex reads the real ~/.codex; on any other home (tests, AGENT_HUB_HOME) it would answer
    // about the wrong files, so without an injected runner verification is 'unavailable' there.
    this.verifyRunner =
      deps.verifyRunner ?? (resolve(ctx.home) === resolve(homedir()) ? defaultRunner : refuseOtherHome);
    this.codexBins = deps.codexBins;
  }

  /** Runs the plan; once it is done (and the lock released), asks Codex whether it sees what the plan changed. */
  async execute(plan: Plan): Promise<ExecResult> {
    const { journalId, warning } = await this.run(plan);
    const res: ExecResult = { journalId, status: 'done' };
    if (warning !== undefined) res.warning = warning;
    if (plan.codexVerify?.length) res.verify = await this.verify(plan.codexVerify);
    return res;
  }

  /** One Codex run per execution, shared by all checks; a failed check is 'unavailable', never an error. */
  private async verify(items: NonNullable<Plan['codexVerify']>): Promise<Record<string, VerifyResult>> {
    let output: Promise<string> | undefined;
    const once: Runner = (bin, args) => (output ??= this.verifyRunner(bin, args));
    const out: Record<string, VerifyResult> = {};
    for (const v of items) {
      out[v.skillMd] = await verifyCodexSkill(v.skillMd, v.expectVisible, once, { bins: this.codexBins }).catch(
        () => 'unavailable' as const,
      );
    }
    return out;
  }

  private run(plan: Plan): Promise<{ journalId: string; warning?: string }> {
    return withExecLock(async () => {
      const stale = await staleKeys(plan.fingerprint);
      if (stale.length) throw new ExecError('STALE', 'o disco mudou desde a prévia; recarregue', { paths: stale });

      const policy = this.policy();
      for (const step of plan.steps) await validateStep(step, policy, this.trash);

      const journalId = await this.journal.begin(plan);
      const deps: StepDeps = { policy, trash: this.trash, journal: this.journal, journalId, opLabel: plan.title };
      const applied: StepResult[] = [];
      try {
        for (const step of plan.steps) {
          const r = await applyStep(step, this.ctx, deps);
          applied.push(r);
          await this.journal.record(journalId, { step, undo: r.journalUndo, after: r.after });
        }
      } catch (e) {
        const failures: string[] = [];
        for (const r of applied.reverse()) {
          for (const u of r.journalUndo) {
            try {
              await revertStep(u, this.ctx, deps);
            } catch (re) {
              failures.push(`${u.kind}: ${(re as Error).message}`);
            }
          }
        }
        if (e instanceof ExecError && e.leftover) failures.push(`passo com falha deixou: ${e.leftover.join(', ')}`);
        const msg = (e as Error)?.message ?? String(e);
        await this.journal
          .finish(
            journalId,
            failures.length ? 'failed' : 'rolled-back',
            failures.length ? `${msg}; falha ao reverter: ${failures.join('; ')}` : msg,
          )
          .catch(() => {});
        throw passThrough(e);
      }
      // every step is on disk: a journal that cannot be marked done must not turn that into an error (the
      // panel would say "not done" about a change that happened). Warn, and log the detail to the terminal.
      try {
        await this.journal.finish(journalId, 'done');
      } catch (e) {
        console.error(`Agent Hub: operação ${journalId} concluída, mas o histórico não foi atualizado: ${(e as Error)?.message ?? e}`);
        return {
          journalId,
          warning: 'Concluído, mas o histórico não registrou o fim da operação; desfazer pelo painel pode não estar disponível',
        };
      }
      return { journalId };
    });
  }

  /** Plan that undoes a finished operation; refused when the disk no longer matches what it left. */
  async planUndo(journalId: string): Promise<Plan> {
    const j = await this.journal.get(journalId);
    if (j.status !== 'done') throw new Error(`só é possível desfazer uma operação concluída (status: ${j.status})`);

    // Expected state = last `after` seen per path. A folder whose contents a later step changed (mkdir X then
    // writeFile X/SKILL.md) is not compared itself: the later entry covers what is inside it.
    const expected: Record<string, string> = {};
    j.entries.forEach((entry, i) => {
      for (const [k, v] of Object.entries(entry.after)) {
        const changedLater = j.entries
          .slice(i + 1)
          .some((later) => Object.keys(later.after).some((l) => l.startsWith(k + sep)));
        // this step moved/removed/replaced k: what an earlier step left inside it is no longer where it was
        for (const e of Object.keys(expected)) if (e.startsWith(k + sep)) delete expected[e];
        if (changedLater) delete expected[k];
        else expected[k] = v;
      }
    });
    const diverged = await staleKeys(expected);
    if (diverged.length)
      throw new ExecError('UNDO_DIVERGED', 'o disco mudou desde esta operação', { paths: diverged });

    const steps: Step[] = [];
    for (const entry of [...j.entries].reverse()) {
      for (const u of entry.undo) steps.push(await materialize(u));
    }
    return { id: randomUUID(), title: `Desfazer: ${j.title}`, requests: [], steps, warnings: [], fingerprint: expected };
  }
}

async function materialize(u: StoredStep): Promise<Step> {
  if (u.kind !== 'writeFile') return u;
  if ('backupPath' in u) {
    const s: Step = { kind: 'writeFile', path: u.path, content: await readFile(u.backupPath, 'utf8'), backupPath: u.backupPath };
    if (u.allowExternal) s.allowExternal = true;
    return s;
  }
  throw new Error(`passo de desfazer sem cópia de segurança: ${u.path}`);
}
