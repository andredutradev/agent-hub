import { BookOpenText, Eye, EyeOff, FolderMinus, FolderPen, LoaderCircle, Package, Pencil, Save, Search, SquareArrowOutUpRight, SquarePen, Unlink, X } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { ApiError, post } from '../../api';
import { AgentIcon } from '../../components/AgentIcon';
import { CopyPathButton, editNote, OpenEditorButton } from '../../components/SkillPlace';
import { usePreview } from '../../components/PreviewDialog';
import { useToast } from '../../components/Toast';
import { plural } from '../../components/ui';
import { tildePath } from '../../preview';
import type { DraftFolder, Inventory, PackageSkill, PlaybookInfo } from '../../types';
import { ReadTab } from '../SkillDetail';
import { FEW, STATUS_LABEL, usesOf, type FolderStatus, type SkillRef, type Use } from './canvas-data';

/** The panel on the right: what is selected on the canvas. */
export function SidePanel({ title, kind, onClose, children, footer }: { title: string; kind: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  return (
    <aside className="canvas-side canvas-details right-0 w-[min(22rem,100%)] border-l" aria-label={`Detalhes de ${title}`}>
      <div className="flex items-start gap-3 border-b border-line py-3 pr-3 pl-4">
        <div className="min-w-0 flex-1">
          <h2 tabIndex={-1} data-panel-title className="text-base font-semibold tracking-[-0.01em] text-fg outline-none focus-visible:underline [overflow-wrap:anywhere]">{title}</h2>
          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-fg-2">{kind}</p>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Fechar detalhes" title="Fechar (Esc)">
          <X size={15} aria-hidden />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
      {footer && <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">{footer}</div>}
    </aside>
  );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="border-b border-line px-4 py-4 last:border-b-0">
    <h3 className="mb-2 text-xs font-medium text-fg-2">{title}</h3>
    {children}
  </section>
);

// ---------- skill ----------

/** Ticks the folders of the tab that hold a skill: the way to link without dragging. */
export function FolderChecks({ skill, folders, onToggle }: { skill: SkillRef; folders: DraftFolder[]; onToggle: (folderId: string, on: boolean) => void }) {
  if (folders.length === 0) return <p className="text-fg-2">Esta aba ainda não tem pastas. Use “Nova pasta” na barra de cima.</p>;
  return (
    <ul className="-mx-2 flex flex-col">
      {folders.map((f) => {
        const on = f.refs.some((r) => r.id === skill.id);
        return (
          <li key={f.id}>
            <label className="check-row">
              <input type="checkbox" checked={on} onChange={() => onToggle(f.id, !on)} />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{f.name}</span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}

const USE_LABEL: Record<Use['state'], string> = { off: 'Não usa', on: 'Em uso', shared: 'Em uso, pela pasta compartilhada', disabled: 'Desativada' };

function Uses({ skill, inv }: { skill: PackageSkill; inv: Inventory }) {
  const preview = usePreview();
  const uses = useMemo(() => usesOf(skill, inv), [skill, inv]);
  return (
    <ul className="flex flex-col gap-1">
      {uses.map((u) => {
        const agent = inv.agents.find((a) => a.id === u.target);
        const name = agent?.name ?? 'Pasta compartilhada';
        const canTurnOn = u.state === 'off' || u.state === 'disabled';
        return (
          <li key={u.target} className="flex min-h-9 items-center gap-2.5">
            {agent ? <AgentIcon id={agent.id} color={agent.color} size="sm" /> : <FolderPen size={14} className="mx-[3px] shrink-0 text-fg-2" aria-hidden />}
            <span className="min-w-0 flex-1">
              <span className="block text-fg">{name}</span>
              <span className={`block text-xs ${u.state === 'on' || u.state === 'shared' ? 'text-ok' : 'text-fg-3'}`}>{u.target === 'shared' && u.state === 'off' ? 'Não está nela' : USE_LABEL[u.state]}</span>
            </span>
            {canTurnOn && (
              <button type="button" className="btn btn-outline" aria-label={`Ativar ${skill.name}: ${name}`} onClick={() => preview.open({ requests: [{ op: 'activatePackage', skillId: skill.id, target: u.target }] })}>
                Ativar
              </button>
            )}
            {u.off && (
              <button type="button" className="btn btn-ghost" aria-label={`Desativar ${skill.name}: ${name}`} onClick={() => preview.open({ requests: [u.off!] })}>
                Desativar
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const Description = ({ skill }: { skill: PackageSkill }) =>
  skill.description ? <p className="border-b border-line px-4 py-4 text-pretty text-fg [overflow-wrap:anywhere]">{skill.description}</p> : null;

/** Who uses it, where it is, and its text. */
function SkillBody({ skill, inv }: { skill: PackageSkill; inv: Inventory | undefined }) {
  const note = editNote(skill.copy);
  return (
    <>
      {inv && (
        <Section title="Quem usa">
          <Uses skill={skill} inv={inv} />
        </Section>
      )}
      <Section title="Onde fica">
        <p className="font-mono text-xs select-all [overflow-wrap:anywhere]">{inv ? tildePath(skill.copy.path, inv.home) : skill.copy.path}</p>
        {note && <p className="mt-2 text-xs text-pretty text-fg-2">{note}</p>}
        <div className="mt-3">
          <CopyPathButton path={skill.copy.path} />
        </div>
      </Section>
      <Section title="SKILL.md">
        <ReadTab key={skill.id} copy={skill.copy} />
      </Section>
    </>
  );
}

/** Everything about a library skill, outside the canvas. */
export const SkillSections = ({ skill, inv }: { skill: PackageSkill; inv: Inventory }) => (
  <>
    <Description skill={skill} />
    <SkillBody skill={skill} inv={inv} />
  </>
);

export function SkillPanel({
  refName,
  skill,
  inv,
  links,
  folders,
  onSelect,
  onHide,
  onClose,
}: {
  refName: string;
  /** null: the reference is still written, but its skill is not on disk. */
  skill: PackageSkill | null;
  inv: Inventory | undefined;
  /** The objects it is linked to on this board. */
  links: { id: string; label: string }[];
  /** Work tab: the folders it can go into. */
  folders: ReactNode | null;
  onSelect: (nodeId: string) => void;
  onHide: () => void;
  onClose: () => void;
}) {
  return (
    <SidePanel
      title={skill?.name ?? refName}
      kind={skill ? `Skill de ${skill.package ?? `playbooks/${skill.playbook}`}` : 'Skill não encontrada'}
      onClose={onClose}
      footer={
        <>
          {skill && <OpenEditorButton copy={skill.copy} />}
          <button type="button" className="btn btn-ghost" onClick={onHide}>
            <EyeOff size={13} aria-hidden />
            {folders ? 'Tirar da aba' : 'Tirar do canva'}
          </button>
        </>
      }
    >
      {skill ? (
        <Description skill={skill} />
      ) : (
        <p className="border-b border-line px-4 py-4 text-pretty text-fg-2">
          Esta skill saiu da pasta de pacotes. A referência continua no playbook, e volta a funcionar se a skill voltar para o mesmo lugar.
        </p>
      )}
      {folders && <Section title="Pastas desta aba">{folders}</Section>}
      {links.length > 0 && !folders && (
        <Section title="Ligada a">
          <ul className="-mx-2 flex flex-col">
            {links.map((l) => (
              <li key={l.id}>
                <button type="button" className="check-row w-full text-left" onClick={() => onSelect(l.id)}>
                  {l.id.startsWith('pkg:') ? <Package size={14} className="shrink-0 text-fg-3" aria-hidden /> : <BookOpenText size={14} className="shrink-0 text-fg-3" aria-hidden />}
                  <span className="min-w-0 flex-1 truncate">{l.label}</span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {skill && <SkillBody skill={skill} inv={inv} />}
    </SidePanel>
  );
}

// ---------- package and playbook ----------

/** Skills of an object, each with a tick that shows it on the canvas. Long lists get a search. */
function ShowList({ refs, lost, shown, onShow, onHide, onPick }: { refs: SkillRef[]; lost: Set<string>; shown: Set<string>; onShow: (r: SkillRef[]) => void; onHide: (ids: string[]) => void; onPick: (r: SkillRef) => void }) {
  const [q, setQ] = useState('');
  const list = q ? refs.filter((r) => r.name.toLowerCase().includes(q.trim().toLowerCase())) : refs;
  const visible = list.filter((r) => shown.has(r.id)).length;
  return (
    <div className="px-4 py-4">
      {refs.length > FEW && (
        <label className="relative mb-3 block">
          <span className="sr-only">Buscar nas skills</span>
          <Search size={13} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-fg-3" aria-hidden />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Buscar em ${refs.length} skills`} className="field w-full pl-8" />
        </label>
      )}
      <div className="mb-1 flex min-h-8 items-center justify-between gap-2">
        <p className="num text-xs text-fg-2" aria-live="polite">
          {visible} de {list.length} no canva
        </p>
        <span className="flex gap-1">
          {visible < list.length && (
            <button type="button" className="btn btn-ghost" onClick={() => onShow(list)}>
              <Eye size={13} aria-hidden />
              Mostrar {q ? 'estas' : 'todas'}
            </button>
          )}
          {visible > 0 && (
            <button type="button" className="btn btn-ghost" onClick={() => onHide(list.map((r) => r.id))}>
              <EyeOff size={13} aria-hidden />
              Ocultar
            </button>
          )}
        </span>
      </div>
      {list.length === 0 && <p className="py-4 text-center text-fg-2">Nenhuma skill com esse nome.</p>}
      <ul className="-mx-2 flex flex-col">
        {list.map((r) => {
          const on = shown.has(r.id);
          return (
            <li key={r.id} className="flex items-center">
              <label className="check-row min-w-0 flex-1">
                <input type="checkbox" checked={on} onChange={() => (on ? onHide([r.id]) : onShow([r]))} />
                <span className="min-w-0 flex-1 truncate" title={r.name}>
                  {r.name}
                </span>
                {lost.has(r.id) && <span className="text-xs text-warn">não encontrada</span>}
              </label>
              <button type="button" className="btn btn-ghost" onClick={() => onPick(r)} aria-label={`Ver ${r.name}`}>
                Ver
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function OpenPlaybookButton({ name }: { name: string }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const Icon = busy ? LoaderCircle : SquareArrowOutUpRight;
  return (
    <button
      type="button"
      className="btn btn-outline"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        post(`/api/packages/playbooks/${encodeURIComponent(name)}/open-editor`)
          .catch((e: unknown) => toast({ kind: 'error', title: 'O VS Code não abriu', detail: e instanceof ApiError ? e.message : 'Tente de novo.' }))
          .finally(() => setBusy(false));
      }}
    >
      <Icon size={13} className={busy ? 'animate-spin' : ''} aria-hidden />
      Abrir no VS Code
    </button>
  );
}

export function ObjectPanel({
  title,
  group,
  playbook,
  refs,
  lost,
  shown,
  onShow,
  onHide,
  onPick,
  onEdit,
  onClose,
}: {
  title: string;
  group: string;
  playbook: PlaybookInfo | undefined;
  refs: SkillRef[];
  /** References whose skill is not on disk. */
  lost: Set<string>;
  shown: Set<string>;
  onShow: (r: SkillRef[]) => void;
  onHide: (ids: string[]) => void;
  onPick: (r: SkillRef) => void;
  /** Opens an editable playbook in a work tab. */
  onEdit: () => void;
  onClose: () => void;
}) {
  return (
    <SidePanel
      title={title}
      kind={playbook ? 'Playbook' : `Pacote de ${group}`}
      onClose={onClose}
      footer={
        playbook && (
          <>
            {playbook.editable && (
              <button type="button" className="btn btn-primary" onClick={onEdit}>
                <SquarePen size={13} aria-hidden />
                Editar em uma aba
              </button>
            )}
            <OpenPlaybookButton name={playbook.name} />
          </>
        )
      }
    >
      {playbook && (playbook.description || !playbook.editable) && (
        <div className="flex flex-col gap-2 border-b border-line px-4 py-4 text-pretty">
          {playbook.description && <p className="text-fg [overflow-wrap:anywhere]">{playbook.description}</p>}
          {!playbook.editable && <p className="text-xs text-fg-2">Este playbook foi escrito à mão. O painel mostra as skills citadas nele, mas não altera o texto.</p>}
        </div>
      )}
      {refs.length === 0 ? (
        <p className="px-4 py-4 text-pretty text-fg-2">{playbook ? 'Nenhuma skill da pasta de pacotes é citada aqui.' : 'Este pacote não tem nenhuma skill (nenhum SKILL.md onde os agentes procuram).'}</p>
      ) : (
        <ShowList refs={refs} lost={lost} shown={shown} onShow={onShow} onHide={onHide} onPick={onPick} />
      )}
    </SidePanel>
  );
}

// ---------- folder being put together ----------

export function FolderPanel({
  folder,
  status,
  lost,
  inside,
  onSave,
  onRename,
  onPick,
  onUnlink,
  onRemove,
  onClose,
}: {
  folder: DraftFolder;
  status: FolderStatus;
  /** References whose skill is not on disk. */
  lost: Set<string>;
  /** Skills whose files are in the folder itself: they cannot be unlinked here. */
  inside: Set<string>;
  onSave: () => void;
  onRename: () => void;
  onPick: (r: SkillRef) => void;
  onUnlink: (id: string) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const saved = status === 'saved';
  return (
    <SidePanel
      title={folder.name}
      kind={<span className={saved ? 'text-ok' : 'text-warn'}>{STATUS_LABEL[status]}</span>}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-primary" onClick={onSave} disabled={saved}>
            <Save size={13} aria-hidden />
            Salvar pasta
          </button>
          {folder.playbook !== null && status !== 'gone' ? (
            <OpenPlaybookButton name={folder.playbook} />
          ) : (
            <button type="button" className="btn btn-outline" onClick={onRename}>
              <Pencil size={13} aria-hidden />
              Nome e descrição
            </button>
          )}
          <button type="button" className="btn btn-ghost" onClick={onRemove}>
            <FolderMinus size={13} aria-hidden />
            Tirar da aba
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-2 border-b border-line px-4 py-4 text-pretty">
        {folder.description && <p className="text-fg [overflow-wrap:anywhere]">{folder.description}</p>}
        <p className="text-xs text-fg-2">
          {status === 'draft' && 'Só existe nesta aba. Salvar cria a pasta em playbooks, com um PLAYBOOK.md que lista as skills.'}
          {status === 'changed' && 'Salvar atualiza só a lista de skills do PLAYBOOK.md. O que você escreveu fora dela fica como está.'}
          {status === 'saved' && 'O PLAYBOOK.md tem estas mesmas skills. Para mudar o texto, abra no VS Code.'}
          {status === 'gone' && 'A pasta foi apagada, movida ou desfeita. Salvar cria de novo.'}
        </p>
      </div>
      <Section title={folder.refs.length ? plural(folder.refs.length, 'skill', 'skills') : 'Skills'}>
        {folder.refs.length === 0 && <p className="text-pretty text-fg-2">Arraste skills da lista e solte sobre a pasta, ou marque a pasta no detalhe de uma skill.</p>}
        <ul className="-mx-2 flex flex-col">
          {folder.refs.map((r) => (
            <li key={r.id} className="flex items-center">
              <button type="button" className="check-row min-w-0 flex-1 text-left" onClick={() => onPick(r)}>
                <span className="min-w-0 flex-1 truncate" title={r.name}>
                  {r.name}
                </span>
                {lost.has(r.id) && <span className="text-xs text-warn">não encontrada</span>}
              </button>
              {inside.has(r.id) ? (
                <span className="px-1.5 text-xs text-fg-3" title="Os arquivos da skill estão dentro desta pasta. Para desligar, tire-os de lá.">
                  nesta pasta
                </span>
              ) : (
                <button type="button" className="icon-btn" onClick={() => onUnlink(r.id)} aria-label={`Desligar ${r.name} da pasta`} title="Desligar da pasta">
                  <Unlink size={13} aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      </Section>
    </SidePanel>
  );
}
