import { CircleAlert, RotateCcw, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ApiError } from '../api';
import { SEVERITY, SEVERITY_ORDER, type SeverityCount } from '../status';

/** Title row of every screen: title, one line of context, actions on the right. */
export function ScreenHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 pb-5">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-[-0.02em] text-fg">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-fg-2">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </header>
  );
}

/** A failed load: what went wrong, in the server's words, and a way to try again. */
export function ErrorState({ error, onRetry }: { error: ApiError; onRetry?: () => void }) {
  return (
    <div className="panel flex items-start gap-3 p-4" role="alert">
      <CircleAlert size={18} className="mt-0.5 shrink-0 text-danger" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-fg">Não foi possível carregar</p>
        <p className="mt-0.5 text-fg-2">{error.message}</p>
      </div>
      {onRetry && (
        <button type="button" className="btn btn-outline" onClick={onRetry}>
          <RotateCcw size={13} aria-hidden />
          Tentar de novo
        </button>
      )}
    </div>
  );
}

/** Empty states teach: what would appear here, and how it gets there. */
export function EmptyState({ icon: Icon, title, children, action }: { icon: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-10 text-center">
      <span className="mb-3 inline-flex size-9 items-center justify-center rounded-lg bg-surface-2 text-fg-3">
        <Icon size={17} aria-hidden />
      </span>
      <p className="font-medium text-fg">{title}</p>
      {children && <p className="mt-1 max-w-[44ch] text-fg-2">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** `1 skill` / `3 skills` */
export function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('pt-BR')} ${n === 1 ? one : many}`;
}

const rtf = new Intl.RelativeTimeFormat('pt-BR', { numeric: 'auto' });
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 86400],
  ['month', 30 * 86400],
  ['week', 7 * 86400],
  ['day', 86400],
  ['hour', 3600],
  ['minute', 60],
];

/** "há 5 minutos", "ontem", "agora" */
export function relativeTime(iso: string, now = Date.now()): string {
  const secs = (new Date(iso).getTime() - now) / 1000;
  if (Number.isNaN(secs)) return '';
  for (const [unit, size] of UNITS) if (Math.abs(secs) >= size) return rtf.format(Math.round(secs / size), unit);
  return 'agora';
}

const dtf = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium', timeStyle: 'short' });
export const fullDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : dtf.format(d);
};

/** Header row of a panel: a section title and optional actions on the right. */
export function PanelHeader({ id, title, children }: { id: string; title: string; children?: ReactNode }) {
  return (
    <div className="flex h-11 items-center justify-between gap-2 border-b border-line pr-2 pl-4">
      <h2 id={id} className="text-sm font-semibold text-fg">
        {title}
      </h2>
      {children}
    </div>
  );
}

/** A small neutral label with an icon ("somente leitura"). */
export function Tag({ icon: Icon, children }: { icon: LucideIcon; children: string }) {
  return (
    <span className="inline-flex h-5 items-center gap-1 rounded-sm border border-line px-1.5 text-2xs font-medium text-fg-2">
      <Icon size={10} strokeWidth={2.4} aria-hidden />
      {children}
    </span>
  );
}

/** Counts by severity as icon + number, with the names for screen readers. Zero counts are left out. */
export function SeverityDots({ alerts }: { alerts: SeverityCount }) {
  return (
    <>
      {SEVERITY_ORDER.filter((k) => alerts[k] > 0).map((k) => {
        const { icon: Icon, tone, one, many } = SEVERITY[k];
        return (
          <span key={k} className="num inline-flex items-center gap-0.5" title={plural(alerts[k], one, many)}>
            <Icon size={12} className={tone} aria-hidden />
            {alerts[k]}
            <span className="sr-only"> {alerts[k] === 1 ? one : many}</span>
          </span>
        );
      })}
    </>
  );
}
