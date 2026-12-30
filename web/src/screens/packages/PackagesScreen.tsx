import { Eye, EyeOff, FolderPlus, LayoutDashboard, Library, List, Package, Pencil, Plus, X } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { get } from '../../api';
import { ChunkBoundary } from '../../components/lazy';
import { usePreview } from '../../components/PreviewDialog';
import { useToast } from '../../components/Toast';
import { EmptyState, ErrorState } from '../../components/ui';
import type { CanvasState, CanvasTab, Catalog, DraftFolder, Inventory, Point } from '../../types';
import { useApi } from '../../useApi';
import {
  activeSkills,
  arrangeTab,
  connect,
  disconnect,
  FEW,
  folderStatus,
  groupLabel,
  hide,
  indexCatalog,
  isOpen,
  isShown,
  isUnsaved,
  libraryModel,
  removeSkills,
  show,
  skillIdOfNode,
  skillNode,
  syncDrafts,
  tabModel,
  type SkillRef,
} from './canvas-data';
import { FolderDialog } from './FolderDialog';
import { FolderChecks, FolderPanel, ObjectPanel, SkillPanel } from './panels';
import { SkillTray } from './SkillTray';
import { useCanvas } from './useCanvas';

const Board = lazy(() => import('./Board'));
const LIBRARY = 'library';
const TAB_KEY = 'agent-hub.canvas-tab';
const newId = () => crypto.randomUUID().slice(0, 13);

function loadTab(): string {
  try {
    return sessionStorage.getItem(TAB_KEY) ?? LIBRARY;
  } catch {
    return LIBRARY;
  }
}

export function PackagesScreen() {
  const catalog = useApi(() => get<Catalog>('/api/packages'));
  const inventory = useApi(() => get<Inventory>('/api/inventory'));
  const canvas = useCanvas();
  const { setMeta } = usePreview();
  useEffect(() => {
    if (inventory.data) setMeta(inventory.data);
  }, [inventory.data, setMeta]);

  const error = (!catalog.data && catalog.error) || (!canvas.state && canvas.error);
  if (error) {
    return (
      <div className="mx-auto max-w-[1240px] px-5 pt-7 md:px-8">
        <h1 className="sr-only">Pacotes</h1>
        <ErrorState
          error={error}
          onRetry={() => {
            catalog.reload();
            canvas.reload();
          }}
        />
      </div>
    );
  }
  if (!catalog.data || !canvas.state) return <div className="skeleton h-full w-full" aria-busy="true" aria-label="Carregando os pacotes" />;
  if (!catalog.data.present || catalog.data.packages.length + catalog.data.playbooks.length === 0) return <NoLibrary root={catalog.data.root} present={catalog.data.present} />;
  return <Canvas catalog={catalog.data} inv={inventory.data} state={canvas.state} update={canvas.update} />;
}

function NoLibrary({ root, present }: { root: string | null; present: boolean }) {
  return (
    <div className="mx-auto max-w-[1240px] px-5 pt-7 md:px-8">
      <h1 className="text-xl font-semibold tracking-[-0.02em] text-fg">Pacotes</h1>
      <EmptyState icon={Package} title={present ? 'A pasta de pacotes está vazia' : 'Nenhuma pasta de pacotes aqui'}>
        {root === null ? (
          <>
            Aponte <code className="kbd">packages.root</code> no arquivo <code className="kbd">agents.config.json</code> para a pasta onde você guarda os pacotes de skills e reinicie o Agent Hub.
          </>
        ) : (
          <>
            O painel procura em <code className="kbd [overflow-wrap:anywhere]">{root}</code>, em pastas de grupo com um pacote em cada subpasta. Para usar outro lugar, mude <code className="kbd">packages.root</code> em <code className="kbd">agents.config.json</code>.
          </>
        )}
      </EmptyState>
    </div>
  );
}

/** What was just saved, shown as on disk until the catalog that has it arrives. */
type Saved = { name: string; description: string; refs: SkillRef[]; before: string | null };

function withSaved(cat: Catalog, saved: Saved | null): Catalog {
  if (!saved) return cat;
  const ids = new Set(cat.skills.map((s) => s.id));
  const info = { name: saved.name, title: saved.name, description: saved.description, editable: true, hash: null, refs: saved.refs.map((r) => ({ ...r, skillId: ids.has(r.id) ? r.id : null })) };
  return { ...cat, playbooks: [...cat.playbooks.filter((p) => p.name !== saved.name), info] };
}

