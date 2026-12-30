import type { CSSProperties } from 'react';
import { STATE_META } from '../states';
import type { CellState } from '../types';

/**
 * A state with its icon, pt-BR label and color. `compact` shows the icon only (for dense grids) and keeps
 * the label for screen readers and as a tooltip, so the state is never told by color alone. `plain` drops the
 * tooltip, for a badge inside a button that already has one.
 */
export function StateBadge({ state, compact = false, plain = false, count }: { state: CellState; compact?: boolean; plain?: boolean; count?: number }) {
  const { label, icon: Icon, hint } = STATE_META[state];
  const style = { '--st': `var(--st-${state})` } as CSSProperties;
  if (compact) {
    return (
      <span className="state-chip inline-flex size-6 items-center justify-center rounded-md" style={style} title={plain ? undefined : `${label}: ${hint}`}>
        <Icon size={13} strokeWidth={2.2} aria-hidden />
        <span className="sr-only">{label}</span>
      </span>
    );
  }
  return (
    <span
      className="state-chip inline-flex h-5.5 items-center gap-1 rounded-md pr-1.5 pl-1 text-xs font-medium whitespace-nowrap"
      style={style}
      title={plain ? undefined : hint}
    >
      <Icon size={12} strokeWidth={2.2} aria-hidden />
      {label}
      {count !== undefined && <span className="num ml-0.5 opacity-80">{count}</span>}
    </span>
  );
}
