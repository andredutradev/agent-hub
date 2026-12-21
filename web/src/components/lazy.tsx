import { lazy, Suspense, type ComponentProps } from 'react';

/** CodeMirror and the markdown renderer are large: loaded on first use, in their own chunks (same origin). */
const CodeEditorImpl = lazy(() => import('./CodeEditor').then((m) => ({ default: m.CodeEditor })));
const MarkdownImpl = lazy(() => import('./Markdown').then((m) => ({ default: m.Markdown })));

const Loading = ({ h }: { h: string }) => <div className={`skeleton w-full ${h}`} aria-busy="true" aria-label="Carregando" />;

export function CodeEditor(props: ComponentProps<typeof CodeEditorImpl>) {
  return (
    <Suspense fallback={<Loading h="h-full min-h-[24rem]" />}>
      <CodeEditorImpl {...props} />
    </Suspense>
  );
}

export function Markdown(props: ComponentProps<typeof MarkdownImpl>) {
  return (
    <Suspense fallback={<Loading h="h-40" />}>
      <MarkdownImpl {...props} />
    </Suspense>
  );
}