function Canvas({ catalog, inv, state: stored, update: updateStored }: { catalog: Catalog; inv: Inventory | undefined; state: CanvasState; update: (fn: (s: CanvasState) => CanvasState) => void }) {
  const preview = usePreview();
  const toast = useToast();

  const [saved, setSaved] = useState<Saved | null>(null);
  useEffect(() => {
    setSaved((s) => {
      const now = s && catalog.playbooks.find((p) => p.name === s.name);
      return now && now.hash !== s.before ? null : s;
    });
  }, [catalog]);
  const ix = useMemo(() => indexCatalog(withSaved(catalog, saved)), [catalog, saved]);
  // drafts follow the disk here, and reach the canvas file with the person's next change
  const state = useMemo(() => syncDrafts(stored, ix), [stored, ix]);
  const update = useCallback((fn: (s: CanvasState) => CanvasState) => updateStored((s) => fn(syncDrafts(s, ix))), [updateStored, ix]);

  const [tabId, setTabId] = useState(loadTab);
  const tab = state.tabs.find((t) => t.id === tabId) ?? null;
  const current = tab?.id ?? LIBRARY;
  const [selected, setSelected] = useState<string | null>(null);
  const [tray, setTray] = useState(false);
  const [fitKey, setFitKey] = useState(0);
  const [center, setCenter] = useState<{ id: string; key: number } | null>(null);
  const [dialog, setDialog] = useState<{ folder: DraftFolder | null } | null>(null);
  const [renaming, setRenaming] = useState(false);

  const go = (id: string) => {
    setTabId(id);
    setSelected(null);
    setCenter(null);
    setRenaming(false);
    try {
      sessionStorage.setItem(TAB_KEY, id);
    } catch {
      /* storage blocked: the screen just reopens on the library */
    }
  };

  const board = tab?.board ?? state.library;
  const folders = tab?.folders;
  const model = useMemo(
    () => (tab ? tabModel(ix, tab) : libraryModel(ix, board)),
    // the viewport is part of the board but never moves an object
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ix, current, board.positions, board.shown, folders],
  );
  const active = useMemo(() => (inv ? activeSkills(catalog, inv) : new Set<string>()), [catalog, inv]);
  const shown = useMemo(() => new Set(model.nodes.flatMap((n) => skillIdOfNode(n.id) ?? [])), [model]);

  const setBoard = useCallback(
    (fn: (b: CanvasTab['board']) => CanvasTab['board']) =>
      update((s) => (current === LIBRARY ? { ...s, library: fn(s.library) } : { ...s, tabs: s.tabs.map((t) => (t.id === current ? { ...t, board: fn(t.board) } : t)) })),
    [update, current],
  );
  const setTab = useCallback((fn: (t: CanvasTab) => CanvasTab) => update((s) => ({ ...s, tabs: s.tabs.map((t) => (t.id === current ? fn(t) : t)) })), [update, current]);

  // ---------- library ----------

  const refsOf = (nodeId: string): SkillRef[] =>
    nodeId.startsWith('pkg:') ? ix.refsOfPackage(nodeId.slice(4)) : (ix.playbook(nodeId.slice(3))?.refs ?? []).map(({ id, name, skillId }) => ({ id: skillId && !isShown(board, id) && isShown(board, skillId) ? skillId : id, name }));
  const visibleOf = (nodeId: string) => model.edges.filter((e) => e.source === nodeId).map((e) => skillIdOfNode(e.target)!);

  const select = (nodeId: string | null) => {
    setSelected(nodeId);
    if (!nodeId || tab || skillIdOfNode(nodeId)) return;
    const refs = refsOf(nodeId);
    // a click opens a closed object; a big one opens its list, to pick from
    if (refs.length <= FEW && visibleOf(nodeId).length === 0) setBoard((b) => show(b, refs));
  };
  const toggle = (nodeId: string) => {
    const n = model.nodes.find((x) => x.id === nodeId)!;
    if (isOpen(n)) setBoard((b) => hide(b, visibleOf(nodeId)));
    else {
      select(nodeId);
      if (n.total <= FEW) setBoard((b) => show(b, refsOf(nodeId)));
    }
  };
  const reveal = (nodeId: string) => {
    setSelected(nodeId);
    setCenter((c) => ({ id: nodeId, key: (c?.key ?? 0) + 1 }));
  };
  const revealSkill = (r: SkillRef) => {
    setBoard((b) => show(b, [r]));
    reveal(skillNode(r.id));
  };

  // ---------- tabs ----------

  const newTab = (folder?: DraftFolder): string => {
    const id = newId();
    update((s) => {
      let n = s.tabs.length + 1;
      while (s.tabs.some((t) => t.name === `Aba ${n}`)) n++;
      return { ...s, tabs: [...s.tabs, { id, name: `Aba ${n}`, board: { positions: {}, shown: [] }, folders: folder ? [folder] : [] }] };
    });
    go(id);
    return id;
  };
  const closeTab = (t: CanvasTab) => {
    const drafts = t.folders.filter((f) => isUnsaved(f, ix));
    if (drafts.length && !window.confirm(`Fechar “${t.name}” descarta o que não foi salvo em: ${drafts.map((f) => f.name).join(', ')}. As pastas já salvas continuam no disco. Fechar?`)) return;
    update((s) => ({ ...s, tabs: s.tabs.filter((x) => x.id !== t.id) }));
    go(LIBRARY);
  };
  const editPlaybook = (name: string) => {
    const open = state.tabs.find((t) => t.folders.some((f) => f.playbook === name));
    if (open) {
      go(open.id);
      reveal(`folder:${open.folders.find((f) => f.playbook === name)!.id}`);
      return;
    }
    const p = ix.playbook(name)!;
    const refs = p.refs.map(({ id, name: n }) => ({ id, name: n }));
    const folder: DraftFolder = { id: newId(), name: name.slice(0, 64), description: p.description, refs, playbook: name, base: refs.map((r) => r.id) };
    newTab(folder);
    setSelected(`folder:${folder.id}`);
  };

  // ---------- folders ----------

  const submitFolder = (name: string, description: string) => {
    const editing = dialog?.folder;
    if (editing) return setTab((t) => ({ ...t, folders: t.folders.map((f) => (f.id === editing.id ? { ...f, name, description } : f)) }));
    const folder: DraftFolder = { id: newId(), name, description, refs: [], playbook: null, base: [] };
    if (tab) setTab((t) => ({ ...t, folders: [...t.folders, folder] }));
    else newTab(folder);
    // next step: skills to put in it, with room to drop them
    setTray(true);
    setSelected(null);
    setCenter((c) => ({ id: `folder:${folder.id}`, key: (c?.key ?? 0) + 1 }));
  };
  const saveFolder = (f: DraftFolder) => {
    const disk = f.playbook === null ? undefined : ix.playbook(f.playbook);
    // a reference the file does not have yet must be the skill's own id (it may have moved since it was linked)
    const refs = f.refs.map((r) => (disk?.refs.some((d) => d.id === r.id) ? r : { id: ix.skill(r.id)?.id ?? r.id, name: r.name }));
    const at = current;
    preview.open(
      { requests: [{ op: 'savePlaybook', name: disk?.name ?? f.name, description: f.description, refs: refs.map((r) => r.id), baseHash: disk?.hash ?? null }] },
      {
        onDone: () => {
          setSaved({ name: disk?.name ?? f.name, description: f.description, refs, before: disk?.hash ?? null });
          updateStored((s) => ({
            ...s,
            tabs: s.tabs.map((t) => (t.id === at ? { ...t, folders: t.folders.map((x) => (x.id === f.id ? { ...x, refs, playbook: disk?.name ?? f.name, base: refs.map((r) => r.id) } : x)) } : t)),
          }));
        },
      },
    );
  };
  const removeFolder = (id: string) => {
    const f = tab?.folders.find((x) => x.id === id);
    if (!tab || !f) return;
    const at = tab.id;
    // its skills stay on the board
    setTab((t) => ({ ...t, board: show(t.board, f.refs), folders: t.folders.filter((x) => x.id !== id) }));
    setSelected(null);
    toast({
      kind: 'info',
      title: `${f.name} saiu da aba`,
      ...(f.playbook !== null ? { detail: 'A pasta continua no disco.' } : {}),
      action: { label: 'Desfazer', onClick: () => update((s) => ({ ...s, tabs: s.tabs.map((t) => (t.id === at && !t.folders.some((x) => x.id === f.id) ? { ...t, folders: [...t.folders, f] } : t)) })) },
    });
  };

  // ---------- canvas events ----------

  const link = (a: string, b: string) => {
    const folder = [a, b].find((x) => x.startsWith('folder:'));
    const id = skillIdOfNode(a) ?? skillIdOfNode(b);
    const node = id && model.nodes.find((n) => n.id === skillNode(id));
    if (!folder || !node) {
      toast({ kind: 'info', title: 'Ligue uma skill a uma pasta', detail: 'Uma pasta recebe skills; duas skills ou duas pastas não se ligam entre si.' });
      return;
    }
    setTab((t) => connect(t, folder.slice(7), [{ id, name: node.label }]));
  };
  const dropSkill = (id: string, at: Point, over: string | null) => {
    const s = ix.skill(id);
    if (!s) return;
    const r = { id: s.id, name: s.name };
    if (tab && over?.startsWith('folder:')) setTab((t) => connect(t, over.slice(7), [r]));
    else setBoard((b) => show(b, [r], at));
  };
  const remove = (nodeIds: string[], edges: { source: string; target: string }[]) => {
    const skills = nodeIds.flatMap((n) => skillIdOfNode(n) ?? []);
    if (!tab) return skills.length ? setBoard((b) => hide(b, skills)) : undefined;
    if (skills.length || edges.length) {
      setTab((t) => edges.reduce((x, e) => disconnect(x, e.source.slice(7), skillIdOfNode(e.target)!), removeSkills(t, skills)));
    }
    for (const n of nodeIds) if (n.startsWith('folder:')) removeFolder(n.slice(7));
    if (selected && nodeIds.includes(selected)) setSelected(null);
  };
  const arrange = () => {
    const before = board.positions;
    setBoard((b) => ({ ...b, positions: tab ? arrangeTab({ ...tab, board: b }) : {} }));
    setFitKey((k) => k + 1);
    toast({ kind: 'info', title: 'Canva organizado', action: { label: 'Desfazer', onClick: () => setBoard((b) => ({ ...b, positions: before })) } });
  };
  const showAll = () => {
    setBoard((b) => show(b, catalog.packages.flatMap((p) => ix.refsOfPackage(p.id))));
    setFitKey((k) => k + 1);
  };
  const hideAll = () => {
    setBoard((b) => hide(b, b.shown.map((s) => s.id)));
    setSelected(null);
    setFitKey((k) => k + 1);
  };

  // Esc closes the panel, unless something on top of it takes it
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open], [popover]:popover-open')) return;
      setSelected(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const taken = useMemo(() => new Set([...ix.cat.playbooks.map((p) => p.name), ...state.tabs.flatMap((t) => t.folders.map((f) => f.name))]), [ix, state.tabs]);

  // ---------- what is selected ----------

  const node = selected === null ? undefined : model.nodes.find((n) => n.id === selected);
  const close = () => setSelected(null);
  const pick = (r: SkillRef) => revealSkill(r);
  let details = null;
  if (node?.kind === 'skill') {
    const id = skillIdOfNode(node.id)!;
    details = (
      <SkillPanel
        key={node.id}
        refName={node.label}
        skill={node.skill}
        inv={inv}
        links={model.edges.filter((e) => e.target === node.id).map((e) => ({ id: e.source, label: model.nodes.find((n) => n.id === e.source)!.label }))}
        folders={
          tab && <FolderChecks skill={{ id, name: node.label }} folders={tab.folders} onToggle={(f, on) => setTab((t) => (on ? connect(t, f, [{ id, name: node.label }]) : disconnect(t, f, id)))} />
        }
        onSelect={reveal}
        onHide={() => remove([node.id], [])}
        onClose={close}
      />
    );
  } else if (node?.kind === 'folder') {
    const f = tab!.folders.find((x) => x.id === node.id.slice(7))!;
    details = (
      <FolderPanel
        key={node.id}
        folder={f}
        status={folderStatus(f, ix)}
        lost={new Set(f.refs.filter((r) => !ix.skill(r.id)).map((r) => r.id))}
        onSave={() => saveFolder(f)}
        onRename={() => setDialog({ folder: f })}
        onPick={pick}
        onUnlink={(id) => setTab((t) => disconnect(t, f.id, id))}
        onRemove={() => removeFolder(f.id)}
        onClose={close}
      />
    );
  } else if (node) {
    details = (
      <ObjectPanel
        key={node.id}
        title={node.label}
        group={groupLabel(node.id.slice(4).split('/').slice(0, -1).join('/'))}
        playbook={node.kind === 'playbook' ? ix.playbook(node.label) : undefined}
        refs={refsOf(node.id)}
        shown={shown}
        onShow={(r) => setBoard((b) => show(b, r))}
        onHide={(ids) => setBoard((b) => hide(b, ids))}
        onPick={pick}
        onEdit={() => editPlaybook(node.label)}
        onClose={close}
      />
    );
  }

  return (
    <div className="flex h-full flex-col">
      <h1 className="sr-only">Pacotes</h1>
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 border-b border-line bg-surface pr-3 pl-2">
        <Tabs
          tabs={state.tabs}
          current={current}
          unsaved={(t) => t.folders.some((f) => isUnsaved(f, ix))}
          renaming={renaming}
          onGo={go}
          onNew={() => newTab()}
          onClose={closeTab}
          onRename={(on) => setRenaming(on)}
          onName={(name) => {
            setRenaming(false);
            if (name) setTab((t) => ({ ...t, name }));
          }}
        />
        <div className="ml-auto flex items-center gap-1 py-1.5" role="toolbar" aria-label="Ações do canva">
          {!tab &&
            (board.shown.length > 0 ? (
              <button type="button" className="btn btn-ghost" onClick={hideAll}>
                <EyeOff size={13} aria-hidden />
                Ocultar skills
              </button>
            ) : (
              <button type="button" className="btn btn-ghost" onClick={showAll}>
                <Eye size={13} aria-hidden />
                Mostrar todas
              </button>
            ))}
          <button type="button" className="btn btn-ghost" onClick={arrange} title="Volta à arrumação automática">
            <LayoutDashboard size={13} aria-hidden />
            Organizar
          </button>
          <button type="button" className="btn btn-outline" aria-pressed={tray} onClick={() => setTray((v) => !v)}>
            <List size={13} aria-hidden />
            Skills
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setDialog({ folder: null })}>
            <FolderPlus size={13} aria-hidden />
            Nova pasta
          </button>
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1">
        {tray && (
          <SkillTray
            cat={catalog}
            shown={shown}
            folders={tab ? tab.folders : null}
            onPick={(s) => revealSkill({ id: s.id, name: s.name })}
            onLink={(s, folderId, on) => setTab((t) => (on ? connect(t, folderId, [{ id: s.id, name: s.name }]) : disconnect(t, folderId, s.id)))}
            onClose={() => setTray(false)}
          />
        )}
        <div id="canvas-panel" role="tabpanel" aria-label={tab?.name ?? 'Biblioteca'} className="canvas-stage relative min-w-0 flex-1">
          <ChunkBoundary>
            <Suspense fallback={<div className="skeleton h-full w-full" aria-busy="true" aria-label="Carregando o canva" />}>
              <Board
                key={current}
                model={model}
                active={active}
                editable={tab !== null}
                viewport={board.viewport}
                selected={selected}
                fitKey={fitKey}
                center={center}
                onSelect={select}
                onToggle={toggle}
                onMove={(positions) => setBoard((b) => ({ ...b, positions: { ...b.positions, ...positions } }))}
                onViewport={(viewport) => setBoard((b) => ({ ...b, viewport }))}
                onLink={link}
                onDropSkill={dropSkill}
                onDelete={remove}
              />
            </Suspense>
          </ChunkBoundary>
          {model.nodes.length === 0 && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="pointer-events-auto">
                <EmptyState
                  icon={FolderPlus}
                  title="Monte um conjunto de skills"
                  action={
                    <button type="button" className="btn btn-outline" onClick={() => setDialog({ folder: null })}>
                      Criar a primeira pasta
                    </button>
                  }
                >
                  Crie uma pasta, abra a lista de skills e arraste as que você quer para cima dela. Nada vai para o disco até você salvar.
                </EmptyState>
              </div>
            </div>
          )}
          <Legend editable={tab !== null} />
        </div>
        {details}
      </div>

      {dialog && (
        <FolderDialog
          {...(dialog.folder ? { initial: dialog.folder } : {})}
          taken={dialog.folder ? new Set([...taken].filter((n) => n !== dialog.folder!.name)) : taken}
          onSubmit={submitFolder}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

/** Library plus the work tabs. Arrows move between tabs; the open one can be renamed and closed. */
function Tabs({
  tabs,
  current,
  unsaved,
  renaming,
  onGo,
  onNew,
  onClose,
  onRename,
  onName,
}: {
  tabs: CanvasTab[];
  current: string;
  unsaved: (t: CanvasTab) => boolean;
  renaming: boolean;
  onGo: (id: string) => void;
  onNew: () => void;
  onClose: (t: CanvasTab) => void;
  onRename: (on: boolean) => void;
  onName: (name: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const ids = [LIBRARY, ...tabs.map((t) => t.id)];
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).getAttribute('role') !== 'tab') return;
    const i = ids.indexOf(current);
    const next = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? ids.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const id = ids[(next + ids.length) % ids.length]!;
    onGo(id);
    list.current?.querySelector<HTMLElement>(`[data-tab="${id}"]`)?.focus();
  };
  return (
    <div ref={list} className="flex min-w-0 items-center overflow-x-auto" onKeyDown={onKey}>
      <div role="tablist" aria-label="Abas do canva" className="contents">
        <button type="button" role="tab" data-tab={LIBRARY} aria-selected={current === LIBRARY} aria-controls="canvas-panel" tabIndex={current === LIBRARY ? 0 : -1} className="tab" onClick={() => onGo(LIBRARY)}>
          <Library size={13} aria-hidden />
          Biblioteca
        </button>
        {tabs.map((t) => {
          const on = t.id === current;
          if (on && renaming) return <TabName key={t.id} name={t.name} onDone={onName} />;
          return (
            <span key={t.id} role="presentation" className="flex shrink-0 items-center">
              <button type="button" role="tab" data-tab={t.id} aria-selected={on} aria-controls="canvas-panel" tabIndex={on ? 0 : -1} className="tab" onClick={() => onGo(t.id)} onDoubleClick={() => onRename(true)}>
                <span className="max-w-40 truncate">{t.name}</span>
                {unsaved(t) && (
                  <span className="size-1.5 rounded-full bg-warn" title="Tem alterações não salvas">
                    <span className="sr-only">, com alterações não salvas</span>
                  </span>
                )}
              </button>
              {on && (
                <>
                  <button type="button" className="icon-btn" onClick={() => onRename(true)} aria-label={`Renomear a aba ${t.name}`} title="Renomear a aba">
                    <Pencil size={12} aria-hidden />
                  </button>
                  <button type="button" className="icon-btn" onClick={() => onClose(t)} aria-label={`Fechar a aba ${t.name}`} title="Fechar a aba">
                    <X size={13} aria-hidden />
                  </button>
                </>
              )}
            </span>
          );
        })}
      </div>
      <button type="button" className="icon-btn ml-1" onClick={onNew} aria-label="Nova aba" title="Nova aba">
        <Plus size={15} aria-hidden />
      </button>
    </div>
  );
}

function TabName({ name, onDone }: { name: string; onDone: (name: string) => void }) {
  const [value, setValue] = useState(name);
  const cancelled = useRef(false);
  return (
    <input
      autoFocus
      aria-label="Nome da aba"
      className="field mx-1 w-40"
      value={value}
      maxLength={80}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => onDone(cancelled.current ? '' : value.trim())}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          cancelled.current = true;
        }
        if (e.key === 'Escape' || e.key === 'Enter') e.currentTarget.blur();
      }}
    />
  );
}

function Legend({ editable }: { editable: boolean }) {
  return (
    <ul className="canvas-legend" aria-label="Legenda">
      <li>
        <span className="canvas-skill-dot" data-active aria-hidden />
        em uso por um agente
      </li>
      <li>
        <span className="canvas-skill-dot" aria-hidden />
        guardada
      </li>
      <li>
        <span className="legend-line" data-kind={editable ? 'folder' : 'playbook'} aria-hidden />
        {editable ? 'faz parte da pasta' : 'usada pelo playbook'}
      </li>
    </ul>
  );
}
