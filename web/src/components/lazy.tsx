import { CircleAlert } from 'lucide-react';
import { Component, lazy, Suspense, type ComponentProps, type ReactNode } from 'react';

/** CodeMirror and the markdown renderer are large: loaded on first use, in their own chunks (same origin). */
const CodeEditorImpl = lazy(() => import('./CodeEditor').then((m) => ({ default: m.CodeEditor })));
const MarkdownImpl = lazy(() => import('./Markdown').then((m) => ({ default: m.Markdown })));

const Loading = ({ h }: { h: string }) => <div className={`skeleton w-full ${h}`} aria-busy="true" aria-label="Carregando" />;

/**
 * A chunk that fails to load (server restarted with a new build, connection dropped) would otherwise take the
 * whole app down: only this part shows the error.
 */
export class ChunkBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <p className="flex items-center gap-1.5 rounded-md border border-line bg-surface-2 px-3 py-2 text-sm text-fg-2" role="alert">
        <CircleAlert size={14} className="shrink-0 text-danger" aria-hidden />
        Não foi possível carregar esta parte. Recarregue a página.
      </p>
    );
  }
}

export function CodeEditor(props: ComponentProps<typeof CodeEditorImpl>) {
  return (
    <ChunkBoundary>
      <Suspense fallback={<Loading h="h-full min-h-[24rem]" />}>
        <CodeEditorImpl {...props} />
      </Suspense>
    </ChunkBoundary>
  );
}

export function Markdown(props: ComponentProps<typeof MarkdownImpl>) {
  return (
    <ChunkBoundary>
      <Suspense fallback={<Loading h="h-40" />}>
        <MarkdownImpl {...props} />
      </Suspense>
    </ChunkBoundary>
  );
}
