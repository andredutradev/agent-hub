import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, get, post } from '../../api';
import { useToast } from '../../components/Toast';
import type { CanvasState } from '../../types';

const SAVE_AFTER_MS = 400;
const RETRY_MS = 5000;

/**
 * The canvas kept on the server: loaded once, saved by itself shortly after each change, one request at a time.
 * If another window saved meanwhile, that version is loaded (the server refuses to overwrite it).
 */
export function useCanvas(): { state: CanvasState | null; error: ApiError | null; update: (fn: (s: CanvasState) => CanvasState) => void; reload: () => void } {
  const toast = useToast();
  const [state, setState] = useState<CanvasState | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const current = useRef<CanvasState | null>(null);
  const rev = useRef(0);
  const dirty = useRef(false);
  const saving = useRef(false);
  const failed = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try {
      const s = await get<CanvasState>('/api/canvas');
      rev.current = s.rev;
      dirty.current = false;
      current.current = s;
      setState(s);
      setError(null);
      if (s.recovered) {
        toast({ kind: 'warn', title: 'O canva salvo não pôde ser lido', detail: 'O arquivo foi guardado como canvas.json.corrompido em ~/.agent-hub, e o canva começou vazio.', duration: 0 });
      }
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(0, 'UNKNOWN', String(e)));
    }
  }, [toast]);

  const save = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (saving.current || !dirty.current || !current.current) return;
    saving.current = true;
    dirty.current = false;
    const { library, tabs } = current.current;
    let again = 0;
    try {
      rev.current = (await post<{ rev: number }>('/api/canvas', { rev: rev.current, library, tabs })).rev;
      failed.current = false;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        toast({ kind: 'warn', title: 'O canva mudou em outra janela', detail: 'Esta janela agora mostra a versão mais nova.' });
        await load();
      } else {
        dirty.current = true;
        again = RETRY_MS;
        if (!failed.current) toast({ kind: 'error', title: 'O canva não foi salvo', detail: `${e instanceof ApiError ? e.message : String(e)} Vou tentar de novo.` });
        failed.current = true;
      }
    } finally {
      saving.current = false;
      if (dirty.current) timer.current = setTimeout(() => void save(), again);
    }
  }, [load, toast]);

  const update = useCallback(
    (fn: (s: CanvasState) => CanvasState) => {
      const before = current.current;
      if (!before) return;
      const next = fn(before);
      if (next === before) return;
      current.current = next;
      dirty.current = true;
      setState(next);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void save(), SAVE_AFTER_MS);
    },
    [save],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // leaving the screen or hiding the window saves right away
  useEffect(() => {
    const flush = () => {
      if (document.visibilityState === 'hidden') void save();
    };
    document.addEventListener('visibilitychange', flush);
    return () => {
      document.removeEventListener('visibilitychange', flush);
      void save();
    };
  }, [save]);

  return { state, error, update, reload: () => void load() };
}
