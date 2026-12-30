import { KeyRound, Terminal } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { hasToken, initToken, onUnauthorized } from './api';
import { PreviewProvider } from './components/PreviewDialog';
import { Sidebar } from './components/Sidebar';
import { ToastProvider } from './components/Toast';
import { LiveProvider, useLiveStatus } from './live';
import { NavContext, SCREENS, loadScreen, mayLeave, saveScreen, type ScreenId } from './nav';
import { Health } from './screens/Health';
import { History } from './screens/History';
import { Instructions } from './screens/Instructions';
import { Matrix } from './screens/Matrix';
import { Overview } from './screens/Overview';
import { PackagesScreen } from './screens/packages/PackagesScreen';
import { Plugins } from './screens/Plugins';
import { Trash } from './screens/Trash';
import { applyTheme, storedTheme, type Theme } from './theme';

export function App() {
  const [authorized, setAuthorized] = useState(hasToken);
  useEffect(() => onUnauthorized(() => setAuthorized(false)), []);
  // the link pasted into this same tab only changes the fragment: no reload, so read it here
  useEffect(() => {
    const onHash = () => {
      if (initToken()) setAuthorized(true);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  if (!authorized) return <OpenFromTerminal />;
  return (
    <ToastProvider>
      <LiveProvider>
        <PreviewProvider>
          <Shell />
        </PreviewProvider>
      </LiveProvider>
    </ToastProvider>
  );
}

function Shell() {
  const [screen, setScreen] = useState<ScreenId>(loadScreen);
  const [theme, setTheme] = useState<Theme>(storedTheme);
  const live = useLiveStatus();

  const navigate = useCallback((id: ScreenId) => {
    if (!mayLeave()) return;
    setScreen(id);
    saveScreen(id);
  }, []);

  useEffect(() => {
    const label = SCREENS.find((s) => s.id === screen)?.label;
    document.title = label ? `${label} · Agent Hub` : 'Agent Hub';
    document.getElementById('main')?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [screen]);

  const toggleTheme = () => {
    const t = theme === 'dark' ? 'light' : 'dark';
    setTheme(t);
    applyTheme(t, true);
  };

  return (
    <NavContext.Provider value={navigate}>
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-primary px-3 py-1.5 text-primary-fg focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Pular para o conteúdo
      </a>
      <div className="flex min-h-dvh">
        <Sidebar current={screen} onNavigate={navigate} live={live} theme={theme} onToggleTheme={toggleTheme} />
        <main id="main" tabIndex={-1} className="min-w-0 flex-1 outline-none">
          <div key={screen} className={screen === 'packages' ? 'screen-enter h-dvh' : 'screen-enter mx-auto w-full max-w-[1240px] px-5 pt-7 pb-12 md:px-8'}>
            <ScreenView id={screen} />
          </div>
        </main>
      </div>
    </NavContext.Provider>
  );
}

/** Exhaustive: a new ScreenId without a screen here fails to compile; an unknown value at runtime shows the overview. */
function ScreenView({ id }: { id: ScreenId }) {
  switch (id) {
    case 'overview':
      return <Overview />;
    case 'skills':
      return <Matrix />;
    case 'packages':
      return <PackagesScreen />;
    case 'instructions':
      return <Instructions />;
    case 'plugins':
      return <Plugins />;
    case 'health':
      return <Health />;
    case 'history':
      return <History />;
    case 'trash':
      return <Trash />;
    default: {
      const never: never = id;
      void never;
      return <Overview />;
    }
  }
}

/** Without the token (first load without #token=, a reload, or a server restart) nothing else can work. */
function OpenFromTerminal() {
  useEffect(() => {
    document.title = 'Agent Hub';
  }, []);
  return (
    <main className="flex min-h-dvh items-center justify-center px-6">
      <div className="w-full max-w-md">
        <span className="mb-5 inline-flex size-10 items-center justify-center rounded-xl bg-surface-2 text-fg-2">
          <KeyRound size={18} aria-hidden />
        </span>
        <h1 className="text-xl font-semibold tracking-[-0.02em] text-fg">Abra pelo link impresso no terminal</h1>
        <p className="mt-2 text-base text-fg-2">
          Por segurança, o Agent Hub só aceita a página aberta pelo endereço com o token de acesso. O token fica apenas na memória desta aba: ao
          recarregar a página ou reiniciar o servidor, é preciso abrir o link de novo.
        </p>
        <div className="mt-6 rounded-lg border border-line bg-surface p-3">
          <p className="flex items-center gap-1.5 text-2xs font-medium text-fg-3">
            <Terminal size={11} aria-hidden />
            No terminal onde o Agent Hub está rodando
          </p>
          <p className="mt-1.5 font-mono text-xs text-fg-2 [overflow-wrap:anywhere]">
            Agent Hub: http://{window.location.host}/#token=<span className="text-fg-3">…</span>
          </p>
        </div>
        <p className="mt-4 text-xs text-fg-3">
          Não está rodando? Na pasta do projeto, rode <code className="kbd whitespace-nowrap">npm start</code>.
        </p>
      </div>
    </main>
  );
}
