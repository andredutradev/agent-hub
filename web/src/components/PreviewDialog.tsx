import {
  ArrowRight,
  ChevronRight,
  CircleAlert,
  Copy,
  FilePen,
  FolderInput,
  FolderMinus,
  FolderPlus,
  Link2,
  LoaderCircle,
  RotateCcw,
  ShieldCheck,
  Trash2,
  TriangleAlert,
  Undo2,
  Unlink,
  type LucideIcon,
} from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ApiError, get, post } from '../api';
import {
  describeRequest,
  errorCopy,
  groupSteps,
  tildePath,
  verifyLines,
  withConfirmExternal,
  type ErrorCopy,
  type ExecResult,
  type StepGroupId,
} from '../preview';
import type { Inventory, OpRequest, Plan, Step } from '../types';
import { useToast } from './Toast';
import { plural } from './ui';

// ---------- provider: one dialog for the whole page ----------

/** What to preview: requests to plan, or the undo of a finished operation (its journal id). */
export type PreviewSource = { requests: OpRequest[] } | { undoOf: string };
type OpenOpts = { onDone?: (r: ExecResult) => void };
type Meta = { home: string | null; agentNames: Record<string, string> };

type PreviewApi = { open: (source: PreviewSource, opts?: OpenOpts) => void; setMeta: (inv: Inventory) => void };
const PreviewContext = createContext<PreviewApi>({ open: () => {}, setMeta: () => {} });

/**
 * `const preview = usePreview(); preview.open({ requests: [...] })`. Every write in the UI goes through here:
 * plan → preview → confirm → execute → toast with "Desfazer" → undo preview.
 */
export const usePreview = () => useContext(PreviewContext);

const metaOf = (inv: Inventory): Meta => ({ home: inv.home, agentNames: Object.fromEntries(inv.agents.map((a) => [a.id, a.name])) });

export function PreviewProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<{ key: number; source: PreviewSource; opts: OpenOpts } | null>(null);
  const [meta, setMetaState] = useState<Meta | null>(null);
  const seq = useRef(0);

  const open = useCallback((source: PreviewSource, opts: OpenOpts = {}) => {
    seq.current += 1;
    setCurrent({ key: seq.current, source, opts });
  }, []);
  const setMeta = useCallback((inv: Inventory) => {
    setMetaState((m) => {
      const next = metaOf(inv);
      return m && m.home === next.home && JSON.stringify(m.agentNames) === JSON.stringify(next.agentNames) ? m : next;
    });
  }, []);

  // the home comes from the server only; a screen that did not load the inventory yet gets it here
  useEffect(() => {
    if (!current || meta) return;
    let alive = true;
    get<Inventory>('/api/inventory').then(
      (inv) => alive && setMetaState(metaOf(inv)),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [current, meta]);

  const api = useMemo(() => ({ open, setMeta }), [open, setMeta]);
  return (
    <PreviewContext.Provider value={api}>
      {children}
      {current && (
        <PreviewDialog
          key={current.key}
          {...('requests' in current.source ? { requests: current.source.requests } : { undoOf: current.source.undoOf })}
          home={meta?.home ?? null}
          agentNames={meta?.agentNames ?? {}}
          onDone={current.opts.onDone}
          // only this dialog's own close: a newer preview opened meanwhile stays open
          onClose={() => setCurrent((c) => (c?.key === current.key ? null : c))}
        />
      )}
    </PreviewContext.Provider>
  );
}

// ---------- the dialog ----------

type Phase = 'planning' | 'ready' | 'executing' | 'error';

const STEP_ICON: Record<StepGroupId, LucideIcon> = {
  create: FolderPlus,
  link: Link2,
  unlink: Unlink,
  move: FolderInput,
  copy: Copy,
  write: FilePen,
  trash: Trash2,
  restore: Undo2,
  rmdir: FolderMinus,
};

const asApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError(0, 'UNKNOWN', (e as Error)?.message ?? String(e)));

const isRequest = (v: unknown): v is OpRequest => typeof v === 'object' && v !== null && typeof (v as { op?: unknown }).op === 'string';

