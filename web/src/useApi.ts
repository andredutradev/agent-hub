import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from './api';
import { useLiveEvent } from './live';

export type Resource<T> = {
  data: T | undefined;
  error: ApiError | undefined;
  /** true only before the first answer; later reloads keep showing the previous data */
  loading: boolean;
  reloading: boolean;
  updatedAt: Date | undefined;
  reload: () => void;
};

const asApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError(0, 'UNKNOWN', (e as Error)?.message ?? String(e)));

/**
 * Loads `load()` on mount and again on `reload()` and on each `inventory-changed` from the server.
 * Answers that arrive out of order are dropped.
 */
export function useApi<T>(load: () => Promise<T>, opts: { live?: boolean } = {}): Resource<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<ApiError>();
  const [pending, setPending] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<Date>();
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });
  const seq = useRef(0);

  const reload = useCallback(() => {
    const n = ++seq.current;
    setPending(true);
    loadRef.current().then(
      (d) => {
        if (n !== seq.current) return;
        setData(d);
        setError(undefined);
        setUpdatedAt(new Date());
        setPending(false);
      },
      (e: unknown) => {
        if (n !== seq.current) return;
        setError(asApiError(e));
        setPending(false);
      },
    );
  }, []);

  useEffect(reload, [reload]);
  useLiveEvent('inventory-changed', () => {
    if (opts.live !== false) reload();
  });

  return { data, error, loading: pending && data === undefined, reloading: pending && data !== undefined, updatedAt, reload };
}
