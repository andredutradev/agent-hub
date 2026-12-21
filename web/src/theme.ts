export type Theme = 'dark' | 'light';
const KEY = 'agent-hub.theme';

/** Dark unless the user picked light before (localStorage). */
export function storedTheme(): Theme {
  try {
    return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function applyTheme(t: Theme, persist = false): void {
  document.documentElement.dataset.theme = t;
  if (!persist) return;
  try {
    localStorage.setItem(KEY, t);
  } catch {
    /* storage blocked: the choice lasts until reload */
  }
}
