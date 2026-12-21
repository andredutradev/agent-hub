import { CircleAlert, GitCompare, Lock, RotateCcw, Save } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError } from '../api';
import { eolOf, fromEditorText, toEditorText } from '../screens/skill-data';
import type { OpRequest } from '../types';
import { CodeEditor } from './lazy';
import { DiffView } from './DiffView';
import { usePreview } from './PreviewDialog';
import { useToast } from './Toast';

export type DiskFile = { content: string; hash: string };

export type Draft = {
  draft: string;
  setDraft: (s: string) => void;
  /** what the draft started from (its hash is the baseHash of the save) */
  base: DiskFile | null;
  /** the latest version read from disk */
  disk: DiskFile | null;
  dirty: boolean;
  /** dirty, and the disk moved on since the draft started */
  stale: boolean;
  /** drop local edits and take the disk version */
  reset: () => void;
  /** a fresh read of the disk (on save) */
  seeDisk: (f: DiskFile) => void;
};

/**
 * Draft of a file being edited. A clean draft follows the disk; a dirty one keeps its base, and when the disk
 * moves on it becomes `stale` (save would be refused with STALE: reload or compare first).
 */
export function useDraft(file: DiskFile | undefined): Draft {
  const [base, setBase] = useState<DiskFile | null>(null);
  const [draft, setDraft] = useState('');
  const [disk, setDisk] = useState<DiskFile | null>(null);

  const seeDisk = useCallback((f: DiskFile) => setDisk((cur) => (cur && cur.hash === f.hash ? cur : f)), []);

  useEffect(() => {
    if (file) seeDisk(file);
  }, [file, seeDisk]);

  // first read: the draft starts from it. Later: a clean draft follows the disk, and a draft equal to the disk
  // is clean again (after a save)
  useEffect(() => {
    if (!disk) return;
    if (!base) {
      setBase(disk);
      setDraft(disk.content);
      return;
    }
    if (disk.hash === base.hash) return;
    if (draft === base.content || draft === disk.content) {
      setBase(disk);
      setDraft(disk.content);
    }
  }, [disk, base, draft]);

  const reset = useCallback(() => {
    if (!disk) return;
    setBase(disk);
    setDraft(disk.content);
  }, [disk]);

  const dirty = base !== null && draft !== base.content;
  const stale = dirty && disk !== null && base !== null && disk.hash !== base.hash;
  return { draft, setDraft, base, disk, dirty, stale, reset, seeDisk };
}

export const DISCARD_CONFIRM = 'Há alterações não salvas. Descartar?';

/**
 * Editor with save (through the preview), the stale banner ("O arquivo mudou no disco": Recarregar / Comparar)
 * and a read-only mode with its reason. Cmd/Ctrl+S saves.
 */
export function EditPane({
  d,
  language,
  readOnly,
  label,
  fetchDisk,
  request,
  onSaved,
}: {
  d: Draft;
  language: 'markdown' | 'yaml';
  /** why the file cannot be edited here (shown above the editor); undefined = editable */
  readOnly?: string | undefined;
  label: string;
  fetchDisk: () => Promise<DiskFile>;
  request: (content: string, baseHash: string) => OpRequest;
  onSaved?: () => void;
}) {
  const preview = usePreview();
  const toast = useToast();
  const [comparing, setComparing] = useState(false);
  // R26: CodeMirror works with LF; the draft keeps the file's own separator (a CRLF file stays CRLF, and undoing
  // every edit gives back the exact original, so the draft is clean again)
  const eol = eolOf(d.base?.content ?? '');
  const editorText = useMemo(() => toEditorText(d.draft), [d.draft]);
  const { setDraft } = d;
  const onEditorChange = useCallback((s: string) => setDraft(fromEditorText(s, eol)), [setDraft, eol]);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (!d.stale) setComparing(false);
  }, [d.stale]);

  const save = async () => {
    if (readOnly || !d.dirty || !d.base || d.stale || checking) return;
    const { draft, base } = d;
    setChecking(true);
    try {
      // the disk may have changed without an event reaching us: check before planning
      const fresh = await fetchDisk();
      d.seeDisk(fresh);
      if (fresh.hash !== base.hash) return;
      preview.open({ requests: [request(draft, base.hash)] }, { onDone: () => onSaved?.() });
    } catch (e) {
      toast({ kind: 'error', title: 'Não foi possível conferir o arquivo no disco', detail: e instanceof ApiError ? e.message : String(e) });
    } finally {
      setChecking(false);
    }
  };

  const reload = () => {
    if (!d.dirty || window.confirm('Descartar suas alterações e carregar a versão do disco?')) d.reset();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {readOnly ? (
        <p className="flex items-center gap-1.5 rounded-md border border-line bg-surface-2 px-3 py-2 text-sm text-fg-2" role="note">
          <Lock size={13} className="shrink-0" aria-hidden />
          {readOnly}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-primary" onClick={save} disabled={!d.dirty || d.stale || checking}>
            <Save size={13} aria-hidden />
            Salvar
          </button>
          <button type="button" className="btn btn-ghost" onClick={reload} disabled={!d.dirty}>
            Descartar
          </button>
          <span className="text-xs text-fg-3" aria-live="polite">
            {d.dirty ? 'Alterações não salvas · a prévia mostra o que será gravado' : 'Sem alterações'}
          </span>
          <span className="ml-auto hidden text-2xs text-fg-3 sm:inline">
            <span className="kbd">⌘S</span> salva
          </span>
        </div>
      )}

      {d.stale && d.disk && (
        <div className="warn-block rounded-lg px-3.5 py-3" role="alert">
          <p className="flex items-center gap-1.5 font-medium text-fg">
            <CircleAlert size={14} className="text-warn" aria-hidden />O arquivo mudou no disco
          </p>
          <p className="mt-0.5 text-sm text-fg-2">Outro programa gravou este arquivo depois que você começou a editar. Salvar agora apagaria essa mudança.</p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button type="button" className="btn btn-outline" onClick={reload}>
              <RotateCcw size={13} aria-hidden />
              Recarregar
            </button>
            <button type="button" className="btn btn-outline" aria-pressed={comparing} onClick={() => setComparing((c) => !c)}>
              <GitCompare size={13} aria-hidden />
              {comparing ? 'Fechar comparação' : 'Comparar'}
            </button>
          </div>
        </div>
      )}

      {comparing && d.disk ? (
        <DiffView a={d.disk.content} b={d.draft} labelA="No disco" labelB="Seu texto" />
      ) : (
        <div className="min-h-[24rem] flex-1 overflow-hidden rounded-lg border border-line">
          <CodeEditor value={editorText} language={language} onChange={onEditorChange} readOnly={readOnly !== undefined} onSave={save} label={label} />
        </div>
      )}
    </div>
  );
}
