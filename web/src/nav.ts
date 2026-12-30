import { HeartPulse, History, LayoutGrid, Package, Puzzle, ScrollText, Sparkles, Trash2, type LucideIcon } from 'lucide-react';
import { createContext, useContext, useEffect } from 'react';

export type ScreenId = 'overview' | 'skills' | 'packages' | 'instructions' | 'plugins' | 'health' | 'history' | 'trash';

export const SCREENS: { id: ScreenId; label: string; icon: LucideIcon }[] = [
  { id: 'overview', label: 'Visão geral', icon: LayoutGrid },
  { id: 'skills', label: 'Skills', icon: Sparkles },
  { id: 'packages', label: 'Pacotes', icon: Package },
  { id: 'instructions', label: 'Instruções', icon: ScrollText },
  { id: 'plugins', label: 'Plugins', icon: Puzzle },
  { id: 'health', label: 'Saúde', icon: HeartPulse },
  { id: 'history', label: 'Histórico', icon: History },
  { id: 'trash', label: 'Lixeira', icon: Trash2 },
];

const KEY = 'agent-hub.screen';
const isScreen = (v: unknown): v is ScreenId => SCREENS.some((s) => s.id === v);

/** The screen survives a reload of the tab (sessionStorage), never the token. */
export function loadScreen(): ScreenId {
  try {
    const v = sessionStorage.getItem(KEY);
    return isScreen(v) ? v : 'overview';
  } catch {
    return 'overview';
  }
}

export function saveScreen(id: ScreenId): void {
  try {
    sessionStorage.setItem(KEY, id);
  } catch {
    /* storage blocked: the screen just won't survive a reload */
  }
}

export const NavContext = createContext<(id: ScreenId) => void>(() => {});
/** `const go = useNavigate(); go('health')` */
export const useNavigate = () => useContext(NavContext);

// ---------- unsaved edits ----------

const guards = new Set<() => boolean>();

/** True when every screen with unsaved edits agreed to drop them (asks the person). */
export function mayLeave(): boolean {
  for (const g of guards) if (!g()) return false;
  return true;
}

/**
 * While `dirty`, leaving the screen (sidebar) asks first, and closing or reloading the tab gets the browser's
 * own warning. `message` is the question asked.
 */
export function useLeaveGuard(dirty: boolean, message = 'Há alterações não salvas. Descartar?'): void {
  useEffect(() => {
    if (!dirty) return;
    const g = () => window.confirm(message);
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    guards.add(g);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      guards.delete(g);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [dirty, message]);
}
