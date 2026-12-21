import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { usePreview } from '../components/PreviewDialog';
import type { AgentInfo } from '../types';
import { validateDescription, validateNewName } from './skill-data';

/**
 * "Nova skill": name, one-line description and owner (the shared folder or a writable agent). Checked here
 * with the server's rules, then planned and confirmed in the preview like every other write.
 */
export function NewSkillDialog({ agents, onClose, onCreated }: { agents: AgentInfo[]; onClose: () => void; onCreated: (name: string) => void }) {
  const preview = usePreview();
  const ref = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [owner, setOwner] = useState('shared');
  const [tried, setTried] = useState(false);
  const id = useId();

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  const nameError = validateNewName(name);
  const descError = validateDescription(description);
  const writable = agents.filter((a) => a.writable);

  return (
    <dialog
      ref={ref}
      className="preview-dialog m-auto w-[min(30rem,calc(100vw-2rem))] rounded-xl border border-line-strong bg-surface p-0 text-fg shadow-pop"
      aria-labelledby={`${id}-title`}
      onClose={onClose}
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (nameError || descError) return;
          const created = name;
          ref.current?.close();
          preview.open(
            { requests: [{ op: 'create', name: created, owner, description: description.trim() }] },
            { onDone: () => onCreated(created) },
          );
        }}
      >
        <header className="border-b border-line px-5 pt-4 pb-3.5">
          <h2 id={`${id}-title`} className="text-lg font-semibold tracking-[-0.015em]">
            Nova skill
          </h2>
          <p className="mt-1 text-xs text-fg-2">Cria a pasta com um SKILL.md inicial. A prévia mostra tudo antes de gravar.</p>
        </header>
        <div className="flex flex-col gap-4 px-5 py-4">
          <Field id={`${id}-name`} label="Nome" error={tried || name ? nameError : null} hint="Letras minúsculas, números e hífen, até 64 caracteres.">
            <input
              id={`${id}-name`}
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              spellCheck={false}
              autoComplete="off"
              placeholder="minha-skill"
              aria-invalid={(tried || name !== '') && nameError !== null}
              aria-describedby={`${id}-name-hint`}
              className="field w-full font-mono"
            />
          </Field>
          <Field id={`${id}-desc`} label="Descrição" error={tried || description ? descError : null} hint="Uma linha: quando o agente deve usar esta skill.">
            <input
              id={`${id}-desc`}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              autoComplete="off"
              aria-invalid={(tried || description !== '') && descError !== null}
              aria-describedby={`${id}-desc-hint`}
              className="field w-full"
            />
          </Field>
          <Field id={`${id}-owner`} label="Onde criar" error={null} hint={owner === 'shared' ? 'Em ~/.agents/skills; depois ative nos agentes que quiser.' : 'Só este agente enxerga a skill.'}>
            <select id={`${id}-owner`} value={owner} onChange={(e) => setOwner(e.target.value)} aria-describedby={`${id}-owner-hint`} className="field w-full">
              <option value="shared">Pasta compartilhada</option>
              {writable.map((a) => (
                <option key={a.id} value={a.id}>
                  Só no {a.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <footer className="flex items-center justify-end gap-2 border-t border-line bg-surface-2/50 px-5 py-3">
          <button type="button" className="btn btn-ghost" onClick={() => ref.current?.close()}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-primary">
            Ver prévia
          </button>
        </footer>
      </form>
    </dialog>
  );
}

function Field({ id, label, hint, error, children }: { id: string; label: string; hint: string; error: string | null; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium text-fg-2">
        {label}
      </label>
      {children}
      <p id={`${id}-hint`} className={`text-xs ${error ? 'text-danger' : 'text-fg-3'}`}>
        {error ?? hint}
      </p>
    </div>
  );
}