export type PreviewDialogProps = {
  /** requests to plan (POST /api/plan) */
  requests?: OpRequest[];
  /** or: the journal id of an operation to undo (POST /api/journal/:id/undo-plan) */
  undoOf?: string;
  home: string | null;
  agentNames?: Record<string, string>;
  onDone?: ((r: ExecResult) => void) | undefined;
  onClose: () => void;
};

/**
 * A modal that shows exactly what will change before anything touches disk. Focus stays inside; Esc closes
 * unless executing; Cancel has the initial focus; Confirm works only on a ready plan.
 */
export function PreviewDialog({ requests, undoOf, home, agentNames = {}, onDone, onClose }: PreviewDialogProps) {
  const toast = useToast();
  const preview = usePreview();
  const ref = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<Element | null>(null);

  const [reqs, setReqs] = useState<OpRequest[] | undefined>(requests);
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<Phase>('planning');
  const [plan, setPlan] = useState<Plan>();
  const [error, setError] = useState<{ err: ApiError; copy: ErrorCopy }>();
  // R23/I1: one execute at a time, results ignored once this dialog is gone, and the modal kept open while executing
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [confirmExternal, setConfirmExternal] = useState(false);

  // open as a modal; give the focus back where it was when closing
  useEffect(() => {
    returnFocus.current = document.activeElement;
    const d = ref.current;
    if (d && !d.open) d.showModal();
    cancelRef.current?.focus();
    return () => {
      const el = returnFocus.current;
      if (el instanceof HTMLElement && el.isConnected) el.focus();
    };
  }, []);

  // plan (again when the requests change or on "Recarregar prévia")
  useEffect(() => {
    let alive = true;
    setPhase('planning');
    setError(undefined);
    setPlan(undefined);
    const load =
      undoOf !== undefined ? post<Plan>(`/api/journal/${encodeURIComponent(undoOf)}/undo-plan`, {}) : post<Plan>('/api/plan', { requests: reqs });
    load.then(
      (p) => {
        if (!alive) return;
        setPlan(p);
        setPhase('ready');
      },
      (e: unknown) => {
        if (!alive) return;
        const err = asApiError(e);
        setError({ err, copy: errorCopy(err, 'plan')! });
        setPhase('error');
      },
    );
    return () => {
      alive = false;
    };
  }, [reqs, undoOf, attempt]);

  const executing = phase === 'executing';
  const close = useCallback(() => {
    if (!executing) onClose();
  }, [executing, onClose]);

  const replan = () => setAttempt((n) => n + 1);

  const confirm = async () => {
    if (!plan || phase !== 'ready' || inFlight.current) return;
    inFlight.current = true;
    setPhase('executing');
    try {
      const res = await post<ExecResult>('/api/execute', { planId: plan.id });
      if (!mounted.current) return;
      const lines = verifyLines(res.verify, plan.codexVerify);
      const details = [...(res.warning ? [res.warning] : []), ...lines.map((l) => l.text)];
      toast({
        kind: res.warning || lines.some((l) => l.tone === 'warn') ? 'warn' : 'success',
        title: `${plan.title} — concluído`,
        ...(details.length ? { detail: details.join(' · ') } : {}),
        action: { label: 'Desfazer', onClick: () => preview.open({ undoOf: res.journalId }) },
      });
      onDone?.(res);
      onClose();
    } catch (e) {
      if (!mounted.current) return;
      const err = asApiError(e);
      const copy = errorCopy(err, 'execute');
      // stale, busy, expired, undo diverged, or outcome unknown (network): stays here, the plan was used up
      if (copy) {
        setError({ err, copy });
        setPhase('error');
        return;
      }
      // the operation ran and failed (rolled back, or failed while rolling back): the server says what happened
      toast({ kind: 'error', title: `${plan.title} — não concluído`, detail: err.message });
      onClose();
    } finally {
      inFlight.current = false;
    }
  };

  // keep Tab inside the dialog (showModal already makes the page inert; this also skips the browser chrome)
  const onKeyDown = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.key !== 'Tab') return;
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('button, input, summary, select, textarea, [tabindex]:not([tabindex="-1"])') ?? [])].filter(
      (el) => !(el as HTMLButtonElement).disabled && el.offsetParent !== null,
    );
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const groups = plan ? groupSteps(plan.steps) : [];
  const titleId = 'preview-title';
  const heading = plan ? plan.title : undoOf !== undefined ? 'Desfazer operação' : 'Prévia da operação';
  const suggest = error && error.err.status === 422 && isRequest(error.err.suggest) ? error.err.suggest : undefined;
  const needsExternal = error?.err.code === 'EXTERNAL_NEEDS_CONFIRM' && reqs !== undefined;
  const canConfirm = phase === 'ready' && plan !== undefined && plan.steps.length > 0;

  return (
    <dialog
      ref={ref}
      className="preview-dialog m-auto flex max-h-[min(42rem,calc(100dvh-3rem))] w-[min(40rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-line-strong bg-surface p-0 text-fg shadow-pop"
      aria-labelledby={titleId}
      aria-describedby="preview-desc"
      aria-busy={phase === 'planning' || executing}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      // the browser may close a modal without a cancel event (CloseWatcher, e.g. a second Esc): never while
      // executing (open it again), otherwise tell the provider so React and the DOM agree
      onClose={() => {
        if (inFlight.current) ref.current?.showModal();
        else onClose();
      }}
      onKeyDown={onKeyDown}
    >
      <header className="border-b border-line px-5 pt-4 pb-3.5">
        <h2 id={titleId} className="text-lg font-semibold tracking-[-0.015em] text-fg [overflow-wrap:anywhere]">
          {heading}
        </h2>
        <p id="preview-desc" className="mt-1 text-xs text-fg-2">
          {phase === 'planning'
            ? 'Calculando o que vai mudar…'
            : plan
              ? plan.steps.length === 0
                ? 'Nada a mudar no disco.'
                : `${plural(plan.steps.length, 'passo', 'passos')}. Nada muda no disco até você confirmar.`
              : 'A prévia não pôde ser montada.'}
        </p>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {phase === 'planning' && <PlanSkeleton />}

        {error && (
          <ErrorBlock error={error.err} title={error.copy.title} home={home}>
            {error.copy.retry && (
              <button type="button" className="btn btn-outline mt-3" onClick={replan}>
                <RotateCcw size={13} aria-hidden />
                {error.copy.retry}
              </button>
            )}
            {suggest && (
              <button type="button" className="btn btn-outline mt-3" onClick={() => setReqs([suggest])}>
                {describeRequest(suggest, agentNames)}
                <ArrowRight size={13} aria-hidden />
              </button>
            )}
            {needsExternal && (
              <label className="mt-3 flex items-center gap-2 text-sm text-fg">
                <input
                  type="checkbox"
                  className="size-3.5 accent-[var(--primary)]"
                  checked={confirmExternal}
                  onChange={(e) => {
                    setConfirmExternal(e.target.checked);
                    if (e.target.checked) setReqs(withConfirmExternal(reqs));
                  }}
                />
                Editar no repositório
              </label>
            )}
          </ErrorBlock>
        )}

        {plan && (
          <>
            {plan.warnings.length > 0 && (
              <div className="warn-block mb-4 rounded-lg px-3.5 py-3" role="note" aria-label="Avisos">
                <p className="flex items-center gap-1.5 text-sm font-semibold text-warn">
                  <TriangleAlert size={14} aria-hidden />
                  {plan.warnings.length === 1 ? 'Atenção' : `${plan.warnings.length} avisos`}
                </p>
                <ul className="mt-1.5 flex flex-col gap-1 text-sm text-fg">
                  {plan.warnings.map((w) => (
                    <li key={w} className="[overflow-wrap:anywhere]">
                      {w}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <ol className="flex flex-col gap-4" aria-label="Passos">
              {groups.map((g) => {
                const Icon = STEP_ICON[g.id];
                return (
                  <li key={g.id}>
                    <h3 className={`step-group step-${g.id} flex items-center gap-1.5 text-xs font-semibold`}>
                      <Icon size={13} strokeWidth={2.2} aria-hidden />
                      {g.label}
                      <span className="num rounded-sm bg-surface-2 px-1 text-2xs font-medium text-fg-2">{g.steps.length}</span>
                    </h3>
                    <ul className="mt-1.5 flex flex-col overflow-hidden rounded-lg border border-line">
                      {g.steps.map((s, i) => (
                        <li key={i} className="border-line px-3 py-2 not-first:border-t">
                          <StepLine step={s} home={home} />
                        </li>
                      ))}
                    </ul>
                  </li>
                );
              })}
            </ol>
            {plan.codexVerify && plan.codexVerify.length > 0 && (
              <p className="mt-4 flex items-center gap-1.5 text-xs text-fg-3">
                <ShieldCheck size={13} aria-hidden />
                Depois de gravar, o Agent Hub confere no Codex se a mudança valeu.
              </p>
            )}
          </>
        )}
      </div>

      <footer className="flex items-center justify-end gap-2 border-t border-line bg-surface-2/50 px-5 py-3">
        {executing && (
          <span className="mr-auto inline-flex items-center gap-1.5 text-xs text-fg-2" role="status">
            <LoaderCircle size={13} className="animate-spin" aria-hidden />
            Aplicando…
          </span>
        )}
        <button ref={cancelRef} type="button" className="btn btn-ghost" onClick={close} disabled={executing}>
          Cancelar
        </button>
        <button type="button" className="btn btn-primary" onClick={confirm} disabled={!canConfirm}>
          {undoOf !== undefined ? 'Confirmar desfazer' : 'Confirmar'}
        </button>
      </footer>
    </dialog>
  );
}

function ErrorBlock({ error, title, home, children }: { error: ApiError; title: string; home: string | null; children?: ReactNode }) {
  return (
    <div className="mb-4 flex items-start gap-2.5 rounded-lg border border-line bg-surface-2 px-3.5 py-3" role="alert">
      <CircleAlert size={15} className="mt-0.5 shrink-0 text-danger" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-fg">{title}</p>
        <p className="mt-0.5 text-sm text-fg-2 [overflow-wrap:anywhere]">{error.message}</p>
        {error.paths && error.paths.length > 0 && (
          <ul className="mt-1.5 font-mono text-xs text-fg-3">
            {error.paths.slice(0, 5).map((p) => (
              <li key={p} className="[overflow-wrap:anywhere]">
                {tildePath(p, home)}
              </li>
            ))}
          </ul>
        )}
        {children}
      </div>
    </div>
  );
}

function P({ path, home }: { path: string; home: string | null }) {
  return <span className="font-mono text-xs text-fg [overflow-wrap:anywhere]">{tildePath(path, home)}</span>;
}

function Arrow() {
  return <ChevronRight size={12} className="mx-1 inline align-[-2px] text-fg-3" aria-label="para" />;
}

function StepLine({ step, home }: { step: Step; home: string | null }) {
  switch (step.kind) {
    case 'symlink':
      return (
        <p>
          <P path={step.link} home={home} />
          <Arrow />
          <P path={step.target} home={home} />
        </p>
      );
    case 'unlink':
      return (
        <p>
          <P path={step.link} home={home} />
          <span className="ml-2 text-2xs text-fg-3">só o link; a pasta de destino fica</span>
        </p>
      );
    case 'move':
    case 'copyDir':
      return (
        <p>
          <P path={step.from} home={home} />
          <Arrow />
          <P path={step.to} home={home} />
        </p>
      );
    case 'writeFile':
      return (
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-sm">
            <ChevronRight size={12} className="shrink-0 text-fg-3 transition-transform group-open:rotate-90" aria-hidden />
            <P path={step.path} home={home} />
            <span className="ml-auto shrink-0 text-2xs text-fg-3">ver conteúdo</span>
          </summary>
          <pre className="mt-2 max-h-56 overflow-auto rounded-md bg-bg p-2.5 font-mono text-2xs leading-relaxed text-fg-2">{step.content}</pre>
        </details>
      );
    case 'restoreTrash':
      return (
        <p className="text-sm text-fg">
          Item da Lixeira <span className="font-mono text-xs">{step.entryId}</span> volta para onde estava
        </p>
      );
    case 'mkdir':
    case 'rmdir':
    case 'trash':
      return (
        <p>
          <P path={step.path} home={home} />
        </p>
      );
  }
}

function PlanSkeleton() {
  return (
    <div className="flex flex-col gap-2" aria-hidden>
      <span className="skeleton h-3.5 w-24" />
      <span className="skeleton h-9 w-full" />
      <span className="skeleton h-9 w-4/5" />
    </div>
  );
}
