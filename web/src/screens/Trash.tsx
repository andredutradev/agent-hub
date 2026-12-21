import { File, Folder, Link2, RotateCcw, Trash2, TriangleAlert, Undo2, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { ApiError, get, post } from '../api';
import { usePreview } from '../components/PreviewDialog';
import { useToast } from '../components/Toast';
import { EmptyState, ErrorState, ScreenHeader, Tag, fullDate, plural, relativeTime } from '../components/ui';
import { tildePath } from '../preview';
import type { Inventory, TrashEntryView, TrashItem } from '../types';
import { useApi } from '../useApi';
import { EMPTY_WORD, canEmpty, emptyOutcome, humanOp, sizeText, sortTrash, trashTotals } from './maint-data';

const loadTrash = async () => sortTrash(await get<TrashEntryView[]>('/api/trash'));
const loadInv = () => get<Inventory>('/api/inventory');

const KIND_ICON: Record<TrashItem['kind'], { icon: LucideIcon; label: string }> = {
  dir: { icon: Folder, label: 'pasta' },
  file: { icon: File, label: 'arquivo' },
  link: { icon: Link2, label: 'link' },
};

const bytesText = sizeText;

/** What the panel sent to the trash, with a way back (Restaurar) and the one permanent deletion (Esvaziar). */
export function Trash() {
  // one request per change: the list carries everything shown here, no per-entry fetches
  const trash = useApi(loadTrash);
  // only for the home (paths with ~): it does not change, so no live reload
  const meta = useApi(loadInv, { live: false });
  const preview = usePreview();
  // the dialog works on the list as it was when opened: only those entries are deleted
  const [emptying, setEmptying] = useState<TrashEntryView[] | null>(null);
  useEffect(() => {
    if (meta.data) preview.setMeta(meta.data);
  }, [meta.data, preview]);

  const home = meta.data?.home ?? null;
  const entries = trash.data ?? [];
  const totals = trashTotals(entries);
  const isEmpty = trash.data !== undefined && entries.length === 0;

  const actions = (
    <button
      type="button"
      className="btn btn-danger"
      aria-disabled={!trash.data || isEmpty}
      title={isEmpty ? 'A Lixeira está vazia' : 'Apagar para sempre tudo o que está na Lixeira'}
      onClick={() => trash.data && !isEmpty && setEmptying(entries)}
    >
      <Trash2 size={13} aria-hidden />
      Esvaziar Lixeira
    </button>
  );

  if (trash.error && !trash.data) {
    return (
      <>
        <ScreenHeader title="Lixeira" />
        <ErrorState error={trash.error} onRetry={trash.reload} />
      </>
    );
  }
  if (!trash.data) {
    return (
      <div aria-busy="true" aria-label="Carregando a Lixeira">
        <ScreenHeader title="Lixeira" subtitle={<span className="skeleton inline-block h-3.5 w-56 align-middle" />} />
        <div className="skeleton h-64 w-full" />
      </div>
    );
  }

  return (
    <>
      <ScreenHeader
        title="Lixeira"
        subtitle={
          isEmpty ? (
            'Nada aqui. O que o painel remove vem para cá antes de sumir.'
          ) : (
            <>
              {plural(totals.entries, 'entrada', 'entradas')} · {plural(totals.items, 'item', 'itens')} · {bytesText(totals)}
            </>
          )
        }
        actions={actions}
      />
      {trash.error && (
        <div className="mb-4">
          <ErrorState error={trash.error} onRetry={trash.reload} />
        </div>
      )}
      <section className="panel" aria-label="Itens na Lixeira">
        {isEmpty ? (
          <EmptyState icon={Trash2} title="A Lixeira está vazia">
            Quando você remove uma skill ou corrige um link quebrado, o item vem para cá e pode ser restaurado.
          </EmptyState>
        ) : (
          <ul className="flex flex-col">
            {entries.map((e) => (
              <TrashRow
                key={e.entryId}
                entry={e}
                home={home}
                onRestore={() => preview.open({ requests: [{ op: 'restoreTrash', entryId: e.entryId }] }, { onDone: trash.reload })}
              />
            ))}
          </ul>
        )}
      </section>
      {emptying && <EmptyTrashDialog entries={emptying} home={home} onClose={() => setEmptying(null)} onDone={trash.reload} />}
    </>
  );
}

function TrashRow({ entry, home, onRestore }: { entry: TrashEntryView; home: string | null; onRestore: () => void }) {
  const size = trashTotals([entry]);
  return (
    <li className="flex flex-col gap-2 border-line px-4 py-3 not-first:border-t sm:flex-row sm:items-start sm:gap-4">
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium text-fg">{humanOp(entry.op)}</span>
          {entry.status === 'partial' && <Tag icon={TriangleAlert}>parcial</Tag>}
        </p>
        <p className="mt-0.5 text-xs text-fg-3">
          <time dateTime={entry.createdAt} title={fullDate(entry.createdAt)}>
            {fullDate(entry.createdAt)}
          </time>
          <span aria-hidden> · </span>
          {relativeTime(entry.createdAt)}
          <span aria-hidden> · </span>
          <span className="num">{bytesText(size)}</span>
        </p>
        <ul className="mt-2 flex flex-col gap-1" aria-label="Itens desta entrada">
          {entry.items.map((it) => {
            const k = KIND_ICON[it.kind];
            return (
              <li key={it.to} className="flex min-w-0 items-center gap-2 text-xs">
                <k.icon size={12} className="shrink-0 text-fg-3" aria-label={k.label} />
                <span className="min-w-0 flex-1 truncate font-mono text-fg-2" title={it.from}>
                  {tildePath(it.from, home)}
                </span>
                <span className="num shrink-0 text-fg-3">{bytesText({ bytes: it.size, capped: it.capped === true })}</span>
              </li>
            );
          })}
        </ul>
      </div>
      <button
        type="button"
        className="btn btn-outline shrink-0 self-start"
        onClick={onRestore}
        title="Devolve os itens ao lugar original (abre a prévia)"
      >
        <Undo2 size={13} aria-hidden />
        Restaurar
      </button>
    </li>
  );
}

/**
 * The only permanent deletion of the app. Lists exactly what goes, and stays locked until the person types
 * `esvaziar`. No undo: it says so.
 */
function EmptyTrashDialog({
  entries,
  home,
  onClose,
  onDone,
}: {
  /** frozen when the dialog opened: a live reload never changes what the person is confirming */
  entries: TrashEntryView[];
  home: string | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const toast = useToast();
  const [typed, setTyped] = useState('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const runningRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const totals = trashTotals(entries);

  // showModal() focuses the first focusable element (the list): the word field comes first
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    inputRef.current?.focus();
  }, []);

  const ready = canEmpty(typed) && !running && entries.length > 0;

  const run = async () => {
    if (!ready || runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    setError(null);
    try {
      const r = await post<{ removed: number; skipped: number }>('/api/trash/empty', {
        confirm: typed.trim(),
        entries: entries.map((e) => ({ id: e.entryId, createdAt: e.createdAt })),
      });
      toast({ kind: 'success', ...emptyOutcome(r) });
      onDone();
      runningRef.current = false;
      ref.current?.close();
    } catch (e) {
      runningRef.current = false;
      setRunning(false);
      if (e instanceof ApiError && e.status === 423) setError('Uma operação está em andamento; tente de novo em instantes');
      else setError(e instanceof Error ? e.message : String(e));
      onDone();
    }
  };

  return (
    <dialog
      ref={ref}
      className="preview-dialog m-auto w-[min(34rem,calc(100vw-2rem))] rounded-xl border border-line-strong bg-surface p-0 text-fg shadow-pop"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-desc`}
      onCancel={(e) => {
        if (runningRef.current) e.preventDefault();
      }}
      onClose={onClose}
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <header className="border-b border-line px-5 pt-4 pb-3.5">
          <h2 id={`${id}-title`} className="flex items-center gap-2 text-lg font-semibold tracking-[-0.015em]">
            <Trash2 size={17} className="text-danger" aria-hidden />
            Esvaziar a Lixeira
          </h2>
          <p id={`${id}-desc`} className="mt-1 text-sm text-fg-2">
            Apaga para sempre {plural(totals.entries, 'entrada', 'entradas')} ({plural(totals.items, 'item', 'itens')}, {bytesText(totals)}).{' '}
            <strong className="font-semibold text-fg">Não dá para desfazer</strong>: estes itens não poderão mais ser restaurados.
          </p>
        </header>
        <div className="px-5 py-4">
          <ul className="max-h-56 overflow-y-auto rounded-lg border border-line" aria-label="O que será apagado" tabIndex={0}>
            {entries.flatMap((e) =>
              e.items.map((it) => (
                <li key={it.to} className="flex min-w-0 items-center gap-2 border-line px-3 py-1.5 text-xs not-first:border-t">
                  <span className="min-w-0 flex-1 truncate font-mono text-fg-2" title={it.from}>
                    {tildePath(it.from, home)}
                  </span>
                  <span className="num shrink-0 text-fg-3">{bytesText({ bytes: it.size, capped: it.capped === true })}</span>
                </li>
              )),
            )}
          </ul>
          <label htmlFor={`${id}-word`} className="mt-4 block text-sm text-fg-2">
            Para confirmar, digite <code className="kbd">{EMPTY_WORD}</code>
          </label>
          <input
            id={`${id}-word`}
            ref={inputRef}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            disabled={running}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            className="field mt-1.5 w-full font-mono"
          />
          {error && (
            <p className="mt-3 flex items-start gap-1.5 text-sm text-danger" role="alert">
              <TriangleAlert size={14} className="mt-0.5 shrink-0" aria-hidden />
              {error}
            </p>
          )}
        </div>
        <footer className="flex items-center justify-end gap-2 border-t border-line bg-surface-2/50 px-5 py-3">
          <button type="button" className="btn btn-ghost" disabled={running} onClick={() => ref.current?.close()}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-danger" disabled={!ready}>
            {running ? <RotateCcw size={13} className="animate-spin [animation-direction:reverse]" aria-hidden /> : <Trash2 size={13} aria-hidden />}
            {running ? 'Apagando…' : `Apagar ${plural(totals.items, 'item', 'itens')} para sempre`}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
