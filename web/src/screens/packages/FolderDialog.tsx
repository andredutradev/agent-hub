import { useEffect, useId, useRef, useState } from 'react';
import { slug } from './canvas-data';

/** Name and description of a new folder (or of one not saved yet). Nothing is written to disk here. */
export function FolderDialog({ initial, taken, onSubmit, onClose }: { initial?: { name: string; description: string }; taken: Set<string>; onSubmit: (name: string, description: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [tried, setTried] = useState(false);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  const final = slug(name).replace(/-+$/, '');
  const error = final === '' ? 'Dê um nome para a pasta.' : taken.has(final) ? 'Já existe uma pasta com este nome.' : null;
  const showError = error !== null && (tried || (final !== '' && taken.has(final)));
  return (
    <dialog ref={ref} className="preview-dialog m-auto w-[min(30rem,calc(100vw-2rem))] rounded-xl border border-line-strong bg-surface p-0 text-fg shadow-pop" aria-labelledby={`${id}-t`} onClose={onClose}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (error) return;
          onSubmit(final, description.trim());
          ref.current?.close();
        }}
      >
        <header className="border-b border-line px-5 pt-4 pb-3.5">
          <h2 id={`${id}-t`} className="text-lg font-semibold tracking-[-0.015em]">
            {initial ? 'Nome e descrição' : 'Nova pasta'}
          </h2>
          <p className="mt-1 text-xs text-fg-2">Fica como rascunho nesta aba até você salvar.</p>
        </header>
        <div className="flex flex-col gap-4 px-5 py-4">
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-n`} className="text-xs font-medium text-fg-2">
              Nome
            </label>
            <input id={`${id}-n`} autoFocus value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" spellCheck={false} placeholder="página de vendas" className="field" aria-invalid={showError} aria-describedby={`${id}-nh`} />
            <p id={`${id}-nh`} className={`text-xs ${showError ? 'text-danger' : 'text-fg-3'}`}>
              {showError ? error : final ? `A pasta vai se chamar ${final}` : 'Espaços e acentos são ajustados sozinhos.'}
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-d`} className="text-xs font-medium text-fg-2">
              Descrição (opcional)
            </label>
            <input id={`${id}-d`} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} autoComplete="off" placeholder="Para que serve este conjunto" className="field" />
          </div>
        </div>
        <footer className="flex items-center justify-end gap-2 border-t border-line bg-surface-2/50 px-5 py-3">
          <button type="button" className="btn btn-ghost" onClick={() => ref.current?.close()}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-primary">
            {initial ? 'Aplicar' : 'Criar pasta'}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
