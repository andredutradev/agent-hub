import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { markdown } from '@codemirror/lang-markdown';
import { yaml } from '@codemirror/lang-yaml';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { basicSetup } from 'codemirror';
import { useEffect, useRef } from 'react';

/** Colors come from the design tokens (CSS variables), so the editor follows the light/dark theme by itself. */
const theme = EditorView.theme({
  '&': { color: 'var(--text)', backgroundColor: 'var(--bg)', fontSize: 'var(--text-sm)', height: '100%' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.6' },
  '.cm-content': { caretColor: 'var(--text)', padding: '0.625rem 0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text)' },
  '&.cm-focused': { outline: 'none' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'color-mix(in oklch, var(--focus) 28%, transparent) !important',
  },
  '.cm-gutters': { backgroundColor: 'var(--bg)', color: 'var(--text-3)', border: 'none', borderRight: '1px solid var(--border)' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in oklch, var(--surface-hover) 60%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--text-2)' },
  '.cm-foldPlaceholder': { backgroundColor: 'var(--surface-2)', border: '1px solid var(--border)', color: 'var(--text-2)' },
  '.cm-tooltip': { backgroundColor: 'var(--surface-2)', border: '1px solid var(--border-strong)', color: 'var(--text)' },
  '.cm-panels': { backgroundColor: 'var(--surface-2)', color: 'var(--text)' },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in oklch, var(--warn) 25%, transparent)' },
  '.cm-matchingBracket': { backgroundColor: 'var(--surface-active)', outline: 'none' },
});

/** Syntax colors from the same tokens: quiet structure, meaning only where it helps reading. */
const highlight = HighlightStyle.define([
  { tag: [t.heading1, t.heading2, t.heading3, t.heading4, t.heading5, t.heading6, t.heading], color: 'var(--text)', fontWeight: '600' },
  { tag: [t.strong], fontWeight: '600' },
  { tag: [t.emphasis], fontStyle: 'italic' },
  { tag: [t.link, t.url], color: 'var(--info)' },
  { tag: [t.monospace], color: 'var(--st-shared)' },
  { tag: [t.processingInstruction, t.meta, t.contentSeparator, t.quote], color: 'var(--text-3)' },
  { tag: [t.list], color: 'var(--text-2)' },
  { tag: [t.propertyName, t.definition(t.propertyName)], color: 'var(--st-linked)' },
  { tag: [t.string, t.special(t.string)], color: 'var(--text)' },
  { tag: [t.number, t.bool, t.null, t.atom], color: 'var(--st-variant)' },
  { tag: [t.comment, t.lineComment], color: 'var(--text-3)', fontStyle: 'italic' },
  { tag: [t.keyword, t.typeName, t.labelName], color: 'var(--st-plugin)' },
  { tag: [t.punctuation, t.separator, t.bracket], color: 'var(--text-3)' },
  { tag: t.invalid, color: 'var(--danger)' },
]);

export type CodeEditorProps = {
  value: string;
  language: 'markdown' | 'yaml';
  onChange: (value: string) => void;
  readOnly?: boolean;
  /** Cmd/Ctrl+S */
  onSave?: () => void;
  label?: string;
};

/**
 * CodeMirror 6. The document is owned by CodeMirror; `value` replaces it only when it differs from what is
 * there (a reload from disk), so typing never resets the cursor.
 */
export function CodeEditor({ value, language, onChange, readOnly = false, onSave, label = 'Editor' }: CodeEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const lang = useRef(new Compartment());
  const ro = useRef(new Compartment());
  const cbs = useRef({ onChange, onSave });
  useEffect(() => {
    cbs.current = { onChange, onSave };
  });

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          keymap.of([
            {
              key: 'Mod-s',
              preventDefault: true,
              run: () => {
                cbs.current.onSave?.();
                return true;
              },
            },
          ]),
          basicSetup,
          theme,
          syntaxHighlighting(highlight),
          EditorView.lineWrapping,
          lang.current.of(language === 'yaml' ? yaml() : markdown()),
          ro.current.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
          EditorView.contentAttributes.of({ 'aria-label': label }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) cbs.current.onChange(u.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = v;
    return () => {
      v.destroy();
      view.current = null;
    };
    // created once; later changes go through the effects below
  }, []);

  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } });
  }, [value]);

  useEffect(() => {
    view.current?.dispatch({ effects: lang.current.reconfigure(language === 'yaml' ? yaml() : markdown()) });
  }, [language]);

  useEffect(() => {
    view.current?.dispatch({ effects: ro.current.reconfigure([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]) });
  }, [readOnly]);

  return <div ref={host} className="code-editor h-full min-h-0 overflow-hidden" />;
}
