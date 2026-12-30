import { Check, Copy, FolderOpen, LoaderCircle, SquareArrowOutUpRight } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, post } from '../api';
import { tildePath } from '../preview';
import { cellAction, hasSharedCopy } from '../screens/matrix-data';
import { copyState } from '../screens/tree-data';
import { STATE_META } from '../states';
import type { AgentInfo, Inventory, Skill, SkillCopy } from '../types';
import { AgentIcon } from './AgentIcon';
import { Popover } from './Popover';
import { StateBadge } from './StateBadge';
import { useToast } from './Toast';

/** Asks the server to open the copy's folder in VS Code (by id: the page never sends a path). */
export function useOpenEditor(): { busy: string | null; openEditor: (copyId: string) => void } {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const openEditor = useCallback(
    (copyId: string) => {
      setBusy(copyId);
      post(`/api/skills/${copyId}/open-editor`)
        .catch((e: unknown) => toast({ kind: 'error', title: 'O VS Code não abriu', detail: e instanceof ApiError ? e.message : 'Tente de novo.' }))
        .finally(() => setBusy(null));
    },
    [toast],
  );
  return { busy, openEditor };
}

export function OpenEditorButton({ copy, compact = false, label, quiet = false }: { copy: SkillCopy; compact?: boolean; label?: string; quiet?: boolean }) {
  const { busy, openEditor } = useOpenEditor();
  const Icon = busy ? LoaderCircle : SquareArrowOutUpRight;
  const icon = <Icon size={13} className={busy ? 'animate-spin' : ''} aria-hidden />;
  if (compact) {
    const name = `Abrir ${label ?? copy.name} no VS Code`;
    return (
      <button type="button" className="icon-btn" disabled={busy !== null || copy.realPath === null} onClick={() => openEditor(copy.id)} aria-label={name} title={name}>
        {icon}
      </button>
    );
  }
  return (
    <button type="button" className={`btn ${quiet ? 'btn-outline' : 'btn-primary'}`} disabled={busy !== null} onClick={() => openEditor(copy.id)}>
      {icon}
      Abrir no VS Code
    </button>
  );
}

export function CopyPathButton({ path }: { path: string }) {
  const toast = useToast();
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(false), 2000);
    return () => clearTimeout(t);
  }, [done]);
  const Icon = done ? Check : Copy;
  return (
    <button
      type="button"
      className="btn btn-outline"
      onClick={() =>
        navigator.clipboard.writeText(path).then(
          () => setDone(true),
          () => toast({ kind: 'error', title: 'Não foi possível copiar', detail: 'Selecione o caminho e copie à mão.' }),
        )
      }
    >
      <Icon size={13} aria-hidden />
      <span aria-live="polite">{done ? 'Copiado' : 'Copiar caminho'}</span>
    </button>
  );
}

/** What editing this folder outside the panel affects. */
export function editNote(c: SkillCopy): string | null {
  if (c.root.owner === 'packages') return 'Se a pasta veio de um repositório, uma atualização dele pode desfazer o que você editar.';
  if (c.root.plugin !== undefined || c.root.mode === 'read') return 'Esta pasta é mantida pelo app ou pelo plugin. Uma atualização pode desfazer o que você editar.';
  const s = copyState(c);
  if (s === 'external') return 'Editar aqui muda o projeto original.';
  if (s === 'shared' || s === 'linked') return 'Editar aqui muda a skill para todos os agentes que a usam.';
  return null;
}

function Place({ copy, home }: { copy: SkillCopy; home: string }) {
  const note = editNote(copy);
  const real = copy.realPath;
  return (
    <div className="[&+&]:mt-3 [&+&]:border-t [&+&]:border-line [&+&]:pt-3">
      <dl className="flex flex-col gap-2">
        <div>
          <dt className="text-xs text-fg-3">{copy.isLink ? 'Link em' : 'Guardada em'}</dt>
          <dd className="font-mono text-xs select-all [overflow-wrap:anywhere]">{tildePath(copy.path, home)}</dd>
        </div>
        {copy.isLink && (
          <div>
            <dt className="text-xs text-fg-3">Aponta para</dt>
            <dd className="font-mono text-xs select-all [overflow-wrap:anywhere]">
              {real === null ? <span className="text-danger">{copy.linkTarget ?? '?'} (não existe)</span> : tildePath(real, home)}
            </dd>
          </div>
        )}
      </dl>
      {real !== null && (
        <>
          {note && <p className="mt-2 text-xs text-pretty text-fg-2">{note}</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            <OpenEditorButton copy={copy} />
            <CopyPathButton path={real} />
          </div>
        </>
      )}
    </div>
  );
}

/** The popup of a matrix cell: what the state means here, where the skill is stored and how to edit it. */
export function CellPopover({
  inv,
  skill,
  agent,
  anchor,
  onClose,
  onDetail,
}: {
  inv: Inventory;
  skill: Skill;
  agent: AgentInfo;
  anchor: HTMLElement;
  onClose: () => void;
  onDetail: (name: string) => void;
}) {
  const cell = skill.cells[agent.id];
  const states = cell?.states ?? ['off'];
  const copies = (cell?.copyIds ?? []).flatMap((id) => skill.copies.find((c) => c.id === id) ?? []);
  const canTurnOn = cellAction(cell, agent, hasSharedCopy(skill)) === 'activate';
  return (
    <Popover
      anchor={anchor}
      onClose={onClose}
      title={
        <>
          {skill.name}
          <span className="mt-1 flex items-center gap-1.5 text-xs font-normal text-fg-2">
            <AgentIcon id={agent.id} color={agent.color} size="sm" />
            {agent.name}
          </span>
        </>
      }
    >
      {copies.map((c) => (
        <Place key={c.id} copy={c} home={inv.home} />
      ))}
      <ul className="mt-3 flex flex-col gap-2.5 border-t border-line pt-3">
        {states.map((s) => (
          <li key={s}>
            <StateBadge state={s} />
            <p className="mt-1 text-pretty text-fg-2">
              {s !== 'off'
                ? STATE_META[s].detail
                : canTurnOn
                  ? `O ${agent.name} não usa esta skill. Para ligar, use o interruptor ao lado.`
                  : `O ${agent.name} não tem cópia nem link desta skill.`}
            </p>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="btn btn-ghost mt-3 -ml-2.5"
        onClick={() => {
          onClose();
          onDetail(skill.name);
        }}
      >
        <FolderOpen size={13} aria-hidden />
        Ver todos os detalhes
      </button>
    </Popover>
  );
}
