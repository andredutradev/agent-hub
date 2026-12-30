import { X } from 'lucide-react';
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

const GAP = 6;
const EDGE = 8;

/**
 * State of one popover shared by many triggers: `toggle(button, data)` from each trigger's click. The browser closes
 * it before that click arrives (light dismiss), so a second click on the same trigger must not open it again.
 */
export function usePopover<T>() {
  const [open, setOpen] = useState<{ anchor: HTMLElement; data: T } | null>(null);
  const closed = useRef<{ anchor: HTMLElement; at: number } | null>(null);
  const toggle = useCallback((anchor: HTMLElement, data: T) => {
    const c = closed.current;
    if (c && c.anchor === anchor && performance.now() - c.at < 250) {
      closed.current = null;
      return;
    }
    setOpen({ anchor, data });
  }, []);
  const close = useCallback(() => {
    setOpen((o) => {
      if (o) closed.current = { anchor: o.anchor, at: performance.now() };
      return null;
    });
  }, []);
  return { open, toggle, close };
}

/**
 * A panel in the browser's top layer (never cut by a scrolling table), next to `anchor`. Esc and a click outside
 * close it; the focus goes in and comes back to the trigger.
 */
export function Popover({ anchor, title, onClose, children, width = 384 }: { anchor: HTMLElement; title: ReactNode; onClose: () => void; children: ReactNode; width?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    const el = ref.current!;
    const place = () => {
      const a = anchor.getBoundingClientRect();
      if (!anchor.isConnected || a.bottom < 0 || a.top > window.innerHeight) return el.hidePopover();
      const below = window.innerHeight - a.bottom - GAP - EDGE;
      const above = a.top - GAP - EDGE;
      el.style.maxHeight = '';
      const up = el.scrollHeight > below && above > below;
      const h = Math.min(el.offsetHeight, up ? above : below);
      el.style.maxHeight = `${up ? above : below}px`;
      el.style.top = `${up ? a.top - GAP - h : a.bottom + GAP}px`;
      el.style.left = `${Math.max(EDGE, Math.min(a.left, window.innerWidth - el.offsetWidth - EDGE))}px`;
    };
    const onToggle = (e: Event) => {
      if ((e as ToggleEvent).newState !== 'closed') return;
      // back to the trigger, unless the click that closed it went to another control
      if (document.activeElement === document.body || el.contains(document.activeElement)) anchor.focus({ preventScroll: true });
      closeRef.current();
    };
    el.showPopover();
    place();
    el.focus({ preventScroll: true });
    el.addEventListener('toggle', onToggle);
    const resized = new ResizeObserver(place);
    resized.observe(el);
    window.addEventListener('resize', place);
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Node && el.contains(e.target))) place();
    };
    window.addEventListener('scroll', onScroll, true);
    anchor.setAttribute('aria-expanded', 'true');
    return () => {
      el.removeEventListener('toggle', onToggle);
      resized.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
      anchor.setAttribute('aria-expanded', 'false');
    };
  }, [anchor]);

  return (
    <div
      ref={ref}
      popover="auto"
      role="dialog"
      aria-labelledby="popover-title"
      tabIndex={-1}
      className="popover rounded-xl border border-line-strong bg-surface-2 text-sm text-fg shadow-pop"
      style={{ width: `min(${width}px, calc(100vw - ${EDGE * 2}px))` }}
    >
      <div className="sticky top-0 flex items-start gap-2 bg-surface-2 pt-3 pr-2 pb-2 pl-4">
        <h2 id="popover-title" className="min-w-0 flex-1 pt-0.5 font-semibold [overflow-wrap:anywhere]">
          {title}
        </h2>
        <button type="button" className="btn btn-ghost size-7 shrink-0 justify-center p-0" onClick={() => ref.current?.hidePopover()} aria-label="Fechar">
          <X size={14} aria-hidden />
        </button>
      </div>
      <div className="px-4 pb-4">{children}</div>
    </div>
  );
}
