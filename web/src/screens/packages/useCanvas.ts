import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, get, post } from '../../api';
import { useToast } from '../../components/Toast';
import type { CanvasState } from '../../types';

const SAVE_AFTER_MS = 400;
const RETRY_MS = 5000;
type Change = (s: CanvasState) => CanvasState;
/** An undo can run after its screen closed: whoever is open now has to hear about it. */
const SAVED_ELSEWHERE = 'agent-hub:canvas-saved';

/**
 * The canvas kept on the server: loaded once, saved by itself shortly after each change, one request at a time.
 * If another window saved meanwhile, its version is loaded and the changes not saved yet are made again on top of it,
 * so neither window loses work. That is why changes come as functions.
 */
export function useCanvas(): { state: CanvasState | null; error: ApiError | null; update: (fn: Change) => void; reload: () => void } {
  const toast = useToast();
  const [state, setState] = useState<CanvasState | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const current = useRef<CanvasState | null>(null);
  const rev = useRef(0);
  /** Changes the server does not have yet, oldest first. */
  const pending = useRef<Change[]>([]);
  const saving = useRef(false);
  const failed = useRef(false);
  const mounted = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    const s = await get<CanvasState>('/api/canvas');
    if (s.recovered) {
      toast({ kind: 'warn', title: 'O canva salvo não pôde ser lido', detail: 'O arquivo foi guardado como canvas.json.corrompido em ~/.agent-hub, e o canva começou vazio.', duration: 0 });
    }
    setError(null);
    if (current.current && s.rev === rev.current) return;
    rev.current = s.rev;
    current.current = pending.current.reduce((x, fn) => fn(x), s);
    setState(current.current);
  }, [toast]);

  const reload = useCallback(() => {
    load().catch((e: unknown) => setError(e instanceof ApiError ? e : new ApiError(0, 'UNKNOWN', String(e))));
  }, [load]);

  const save = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (saving.current || !pending.current.length || !current.current) return;
    saving.current = true;
    const sent = pending.current;
    const { library, tabs } = current.current;
    let again = 0;
    const post1 = async () => {
      rev.current = (await post<{ rev: number }>('/api/canvas', { rev: rev.current, library, tabs })).rev;
      pending.current = pending.current.slice(sent.length);
      failed.current = false;
      if (!mounted.current) window.dispatchEvent(new Event(SAVED_ELSEWHERE));
    };
    try {
      await post1().catch(async (e: unknown) => {
        if (!(e instanceof ApiError) || e.status !== 409) throw e;
        await load();
        toast({ kind: 'info', title: 'O canva também mudou em outra janela', detail: 'As mudanças das duas foram juntadas.' });
      });
    } catch (e) {
      again = RETRY_MS;
      if (!failed.current) toast({ kind: 'error', title: 'O canva não foi salvo', detail: `${e instanceof ApiError ? e.message : String(e)} Vou tentar de novo.` });
      failed.current = true;
    } finally {
      saving.current = false;
      if (pending.current.length) timer.current = setTimeout(() => void save(), again);
    }
  }, [load, toast]);

  const update = useCallback(
    (fn: Change) => {
      const before = current.current;
      if (!before) return;
      const next = fn(before);
      if (next === before) return;
      current.current = next;
      pending.current = [...pending.current, fn];
      setState(next);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void save(), SAVE_AFTER_MS);
    },
    [save],
  );

  useEffect(reload, [reload]);

  // leaving the screen or hiding the window saves right away; coming back shows what other windows did
  useEffect(() => {
    mounted.current = true;
    const onSaved = () => void load().catch(() => {});
    window.addEventListener(SAVED_ELSEWHERE, onSaved);
    const onVisible = () => {
      if (document.visibilityState === 'hidden') void save();
      else if (!pending.current.length && !saving.current) load().catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      mounted.current = false;
      window.removeEventListener(SAVED_ELSEWHERE, onSaved);
      document.removeEventListener('visibilitychange', onVisible);
      void save();
    };
  }, [save, load]);

  return { state, error, update, reload };
}
