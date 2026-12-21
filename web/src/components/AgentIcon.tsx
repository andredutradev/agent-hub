import type { CSSProperties } from 'react';
import { agentIdentity } from '../agents';

const SIZES = {
  sm: { box: 'size-5 rounded-[5px]', icon: 12 },
  md: { box: 'size-7 rounded-md', icon: 15 },
  lg: { box: 'size-9 rounded-lg', icon: 18 },
} as const;

/** The agent's own glyph on a tile tinted with its color. Decorative unless `label` is given. */
export function AgentIcon({ id, color, size = 'md', label }: { id: string; color?: string; size?: keyof typeof SIZES; label?: string }) {
  const { icon: Icon, color: c } = agentIdentity(id, color);
  const s = SIZES[size];
  return (
    <span
      className={`agent-tile inline-flex shrink-0 items-center justify-center ${s.box}`}
      style={{ '--agent': c } as CSSProperties}
      {...(label ? { role: 'img', 'aria-label': label, title: label } : { 'aria-hidden': true })}
    >
      <Icon size={s.icon} strokeWidth={2} />
    </span>
  );
}
