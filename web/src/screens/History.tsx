import { ChevronRight, History as HistoryIcon, RotateCcw, Undo2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiError, get, post } from '../api';
import { usePreview } from '../components/PreviewDialog';
import { EmptyState, ErrorState, ScreenHeader, fullDate, plural, relativeTime } from '../components/ui';
import { tildePath } from '../preview';
import { JOURNAL_STATUS } from '../status';
import type { Inventory, JournalFile, JournalSummary } from '../types';
import { useApi } from '../useApi';
import { sortJournal, stepSummary } from './maint-data';

const loadJournal = async () => sortJournal(await get<JournalSummary[]>('/api/journal'));
const loadInv = () => get<Inventory>('/api/inventory');

const DIVERGED = 'Os arquivos mudaram depois desta operação';

type Detail = { data?: JournalFile; error?: string };

/** Every operation the panel ran, newest first, with its steps and a way to undo it. */
export function History() {
  // the list is one request; step details load only when a row is opened
  const journal = useApi(loadJournal);
  const meta = useApi(loadInv, { live: false });
  const preview = usePreview();
  useEffect(() => {
    if (meta.data) preview.setMeta(meta.data);
  }, [meta.data, preview]);

  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [details, setDetails] = useState<Record<string, Detail>>({});
  // undo-plan answers UNDO_DIVERGED: learned on click, forgotten when the list reloads (the disk may change back)
  const [diverged, setDiverged] = useState<ReadonlySet<string>>(() => new Set());
  const [probing, setProbing] = useState<string | null>(null);
  const probingRef = useRef(false);
  useEffect(() => setDiverged(new Set()), [journal.data]);

  const home = meta.data?.home ?? null;

  const toggle = (id: string) => {
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
    if (!details[id]?.data) {
      get<JournalFile>(`/api/journal/${encodeURIComponent(id)}`).then(
        (data) => setDetails((d) => ({ ...d, [id]: { data } })),
        (e: unknown) => setDetails((d) => ({ ...d, [id]: { error: (e as Error).message } })),
      );
    }
  };

  /** Checks with the server first: a diverged disk disables the button instead of opening a dead-end preview. */
  const undo = async (id: string) => {
    if (diverged.has(id) || probingRef.current) return;
    probingRef.current = true;
    setProbing(id);
    try {
      await post(`/api/journal/${encodeURIComponent(id)}/undo-plan`, {});
      preview.open({ undoOf: id }, { onDone: journal.reload });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'UNDO_DIVERGED') setDiverged((s) => new Set(s).add(id));
      // anything else: the preview shows the server's message and a way to retry
      else preview.open({ undoOf: id }, { onDone: journal.reload });
    } finally {
      probingRef.current = false;
      setProbing(null);
    }
  };

  const actions = (
    <button type="button" className="btn btn-ghost" onClick={journal.reload} disabled={journal.loading || journal.reloading}>
      <RotateCcw size={13} className={journal.reloading ? 'animate-spin [animation-direction:reverse]' : ''} aria-hidden />
      Atualizar
    </button>
  );

  if (journal.error && !journal.data) {
    return (
      <>
        <ScreenHeader title="Histórico" actions={actions} />
        <ErrorState error={journal.error} onRetry={journal.reload} />
      </>
    );
  }
  if (!journal.data) {
    return (
      <div aria-busy="true" aria-label="Carregando o histórico">
        <ScreenHeader title="Histórico" subtitle={<span className="skeleton inline-block h-3.5 w-56 align-middle" />} />
        <div className="skeleton h-64 w-full" />
      </div>
    );
  }

  const list = journal.data;
  return (
    <>
      <ScreenHeader
        title="Histórico"
        subtitle={
          list.length === 0
            ? 'Nenhuma operação ainda'
            : `${plural(list.length, 'operação', 'operações')} feitas pelo painel, da mais recente para a mais antiga`
        }
        actions={actions}
      />
      {journal.error && (
        <div className="mb-4">
          <ErrorState error={journal.error} onRetry={journal.reload} />
        </div>
      )}
      <section className="panel" aria-label="Operações">
        {list.length === 0 ? (
          <EmptyState icon={HistoryIcon} title="Nenhuma operação registrada">
            Cada mudança confirmada numa prévia aparece aqui, com os passos que rodou e um botão para desfazer.
          </EmptyState>
        ) : (
          <ul className="flex flex-col">
            {list.map((j) => {
              const st = JOURNAL_STATUS[j.status];
              const isOpen = open.has(j.id);
              const isDiverged = diverged.has(j.id);
              const detail = details[j.id];
              const stepsId = `steps-${j.id}`;
              return (
                <li key={j.id} className="border-line not-first:border-t">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-2.5">
                    <button
                      type="button"
                      className="flex min-w-[min(100%,16rem)] flex-1 basis-64 items-center gap-2 rounded-md text-left outline-offset-2"
                      aria-expanded={isOpen}
                      aria-controls={stepsId}
                      onClick={() => toggle(j.id)}
                    >
                      <ChevronRight
                        size={14}
                        className={`shrink-0 text-fg-3 transition-transform duration-150 ${isOpen ? 'rotate-90' : ''}`}
                        aria-hidden
                      />
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-fg">{j.title}</span>
                        <span className="block text-xs text-fg-3">
                          <time dateTime={j.startedAt}>{fullDate(j.startedAt)}</time>
                          <span aria-hidden> · </span>
                          {relativeTime(j.startedAt)}
                          <span aria-hidden> · </span>
                          {plural(j.steps, 'passo', 'passos')}
                        </span>
                      </span>
                    </button>
                    <span className={`inline-flex shrink-0 items-center gap-1 text-xs ${st.tone}`}>
                      <st.icon size={13} className={st.spin ? 'animate-spin' : ''} aria-hidden />
                      {st.label}
                    </span>
                    {j.status === 'done' && (
                      <button
                        type="button"
                        className="btn btn-outline h-7 shrink-0 px-2.5 text-xs"
                        aria-disabled={isDiverged || probing === j.id}
                        title={isDiverged ? DIVERGED : 'Desfaz esta operação (abre a prévia)'}
                        onClick={() => void undo(j.id)}
                      >
                        <Undo2 size={12} aria-hidden />
                        Desfazer
                      </button>
                    )}
                  </div>
                  {isDiverged && (
                    <p className="px-4 pb-2 pl-10 text-xs text-fg-3" role="status">
                      {DIVERGED}; não dá para desfazer automaticamente.
                    </p>
                  )}
                  {isOpen && (
                    <div id={stepsId} className="border-t border-line bg-surface-2/40 px-4 py-2.5 pl-10">
                      {detail?.error ? (
                        <p className="text-xs text-danger">{detail.error}</p>
                      ) : !detail?.data ? (
                        <p className="text-xs text-fg-3">Carregando os passos…</p>
                      ) : (
                        <>
                          {detail.data.error && <p className="mb-2 text-xs text-danger">{detail.data.error}</p>}
                          <ol className="flex flex-col gap-1">
                            {detail.data.steps.map((s, n) => {
                              const sum = stepSummary(s);
                              return (
                                <li key={n} className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-xs">
                                  <span className="num w-5 shrink-0 text-right text-fg-3">{n + 1}.</span>
                                  <span className="shrink-0 font-medium text-fg">{sum.label}</span>
                                  {sum.paths.map((p, k) => (
                                    <span key={k} className="min-w-0 truncate font-mono text-fg-2" title={p}>
                                      {k > 0 && <span className="text-fg-3"> → </span>}
                                      {tildePath(p, home)}
                                    </span>
                                  ))}
                                  {sum.note && <span className="font-mono text-fg-3">{sum.note}</span>}
                                </li>
                              );
                            })}
                          </ol>
                        </>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
