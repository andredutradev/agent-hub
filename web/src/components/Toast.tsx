import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

export type ToastKind = 'success' | 'error' | 'warn' | 'info';
export type ToastInput = {
  kind?: ToastKind;
  title: string;
  detail?: string;
  /** e.g. { label: 'Desfazer', onClick } after an operation */
  action?: { label: string; onClick: () => void };
  /** ms; errors stay until closed by default */
  duration?: number;
};
type ToastItem = ToastInput & { id: number; kind: ToastKind };

const ToastContext = createContext<(t: ToastInput) => void>(() => {});

/** `const toast = useToast(); toast({ kind: 'success', title: 'Skill ligada', action: { label: 'Desfazer', onClick } })` */
export const useToast = () => useContext(ToastContext);

const ICONS = { success: CircleCheck, error: CircleAlert, warn: TriangleAlert, info: Info } as const;
const TONE = { success: 'text-ok', error: 'text-danger', warn: 'text-warn', info: 'text-info' } as const;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(1);

  const dismiss = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  const push = useCallback((t: ToastInput) => {
    const id = next.current++;
    setItems((xs) => [...xs.slice(-3), { ...t, id, kind: t.kind ?? 'info' }]);
  }, []);
  const value = useMemo(() => push, [push]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toasts pointer-events-none fixed right-4 bottom-4 z-50 flex w-[min(380px,calc(100vw-2rem))] flex-col gap-2" role="region" aria-label="Notificações">
        <div aria-live="polite" aria-atomic="false" className="contents">
          {items.map((t) => (
            <ToastView key={t.id} item={t} onClose={() => dismiss(t.id)} />
          ))}
        </div>
      </div>
    </ToastContext.Provider>
  );
}

function ToastView({ item, onClose }: { item: ToastItem; onClose: () => void }) {
  const Icon = ICONS[item.kind];
  const duration = item.duration ?? (item.kind === 'error' ? 0 : item.action ? 10_000 : 5_000);
  const [paused, setPaused] = useState(false);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  useEffect(() => {
    if (!duration || paused) return;
    const t = setTimeout(() => closeRef.current(), duration);
    return () => clearTimeout(t);
  }, [duration, paused]);

  return (
    <div
      className="toast-enter pointer-events-auto flex items-start gap-2.5 rounded-lg border border-line-strong bg-surface-2 py-2.5 pr-2 pl-3 shadow-pop"
      {...(item.kind === 'error' ? { role: 'alert' } : {})}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <Icon size={16} className={`mt-0.5 shrink-0 ${TONE[item.kind]}`} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-fg">{item.title}</p>
        {item.detail && <p className="mt-0.5 text-xs text-fg-2 [overflow-wrap:anywhere]">{item.detail}</p>}
      </div>
      {item.action && (
        <button
          type="button"
          className="btn btn-outline h-6 shrink-0 px-2 text-xs"
          onClick={() => {
            item.action!.onClick();
            onClose();
          }}
        >
          {item.action.label}
        </button>
      )}
      <button type="button" className="btn btn-ghost size-6 shrink-0 justify-center p-0" onClick={onClose} aria-label="Fechar notificação">
        <X size={14} aria-hidden />
      </button>
    </div>
  );
}
