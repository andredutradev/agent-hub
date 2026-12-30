import {
  ArrowUpFromLine,
  BookOpen,
  ChevronDown,
  Copy,
  FileCode2,
  FileText,
  FileX,
  FolderInput,
  GitCompare,
  History,
  Lock,
  PencilLine,
  RotateCcw,
  SquarePen,
  Trash2,
  TriangleAlert,
  Undo2,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { get } from '../api';
import { AgentIcon } from '../components/AgentIcon';
import { DiffView } from '../components/DiffView';
import { EditPane, useDraft } from '../components/EditPane';
import { Markdown } from '../components/lazy';
import { usePreview } from '../components/PreviewDialog';
import { OpenEditorButton } from '../components/SkillPlace';
import { StateBadge } from '../components/StateBadge';
import { EmptyState, ErrorState, Tag, fullDate, plural, relativeTime } from '../components/ui';
import { mayLeave, useLeaveGuard } from '../nav';
import { tildePath } from '../preview';
import { JOURNAL_STATUS } from '../status';
import type { AgentInfo, DiffView as DiffData, FileListItem, FileView, Inventory, JournalFile, JournalSummary, OpRequest, Skill, SkillCopy } from '../types';
import { useApi } from '../useApi';
import { ORIGIN_META, skillOrigin } from './matrix-data';
import {
  MAX_EDITABLE,
  compareCandidates,
  copyActions,
  editorLanguage,
  isTextFile,
  journalTouches,
  mapLimit,
  primaryCopy,
  validateNewName,
  type Availability,
  type CopyActions,
} from './skill-data';
import { formatBytes } from './maint-data';

// ---------- selection (kept with the screen, in sessionStorage) ----------

const KEY = 'agent-hub.skill';
export function loadSelectedSkill(): string | null {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}
export function saveSelectedSkill(name: string | null): void {
  try {
    if (name === null) sessionStorage.removeItem(KEY);
    else sessionStorage.setItem(KEY, name);
  } catch {
    /* storage blocked */
  }
}

// ---------- drawer ----------

/**
 * The detail of one skill: a panel on the right over the matrix on wide screens, the whole screen on narrow
 * ones. Esc closes it (unless a dialog is open); unsaved edits are confirmed first.
 */
/** The panel over the right side: focus goes in and comes back, Esc and the backdrop close it. */
export function DrawerShell({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const panel = useRef<HTMLElement>(null);
  const opener = useRef<Element | null>(null);

  useEffect(() => {
    opener.current = document.activeElement;
    panel.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus({ preventScroll: true });
    return () => {
      const el = opener.current;
      if (el instanceof HTMLElement && el.isConnected) el.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      if (mayLeave()) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const close = () => {
    if (mayLeave()) onClose();
  };

  return createPortal(
    <>
      <div className="drawer-backdrop fixed inset-0 z-40 hidden lg:block" onClick={close} aria-hidden />
      <aside
        ref={panel}
        className="drawer fixed inset-0 z-40 flex flex-col bg-surface lg:left-auto lg:w-[min(46rem,calc(100vw-20rem))] lg:border-l lg:border-line-strong lg:shadow-pop"
        aria-label={label}
      >
        {children}
      </aside>
    </>,
    document.body,
  );
}

export function SkillDrawer({ inv, name, onClose, onSelect }: { inv: Inventory; name: string; onClose: () => void; onSelect: (name: string) => void }) {
  const skill = inv.skills.find((s) => s.name === name);
  const close = () => {
    if (mayLeave()) onClose();
  };
  return (
    <DrawerShell label={`Detalhe da skill ${name}`} onClose={onClose}>
      {skill ? (
        <Detail key={skill.name} inv={inv} skill={skill} onClose={close} onSelect={onSelect} />
      ) : (
        <>
          <DrawerTop title={name} onClose={close} />
          <EmptyState
            icon={FileX}
            title="Esta skill não existe mais"
            action={
              <button type="button" className="btn btn-outline" onClick={close}>
                Fechar
              </button>
            }
          >
            Ela foi removida ou renomeada. Escolha outra na lista.
          </EmptyState>
        </>
      )}
    </DrawerShell>
  );
}

export function DrawerTop({ title, onClose, children }: { title: string; onClose: () => void; children?: ReactNode }) {
  return (
    <div className="flex items-start gap-3 border-b border-line px-5 pt-4 pb-3">
      <div className="min-w-0 flex-1">
        <h2 tabIndex={-1} data-autofocus className="text-lg font-semibold tracking-[-0.015em] text-fg outline-none [overflow-wrap:anywhere]">
          {title}
        </h2>
        {children}
      </div>
      <button type="button" className="btn btn-ghost size-7 shrink-0 justify-center p-0" onClick={onClose} aria-label="Fechar detalhe" title="Fechar (Esc)">
        <X size={15} aria-hidden />
      </button>
    </div>
  );
}

// ---------- detail ----------

type Tab = 'read' | 'edit' | 'files' | 'compare' | 'history';
const TABS: { id: Tab; label: string; icon: LucideIcon }[] = [
  { id: 'read', label: 'Ler', icon: BookOpen },
  { id: 'edit', label: 'Editar', icon: SquarePen },
  { id: 'files', label: 'Arquivos', icon: FileText },
  { id: 'compare', label: 'Comparar', icon: GitCompare },
  { id: 'history', label: 'Histórico', icon: History },
];

const ownerLabel = (c: SkillCopy, agents: AgentInfo[]) =>
  c.root.owner === 'shared' ? 'Compartilhada' : (agents.find((a) => a.id === c.root.owner)?.name ?? c.root.owner);

function Detail({ inv, skill, onClose, onSelect }: { inv: Inventory; skill: Skill; onClose: () => void; onSelect: (name: string) => void }) {
  const [copyId, setCopyId] = useState(() => primaryCopy(skill)?.id ?? '');
  const copy = skill.copies.find((c) => c.id === copyId) ?? primaryCopy(skill);
  const [tab, setTab] = useState<Tab>('read');
  const [editRel, setEditRel] = useState('SKILL.md');
  const candidates = useMemo(() => compareCandidates(skill), [skill]);
  const tabs = TABS.filter((t) => t.id !== 'compare' || candidates.length > 0);
  const current = tabs.some((t) => t.id === tab) ? tab : 'read';
  const tabsId = useId();

  const go = (t: Tab, opts: { force?: boolean } = {}) => {
    if (t === current) return;
    if (!opts.force && current === 'edit' && !mayLeave()) return;
    setTab(t);
  };
  const pickCopy = (id: string) => {
    if (id === copy?.id || !mayLeave()) return;
    setCopyId(id);
    setEditRel('SKILL.md');
    if (current === 'edit') setTab('read');
  };

  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = tabs.findIndex((t) => t.id === current);
    const next = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const t = tabs[(next + tabs.length) % tabs.length]!;
    go(t.id);
    document.getElementById(`${tabsId}-${t.id}`)?.focus();
  };

  if (!copy) {
    return (
      <>
        <DrawerTop title={skill.name} onClose={onClose} />
        <EmptyState icon={FileX} title="Nenhuma cópia encontrada" />
      </>
    );
  }
  const actions = copyActions(skill, copy, inv.agents);
  const origin = skillOrigin(skill);

  return (
    <>
      <DrawerTop title={skill.name} onClose={onClose}>
        <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-fg-2">
          <span>{ORIGIN_META[origin].label}</span>
          <span className="text-fg-3" aria-hidden>
            ·
          </span>
          <span>{plural(skill.copies.length, 'cópia', 'cópias')}</span>
          {actions.readOnly && <Tag icon={Lock}>somente leitura</Tag>}
        </p>
      </DrawerTop>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-col gap-4 px-5 py-4">
          {skill.copies.length > 1 && <CopyPicker skill={skill} copy={copy} agents={inv.agents} home={inv.home} onPick={pickCopy} />}
          <Facts key={copy.id} skill={skill} copy={copy} inv={inv} />
          <Actions
            skill={skill}
            copy={copy}
            actions={actions}
            inv={inv}
            canCompare={candidates.length > 0}
            onCompare={() => go('compare')}
            onSelect={onSelect}
          />
        </div>

        <div className="sticky top-0 z-[2] border-y border-line bg-surface px-5">
          <div role="tablist" aria-label="Seções da skill" className="-mb-px flex gap-1 overflow-x-auto" onKeyDown={onTabKey}>
            {tabs.map((t) => (
              <button
                key={t.id}
                id={`${tabsId}-${t.id}`}
                type="button"
                role="tab"
                aria-selected={current === t.id}
                aria-controls={`${tabsId}-panel`}
                tabIndex={current === t.id ? 0 : -1}
                className="tab"
                onClick={() => go(t.id)}
              >
                <t.icon size={13} aria-hidden />
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${current}`} className="px-5 py-4">
          {current === 'read' && <ReadTab key={copy.id} copy={copy} />}
          {current === 'edit' && (
            <EditTab
              key={`${copy.id}:${editRel}`}
              copy={copy}
              rel={editRel}
              actions={actions}
              skillName={skill.name}
              onSaved={() => {
                setEditRel('SKILL.md');
                go('read', { force: true });
              }}
            />
          )}
          {current === 'files' && (
            <FilesTab
              key={copy.id}
              copy={copy}
              onOpen={(rel) => {
                if (!mayLeave()) return;
                setEditRel(rel);
                setTab('edit');
              }}
            />
          )}
          {current === 'compare' && <CompareTab skill={skill} candidates={candidates} copy={copy} agents={inv.agents} home={inv.home} />}
          {current === 'history' && <HistoryTab skill={skill} />}
        </div>
      </div>
    </>
  );
}

function CopyPicker({ skill, copy, agents, home, onPick }: { skill: Skill; copy: SkillCopy; agents: AgentInfo[]; home: string; onPick: (id: string) => void }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-2xs font-medium text-fg-3">Cópia</legend>
      <div className="flex flex-wrap gap-1.5">
        {skill.copies.map((c) => (
          <label key={c.id} className="copy-option" title={tildePath(c.path, home)}>
            <input type="radio" name="copy" className="sr-only" checked={c.id === copy.id} onChange={() => onPick(c.id)} />
            {c.root.owner === 'shared' ? null : (
              <AgentIcon id={c.root.owner} color={agents.find((a) => a.id === c.root.owner)?.color} size="sm" />
            )}
            <span>{ownerLabel(c, agents)}</span>
            {c.root.plugin && <span className="text-fg-3">plugin</span>}
            {c.isLink && <span className="text-fg-3">link</span>}
            {c.root.mode === 'read' && !c.root.plugin && <span className="text-fg-3">somente leitura</span>}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Facts({ skill, copy, inv }: { skill: Skill; copy: SkillCopy; inv: Inventory }) {
  const files = useApi(() => (copy.realPath === null ? Promise.resolve([]) : get<FileListItem[]>(`/api/skills/${copy.id}/files`)));
  const size = files.data?.reduce((n, f) => n + f.size, 0);
  const t = (p: string) => tildePath(p, inv.home);
  return (
    <dl className="facts grid grid-cols-1 gap-x-4 gap-y-0.5 sm:grid-cols-[8.5rem_1fr] sm:gap-y-2 text-sm">
      <dt>Caminho</dt>
      <dd className="flex items-start gap-2">
        <span className="min-w-0 pt-0.5 font-mono text-xs">{t(copy.path)}</span>
        <OpenEditorButton copy={copy} compact label={skill.name} />
      </dd>
      {copy.isLink && (
        <>
          <dt>Aponta para</dt>
          <dd className="font-mono text-xs">
            {copy.realPath === null ? <span className="text-danger">{copy.linkTarget ?? '?'} (não existe)</span> : t(copy.realPath)}
            {copy.external && <span className="ml-2 font-sans text-2xs text-fg-3">fora das pastas de agentes</span>}
          </dd>
        </>
      )}
      {!copy.isLink && copy.realPath !== null && copy.realPath !== copy.path && (
        <>
          <dt>Caminho real</dt>
          <dd className="font-mono text-xs">{t(copy.realPath)}</dd>
        </>
      )}
      <dt>Tamanho</dt>
      <dd className="num">
        {copy.realPath === null
          ? '—'
          : size === undefined
            ? <span className="skeleton inline-block h-3 w-20 align-middle" />
            : `${formatBytes(size)} · ${plural(files.data!.length, 'arquivo', 'arquivos')}`}
      </dd>
      <dt>Quem enxerga</dt>
      <dd className="flex flex-wrap gap-x-4 gap-y-1.5">
        {inv.agents.map((a) => (
          <span key={a.id} className="inline-flex items-center gap-1.5">
            <AgentIcon id={a.id} color={a.color} size="sm" />
            <span className="text-fg-2">{a.name}</span>
            {(skill.cells[a.id]?.states ?? ['off']).map((s) => (
              <StateBadge key={s} state={s} compact />
            ))}
          </span>
        ))}
      </dd>
      {copy.frontmatter.errors.length > 0 && (
        <>
          <dt>Frontmatter</dt>
          <dd className="flex items-start gap-1.5 text-warn">
            <TriangleAlert size={13} className="mt-0.5 shrink-0" aria-hidden />
            {copy.frontmatter.errors.map(fmError).join('; ')}
          </dd>
        </>
      )}
      {copy.frontmatter.name && copy.frontmatter.name !== skill.name && (
        <>
          <dt>Nome no arquivo</dt>
          <dd className="flex items-start gap-1.5 text-warn">
            <TriangleAlert size={13} className="mt-0.5 shrink-0" aria-hidden />
            O SKILL.md diz <code className="font-mono text-xs">name: {copy.frontmatter.name}</code>, diferente do nome da pasta
          </dd>
        </>
      )}
      {skill.lockTracked && (
        <>
          <dt>Instalada por</dt>
          <dd className="text-fg-2">npx skills (.skill-lock.json); mudanças aqui deixam o lock dessincronizado</dd>
        </>
      )}
    </dl>
  );
}

const FM_ERRORS: Record<string, string> = {
  'missing frontmatter': 'sem frontmatter',
  'invalid yaml': 'YAML inválido',
  'missing name': 'falta name',
  'missing description': 'falta description',
};
const fmError = (e: string) => FM_ERRORS[e] ?? e;


// ---------- actions ----------

function Actions({
  skill,
  copy,
  actions,
  inv,
  canCompare,
  onCompare,
  onSelect,
}: {
  skill: Skill;
  copy: SkillCopy;
  actions: CopyActions;
  inv: Inventory;
  canCompare: boolean;
  onCompare: () => void;
  onSelect: (name: string) => void;
}) {
  const preview = usePreview();
  const [renaming, setRenaming] = useState(false);
  const name = (id: string) => (id === 'shared' ? 'a pasta compartilhada' : (inv.agents.find((a) => a.id === id)?.name ?? id));
  // an action may move, rename or remove the copy being edited: unsaved edits are confirmed first (I2)
  const run = (req: OpRequest, onDone?: () => void) => {
    if (!mayLeave()) return;
    preview.open({ requests: [req] }, onDone ? { onDone } : {});
  };
  const copyMenu = actions.copyTo.length > 0 && (
    <Menu icon={Copy} label="Copiar para…">
      {actions.copyTo.map((t) => (
        <MenuItem key={t.target} a={t} onClick={() => run({ op: 'copyTo', copyId: copy.id, agent: t.target })}>
          {t.target === 'shared' ? 'Pasta compartilhada' : name(t.target)}
        </MenuItem>
      ))}
    </Menu>
  );

  useEffect(() => setRenaming(false), [copy.id]);

  const readOnlyNote = actions.readOnly && (
    <p className="flex items-center gap-1.5 text-sm text-fg-3">
      <Lock size={13} aria-hidden />
      {copy.root.plugin
        ? 'Vem de um plugin: para mudar, ative ou desative o plugin. Para editar, copie para um agente.'
        : 'Esta cópia está numa pasta somente leitura; o painel não a altera. Para editar, copie para um agente.'}
    </p>
  );

  return (
    <div className="flex flex-col gap-2">
      {readOnlyNote}
      <div className="flex flex-wrap items-center gap-1.5" role="toolbar" aria-label="Ações da skill">
        {actions.promote && (
          <ActionButton icon={ArrowUpFromLine} a={actions.promote} onClick={() => run({ op: 'promote', copyId: copy.id })}>
            Promover para compartilhada
          </ActionButton>
        )}
        {actions.makeOwn.map((m) => (
          <ActionButton key={m.agent} icon={FolderInput} a={m} onClick={() => run({ op: 'makeOwn', skill: skill.name, agent: m.agent })}>
            Tornar própria do {name(m.agent)}
          </ActionButton>
        ))}
        {copyMenu}
        {canCompare && (
          <ActionButton icon={GitCompare} a={{ enabled: true }} onClick={onCompare}>
            Comparar
          </ActionButton>
        )}
        {!actions.readOnly && (
          <>
            <ActionButton icon={PencilLine} a={actions.rename} onClick={() => setRenaming((r) => !r)} pressed={renaming}>
              Renomear
            </ActionButton>
            <ActionButton icon={Trash2} a={actions.remove} danger onClick={() => run({ op: 'remove', copyId: copy.id })}>
              Remover
            </ActionButton>
          </>
        )}
      </div>
      {renaming && (
        <RenameForm
          current={skill.name}
          onCancel={() => setRenaming(false)}
          onSubmit={(newName) => run({ op: 'rename', copyId: copy.id, newName }, () => onSelect(newName))}
        />
      )}
    </div>
  );
}

/** Disabled actions stay focusable (aria-disabled) so the reason in the tooltip can be read. */
function ActionButton({
  icon: Icon,
  a,
  onClick,
  danger = false,
  pressed,
  children,
}: {
  icon: LucideIcon;
  a: Availability;
  onClick: () => void;
  danger?: boolean;
  pressed?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`btn btn-outline ${danger ? 'btn-danger' : ''}`}
      aria-disabled={!a.enabled}
      aria-pressed={pressed}
      title={a.reason}
      onClick={() => a.enabled && onClick()}
    >
      <Icon size={13} aria-hidden />
      {children}
      {a.reason && <span className="sr-only">: {a.reason}</span>}
    </button>
  );
}

function Menu({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current?.open && !ref.current.contains(e.target as Node)) ref.current.open = false;
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);
  return (
    <details
      ref={ref}
      className="menu relative"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && ref.current?.open) {
          e.preventDefault();
          ref.current.open = false;
          ref.current.querySelector('summary')?.focus();
        }
      }}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('[role="menuitem"]') && ref.current) ref.current.open = false;
      }}
    >
      <summary className="btn btn-outline list-none">
        <Icon size={13} aria-hidden />
        {label}
        <ChevronDown size={12} className="text-fg-3" aria-hidden />
      </summary>
      <div role="menu" className="absolute top-full left-0 z-10 mt-1 flex min-w-52 flex-col rounded-lg border border-line-strong bg-surface-2 p-1 shadow-pop">
        {children}
      </div>
    </details>
  );
}

function MenuItem({ a, onClick, children }: { a: Availability; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="menuitem"
      aria-disabled={!a.enabled}
      title={a.reason}
      className="menu-item"
      onClick={() => a.enabled && onClick()}
    >
      <span>{children}</span>
      {a.reason && <span className="block text-2xs text-fg-3">{a.reason}</span>}
    </button>
  );
}

function RenameForm({ current, onCancel, onSubmit }: { current: string; onCancel: () => void; onSubmit: (name: string) => void }) {
  const [value, setValue] = useState(current);
  const [touched, setTouched] = useState(false);
  const error = validateNewName(value, current);
  const id = useId();
  return (
    <form
      className="flex flex-col gap-1.5 rounded-lg border border-line bg-surface-2 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        setTouched(true);
        if (!error) onSubmit(value);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      <label htmlFor={id} className="text-xs font-medium text-fg-2">
        Novo nome
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={id}
          autoFocus
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setTouched(true);
          }}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={touched && error !== null}
          aria-describedby={`${id}-hint`}
          className="field min-w-0 flex-1 font-mono"
        />
        <button type="submit" className="btn btn-primary" disabled={error !== null}>
          Renomear
        </button>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          Cancelar
        </button>
      </div>
      <p id={`${id}-hint`} className={`text-xs ${touched && error ? 'text-danger' : 'text-fg-3'}`}>
        {touched && error ? error : 'Renomeia a pasta, o name: do SKILL.md e os links que apontam para ela.'}
      </p>
    </form>
  );
}

// ---------- tabs ----------

const fileUrl = (copyId: string, rel: string) => `/api/skills/${copyId}/file?rel=${encodeURIComponent(rel)}`;

export function ReadTab({ copy }: { copy: SkillCopy }) {
  const file = useApi(() => get<FileView>(fileUrl(copy.id, 'SKILL.md')));
  if (copy.realPath === null) {
    return (
      <EmptyState icon={FileX} title="O link está quebrado">
        O destino deste link não existe; não há o que mostrar.
      </EmptyState>
    );
  }
  if (file.error && !file.data) {
    if (file.error.status === 404) {
      return (
        <EmptyState icon={FileX} title="Esta pasta não tem SKILL.md">
          Sem SKILL.md o agente não reconhece a pasta como skill.
        </EmptyState>
      );
    }
    return <ErrorState error={file.error} onRetry={file.reload} />;
  }
  if (!file.data) return <LinesSkeleton />;
  return <Markdown text={file.data.content} />;
}

function EditTab({
  copy,
  rel,
  actions,
  skillName,
  onSaved,
}: {
  copy: SkillCopy;
  rel: string;
  actions: CopyActions;
  skillName: string;
  onSaved: () => void;
}) {
  const url = fileUrl(copy.id, rel);
  const file = useApi(() => get<FileView>(url));
  const d = useDraft(file.data);
  useLeaveGuard(d.dirty);

  if (copy.realPath === null) return <EmptyState icon={FileX} title="O link está quebrado" />;
  if (file.error && !file.data) {
    if (file.error.code === 'TOO_LARGE') return <ReadOnlyNote>Arquivo maior que 1 MB: abra-o no seu editor.</ReadOnlyNote>;
    if (file.error.status === 404) return <EmptyState icon={FileX} title={`${rel} não existe nesta cópia`} />;
    return <ErrorState error={file.error} onRetry={file.reload} />;
  }
  if (!file.data) return <LinesSkeleton />;

  const readOnly = file.data.masked
    ? 'Arquivo com segredos mascarados; edite fora do painel'
    : !actions.edit.enabled
      ? actions.edit.reason
      : file.data.content.length > MAX_EDITABLE
        ? 'Arquivo grande demais para editar aqui'
        : undefined;

  return (
    <div className="flex flex-col gap-2">
      <p className="flex items-center gap-1.5 text-xs text-fg-2">
        <FileCode2 size={13} aria-hidden />
        <span className="font-mono text-fg">{rel}</span>
        {copy.external && !readOnly && <span className="text-fg-3">· fica num repositório: a prévia pede confirmação</span>}
      </p>
      <EditPane
        d={d}
        language={editorLanguage(rel)}
        readOnly={readOnly}
        label={`Conteúdo de ${rel} de ${skillName}`}
        fetchDisk={() => get<FileView>(url)}
        request={(content, baseHash) => ({ op: 'editFile', copyId: copy.id, relPath: rel, content, baseHash })}
        onSaved={onSaved}
      />
    </div>
  );
}

function ReadOnlyNote({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-center gap-1.5 rounded-md border border-line bg-surface-2 px-3 py-2 text-sm text-fg-2" role="note">
      <Lock size={13} aria-hidden />
      {children}
    </p>
  );
}

function FilesTab({ copy, onOpen }: { copy: SkillCopy; onOpen: (rel: string) => void }) {
  const files = useApi(() => (copy.realPath === null ? Promise.resolve([]) : get<FileListItem[]>(`/api/skills/${copy.id}/files`)));
  if (files.error && !files.data) return <ErrorState error={files.error} onRetry={files.reload} />;
  if (!files.data) return <LinesSkeleton />;
  if (files.data.length === 0) return <EmptyState icon={FileText} title="Nenhum arquivo" />;
  return (
    <ul className="flex flex-col overflow-hidden rounded-lg border border-line" aria-label="Arquivos da skill">
      {files.data.map((f) => {
        const openable = isTextFile(f.relPath) && f.size <= MAX_EDITABLE;
        return (
          <li key={f.relPath} className="flex items-center gap-3 border-line px-3 py-1.5 not-first:border-t">
            <FileText size={13} className="shrink-0 text-fg-3" aria-hidden />
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-fg" title={f.relPath}>
              {f.relPath}
            </span>
            <span className="num shrink-0 text-xs text-fg-3">{formatBytes(f.size)}</span>
            {openable ? (
              <button type="button" className="btn btn-ghost h-6 px-2 text-xs" onClick={() => onOpen(f.relPath)}>
                Abrir
              </button>
            ) : (
              <span className="w-12 shrink-0 text-right text-2xs text-fg-3" title={f.size > MAX_EDITABLE ? 'Maior que 1 MB' : 'Não é texto'}>
                {f.size > MAX_EDITABLE ? '> 1 MB' : 'binário'}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function CompareTab({ skill, candidates, copy, agents, home }: { skill: Skill; candidates: SkillCopy[]; copy: SkillCopy; agents: AgentInfo[]; home: string }) {
  const first = candidates.find((c) => c.id === copy.id) ?? candidates[0]!;
  const [a, setA] = useState(first.id);
  const [b, setB] = useState(() => (candidates.find((c) => c.id !== first.id && c.hash !== first.hash) ?? candidates.find((c) => c.id !== first.id))!.id);
  const [rel, setRel] = useState('SKILL.md');
  const files = useApi(() => get<FileListItem[]>(`/api/skills/${a}/files`));
  const diff = useApi(() => get<DiffData>(`/api/diff?a=${a}&b=${b}&rel=${encodeURIComponent(rel)}`));
  // useApi loads once on mount: load again when the sides or the file change (not on the first render)
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    diff.reload();
    files.reload();
  }, [a, b, rel]);
  const label = (id: string) => {
    const c = candidates.find((x) => x.id === id)!;
    return `${ownerLabel(c, agents)} · ${tildePath(c.path, home)}`;
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <Select label="Lado A" value={a} onChange={setA} options={candidates.map((c) => [c.id, label(c.id)])} />
        <Select label="Lado B" value={b} onChange={setB} options={candidates.map((c) => [c.id, label(c.id)])} />
        <Select
          label="Arquivo"
          value={rel}
          onChange={setRel}
          options={(files.data ?? [{ relPath: 'SKILL.md', size: 0 }]).filter((f) => isTextFile(f.relPath)).map((f) => [f.relPath, f.relPath])}
        />
      </div>
      {a === b ? (
        <p className="text-sm text-fg-3">Escolha duas cópias diferentes.</p>
      ) : diff.error && !diff.data ? (
        <ErrorState error={diff.error} onRetry={diff.reload} />
      ) : !diff.data ? (
        <LinesSkeleton />
      ) : diff.data.a === null || diff.data.b === null ? (
        <p className="text-sm text-fg-2">
          <span className="font-mono">{rel}</span> só existe {diff.data.a === null ? 'no lado B' : 'no lado A'}.
        </p>
      ) : (
        <DiffView a={diff.data.a} b={diff.data.b} labelA={label(a)} labelB={label(b)} />
      )}
      <p className="sr-only">Comparando {skill.name}</p>
    </div>
  );
}

function Select({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-2xs font-medium text-fg-3">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)} className="field max-w-[22rem] text-sm">
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}

/** The journal list has no paths: details of the latest operations are read and filtered here. */
const HISTORY_SCAN = 100;

function HistoryTab({ skill }: { skill: Skill }) {
  const preview = usePreview();
  const copies = skill.copies;
  // R26: not reloaded on every inventory change (that would be ~100 requests each time); at most 6 at once
  const hist = useApi(
    async () => {
      const list = await get<JournalSummary[]>('/api/journal');
      const files = await mapLimit(list.slice(0, HISTORY_SCAN), 6, (j) => get<JournalFile>(`/api/journal/${j.id}`).catch(() => null));
      return files.filter((j): j is JournalFile => j !== null && journalTouches(j, skill.name, copies));
    },
    { live: false },
  );
  if (hist.error && !hist.data) return <ErrorState error={hist.error} onRetry={hist.reload} />;
  if (!hist.data) return <LinesSkeleton />;
  const refresh = (
    <button type="button" className="btn btn-ghost h-6 px-2 text-xs" onClick={hist.reload} disabled={hist.reloading}>
      <RotateCcw size={12} className={hist.reloading ? 'animate-spin [animation-direction:reverse]' : ''} aria-hidden />
      Atualizar
    </button>
  );
  if (hist.data.length === 0) {
    return (
      <EmptyState icon={History} title="Nenhuma operação com esta skill" action={refresh}>
        O que o painel fizer com ela (ativar, editar, mover, remover) aparece aqui, com Desfazer.
      </EmptyState>
    );
  }
  return (
    <>
    <p className="mb-2 flex items-center justify-between gap-2 text-xs text-fg-3">
      <span>Das {HISTORY_SCAN} operações mais recentes</span>
      {refresh}
    </p>
    <ul className="flex flex-col overflow-hidden rounded-lg border border-line" aria-label="Histórico da skill">
      {hist.data.map((j) => {
        const st = JOURNAL_STATUS[j.status];
        return (
          <li key={j.id} className="flex items-center gap-3 border-line px-3 py-2 not-first:border-t">
            <st.icon size={14} className={`shrink-0 ${st.tone} ${st.spin ? 'animate-spin' : ''}`} aria-label={st.label} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-fg" title={j.title}>
                {j.title}
              </p>
              <p className="text-xs text-fg-3">
                <time dateTime={j.startedAt} title={fullDate(j.startedAt)}>
                  {relativeTime(j.startedAt)}
                </time>{' '}
                · {plural(j.steps.length, 'passo', 'passos')} · {st.label}
              </p>
            </div>
            {j.status === 'done' && (
              <button type="button" className="btn btn-ghost h-6 px-2 text-xs" onClick={() => preview.open({ undoOf: j.id }, { onDone: hist.reload })}>
                <Undo2 size={12} aria-hidden />
                Desfazer
              </button>
            )}
          </li>
        );
      })}
    </ul>
    </>
  );
}

function LinesSkeleton() {
  return (
    <div className="flex flex-col gap-2" aria-busy="true" aria-label="Carregando">
      {[90, 70, 80, 55, 75].map((w, i) => (
        <span key={i} className="skeleton h-3.5" style={{ width: `${w}%` }} />
      ))}
    </div>
  );
}
