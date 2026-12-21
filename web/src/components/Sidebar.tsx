import { Moon, Sun } from 'lucide-react';
import { agentIdentity } from '../agents';
import type { LiveStatus } from '../api';
import { SCREENS, type ScreenId } from '../nav';
import type { Theme } from '../theme';

const LIVE_LABEL: Record<LiveStatus, string> = {
  connecting: 'conectando',
  live: 'ao vivo',
  reconnecting: 'reconectando',
  stopped: 'desconectado',
};
const LIVE_HINT: Record<LiveStatus, string> = {
  connecting: 'Abrindo a conexão com o servidor',
  live: 'Mudanças feitas por fora aparecem sozinhas',
  reconnecting: 'A conexão caiu; tentando de novo',
  stopped: 'Sem conexão; recarregue pelo link do terminal',
};
const LIVE_COLOR: Record<LiveStatus, string> = {
  connecting: 'bg-fg-3',
  live: 'bg-ok',
  reconnecting: 'bg-warn',
  stopped: 'bg-danger',
};

const MARK = [
  ['claude', 1, 1],
  ['codex', 9, 1],
  ['antigravity', 1, 9],
  ['copilot', 9, 9],
] as const;

/** Four agent hues in a 2×2 grid: the hub's mark. */
function Mark() {
  return (
    <svg viewBox="0 0 16 16" className="size-4" aria-hidden>
      {MARK.map(([id, x, y]) => (
        <rect key={id} x={x} y={y} width="6" height="6" rx="1.6" fill={agentIdentity(id).color} />
      ))}
    </svg>
  );
}

export function Sidebar({
  current,
  onNavigate,
  live,
  theme,
  onToggleTheme,
  badges,
}: {
  current: ScreenId;
  onNavigate: (id: ScreenId) => void;
  live: LiveStatus;
  theme: Theme;
  onToggleTheme: () => void;
  /** small counters next to items, e.g. { health: 3 } */
  badges?: Partial<Record<ScreenId, number>>;
}) {
  const nextTheme = theme === 'dark' ? 'claro' : 'escuro';
  return (
    <aside className="sticky top-0 flex h-dvh w-14 shrink-0 flex-col border-r border-line bg-sidebar md:w-56">
      <div className="flex h-12 items-center gap-2 px-4.5 md:px-4">
        <Mark />
        <span className="hidden text-sm font-semibold tracking-[-0.01em] md:inline">Agent Hub</span>
      </div>

      <nav aria-label="Principal" className="flex-1 px-2 pt-1">
        <ul className="flex flex-col gap-px">
          {SCREENS.map(({ id, label, icon: Icon }) => {
            const active = id === current;
            const badge = badges?.[id];
            return (
              <li key={id}>
                <button
                  type="button"
                  onClick={() => onNavigate(id)}
                  aria-current={active ? 'page' : undefined}
                  title={label}
                  className={`group flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-sm transition-colors duration-150 ${
                    active ? 'bg-surface-active font-medium text-fg' : 'text-fg-2 hover:bg-surface-hover hover:text-fg'
                  }`}
                >
                  <Icon size={15} strokeWidth={active ? 2.2 : 1.9} className={active ? 'text-fg' : 'text-fg-3 group-hover:text-fg-2'} aria-hidden />
                  <span className="sr-only md:not-sr-only md:flex-1">{label}</span>
                  {badge ? (
                    <span className="num hidden min-w-5 rounded-full bg-surface-2 px-1.5 text-center text-2xs text-fg-2 md:inline">
                      {badge}
                      <span className="sr-only"> alertas</span>
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="flex flex-col gap-1 border-t border-line p-2 md:flex-row md:items-center md:justify-between">
        <div className="flex h-8 items-center gap-2 px-2.5" role="status" title={LIVE_HINT[live]}>
          <span className={`live-dot size-1.5 shrink-0 rounded-full ${LIVE_COLOR[live]}`} data-status={live} aria-hidden />
          <span className="sr-only text-xs text-fg-3 md:not-sr-only">{LIVE_LABEL[live]}</span>
        </div>
        <button
          type="button"
          onClick={onToggleTheme}
          className="btn btn-ghost size-8 justify-center p-0"
          aria-label={`Mudar para tema ${nextTheme}`}
          title={`Tema ${nextTheme}`}
        >
          {theme === 'dark' ? <Sun size={15} aria-hidden /> : <Moon size={15} aria-hidden />}
        </button>
      </div>
    </aside>
  );
}
