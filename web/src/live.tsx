import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { subscribe, type LiveStatus } from './api';

type Listener = (event: string) => void;
type Live = { status: LiveStatus; listen: (l: Listener) => () => void };

const LiveContext = createContext<Live>({ status: 'connecting', listen: () => () => {} });

/**
 * One event stream for the whole page. Listeners get server events by name; after a reconnection they also
 * get a synthetic `inventory-changed`, since changes may have been missed while the stream was down.
 */
export function LiveProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<LiveStatus>('connecting');
  const listeners = useRef(new Set<Listener>());
  const [live] = useState<Live['listen']>(() => (l: Listener) => {
    listeners.current.add(l);
    return () => listeners.current.delete(l);
  });

  useEffect(() => {
    let wasDown = false;
    const emit = (e: string) => {
      for (const l of [...listeners.current]) l(e);
    };
    return subscribe(emit, (s) => {
      setStatus(s);
      if (s === 'reconnecting') wasDown = true;
      if (s === 'live' && wasDown) {
        wasDown = false;
        emit('inventory-changed');
      }
    });
  }, []);

  return <LiveContext.Provider value={{ status, listen: live }}>{children}</LiveContext.Provider>;
}

export const useLiveStatus = () => useContext(LiveContext).status;

/** Runs `cb` whenever the server sends `event` (e.g. 'inventory-changed'). */
export function useLiveEvent(event: string, cb: () => void): void {
  const { listen } = useContext(LiveContext);
  const ref = useRef(cb);
  useEffect(() => {
    ref.current = cb;
  });
  useEffect(() => listen((e) => e === event && ref.current()), [listen, event]);
}
