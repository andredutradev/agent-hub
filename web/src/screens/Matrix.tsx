import { ChevronRight, ListTree, Lock, Plus, RotateCcw, Search, SearchX, Sparkles, Table2, Trash2, TriangleAlert, X } from 'lucide-react';
import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import { agentIdentity } from '../agents';
import { get } from '../api';
import { AgentIcon } from '../components/AgentIcon';
import { usePopover } from '../components/Popover';
import { usePreview } from '../components/PreviewDialog';
import { CellPopover } from '../components/SkillPlace';
import { StateBadge } from '../components/StateBadge';
import { StateGuide } from '../components/StateGuide';
import { EmptyState, ErrorState, ScreenHeader, plural } from '../components/ui';
import { STATE_META, STATE_ORDER } from '../states';
import type { AgentInfo, Catalog, CellState, Inventory, OpRequest, PackageSkill, Skill } from '../types';
import { mayLeave } from '../nav';
import { useApi } from '../useApi';
import {
  EMPTY_FILTER,
  ORIGIN_FILTERS,
  ORIGIN_META,
  ORIGIN_ORDER,
  batchRequests,
  cellAction,
  cellsOf,
  concernsAgents,
  filterPackages,
  filterSkills,
  groupByOrigin,
  hasSharedCopy,
  loadFilter,
  loadView,
  saveFilter,
  saveView,
  skillOrigin,
  type BatchKind,
  type MatrixFilter,
  type Origin,
  type OriginFilter,
  type SkillsView,
} from './matrix-data';
import { NewSkillDialog } from './NewSkillDialog';
import { PackageRows } from './PackageRows';
import { LibraryDrawer } from './packages/LibraryDrawer';
import { SkillDrawer, loadSelectedSkill, saveSelectedSkill } from './SkillDetail';
import { SkillTree } from './SkillTree';

const loadInventory = () => get<Inventory>('/api/inventory');
const loadPackages = () => get<Catalog>('/api/packages');
const NONE: PackageSkill[] = [];
const listOr = new Intl.ListFormat('pt-BR', { type: 'disjunction' });
const timeFmt = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function Matrix() {
  const { data: inv, error, loading, reloading, updatedAt, reload } = useApi(loadInventory);
  const preview = usePreview();
  useEffect(() => {
    if (inv) preview.setMeta(inv);
  }, [inv, preview]);

  const actions = (
    <>
      {updatedAt && (
        <span className="num text-xs text-fg-3" aria-live="polite">
          Atualizado às {timeFmt.format(updatedAt)}
        </span>
      )}
      <button type="button" className="btn btn-ghost" onClick={reload} disabled={reloading || loading}>
        <RotateCcw size={13} className={reloading ? 'animate-spin [animation-direction:reverse]' : ''} aria-hidden />
        Atualizar
      </button>
    </>
  );

  if (error && !inv) {
    return (
      <>
        <ScreenHeader title="Skills" actions={actions} />
        <ErrorState error={error} onRetry={reload} />
      </>
    );
  }
  if (loading || !inv) return <MatrixSkeleton actions={actions} />;
  return <MatrixBody inv={inv} actions={actions} />;
}

// ---------- body ----------

function MatrixBody({ inv, actions }: { inv: Inventory; actions: ReactNode }) {
  const preview = usePreview();
  const library = useApi(loadPackages);
  const packages = library.data?.skills ?? NONE;
  const [openPackage, setOpenPackage] = useState<string | null>(null);
  const [openSkill, setOpenSkill] = useState<string | null>(loadSelectedSkill);
  const [creating, setCreating] = useState(false);
  const selectSkill = useCallback((name: string | null) => {
    setOpenSkill(name);
    saveSelectedSkill(name);
  }, []);
  const openRef = useRef(openSkill);
  openRef.current = openSkill;
  const openDetail = useCallback(
    (name: string) => {
      const cur = openRef.current;
      if (cur === name) return;
      // switching skills drops unsaved edits of the open one: ask first
      if (cur !== null && !mayLeave()) return;
      setOpenPackage(null);
      selectSkill(name);
    },
    [selectSkill],
  );
  const openLibrary = useCallback(
    (id: string) => {
      if (openRef.current !== null && !mayLeave()) return;
      selectSkill(null);
      setOpenPackage(id);
    },
    [selectSkill],
  );
  const packageDetail = packages.find((s) => s.id === openPackage);
  const [filter, setFilter] = useState<MatrixFilter>(() => loadFilter(inv.agents.map((a) => a.id)));
  useEffect(() => saveFilter(filter), [filter]);
  const [view, setView] = useState<SkillsView>(loadView);
  const pickView = (v: SkillsView) => {
    setView(v);
    saveView(v);
  };
  const place = usePopover<{ skill: string; agent: string }>();
  const query = useDeferredValue(filter.query);
  const [openGroups, setOpenGroups] = useState<Record<OriginFilter, boolean>>({ shared: true, own: true, external: true, plugin: false, packages: false });
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());

  const agents = useMemo(() => (filter.agents.length ? inv.agents.filter((a) => filter.agents.includes(a.id)) : inv.agents), [inv.agents, filter.agents]);
  const effective = useMemo(() => ({ ...filter, query }), [filter, query]);
  const rows = useMemo(() => filterSkills(inv.skills, effective), [inv.skills, effective]);
  const packageRows = useMemo(() => filterPackages(packages, effective), [packages, effective]);
  const groups = useMemo(() => groupByOrigin(rows), [rows]);
  const counts = useMemo(() => countFacets(inv.skills, packages, filter.agents), [inv.skills, packages, filter.agents]);
  const filtered = filter.query.trim() !== '' || filter.agents.length > 0 || filter.states.length > 0 || filter.origins.length > 0;

  // a skill that disappeared from disk leaves the selection
  useEffect(() => {
    setSelected((sel) => {
      if (sel.size === 0) return sel;
      const names = new Set(inv.skills.map((s) => s.name));
      const next = new Set([...sel].filter((n) => names.has(n)));
      return next.size === sel.size ? sel : next;
    });
  }, [inv.skills]);

  const toggleRow = useCallback((name: string) => {
    setSelected((sel) => {
      const next = new Set(sel);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }, []);
  const setMany = useCallback((names: string[], on: boolean) => {
    setSelected((sel) => {
      const next = new Set(sel);
      for (const n of names) {
        if (on) next.add(n);
        else next.delete(n);
      }
      return next;
    });
  }, []);

  const onCell = useCallback((req: OpRequest) => preview.open({ requests: [req] }), [preview]);

  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (t && (t.closest('input, textarea, select, [contenteditable="true"]') || t.closest('dialog'))) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const placeSkill = inv.skills.find((s) => s.name === place.open?.data.skill);
  const placeAgent = inv.agents.find((a) => a.id === place.open?.data.agent);

  const visibleNames = useMemo(() => rows.map((s) => s.name), [rows]);
  const allVisibleSelected = visibleNames.length > 0 && visibleNames.every((n) => selected.has(n));
  const someVisibleSelected = visibleNames.some((n) => selected.has(n));
  const selectedSkills = useMemo(() => inv.skills.filter((s) => selected.has(s.name)), [inv.skills, selected]);

  return (
    <>
      <ScreenHeader
        title="Skills"
        subtitle={
          <>
            {plural(inv.skills.length, 'skill', 'skills')} em {plural(inv.agents.length, 'agente', 'agentes')}
            {packages.length > 0 && `, mais ${packages.length} nos pacotes`}
            {filtered && (
              <>
                <span className="mx-1.5 text-fg-3" aria-hidden>
                  ·
                </span>
                <span aria-live="polite">{plural(rows.length + packageRows.length, 'aparece com estes filtros', 'aparecem com estes filtros')}</span>
              </>
            )}
          </>
        }
        actions={
          <>
            {actions}
            {inv.agents.some((a) => a.writable) && (
              <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
                <Plus size={13} aria-hidden />
                Nova skill
              </button>
            )}
          </>
        }
      />

      <Toolbar inv={inv} filter={filter} setFilter={setFilter} counts={counts} searchRef={searchRef} filtered={filtered} view={view} onView={pickView} />

      {/* relative: the sr-only labels in cells (absolute) stay inside the scrolling panel instead of widening the page */}
      <div className="matrix-panel panel relative mt-3 overflow-x-auto xl:overflow-x-visible">
        {view === 'tree' ? (
          <SkillTree
            inv={inv}
            skills={rows}
            packages={packageRows}
            chosen={filter.agents}
            searching={query.trim() !== ''}
            openSkill={openSkill}
            openPackage={openPackage}
            onOpen={openDetail}
            onOpenPackage={openLibrary}
          />
        ) : (
        <table
          className="matrix table-fixed border-separate border-spacing-0 text-sm"
          // the skill column keeps at least 13rem; narrow screens scroll sideways
          style={{ width: `max(100%, ${2.5 + 13 + agents.length * (agents.length > 2 ? 8.5 : 12.5)}rem)` }}
          aria-label="Skills por agente"
        >
          <colgroup>
            <col className="w-10" />
            <col />
            {agents.map((a) => (
              <col key={a.id} className={agents.length > 2 ? 'w-[8.5rem]' : 'w-[12.5rem]'} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className="matrix-head pl-3">
                <Checkbox
                  checked={allVisibleSelected}
                  indeterminate={!allVisibleSelected && someVisibleSelected}
                  disabled={visibleNames.length === 0}
                  label={allVisibleSelected ? 'Desmarcar todas as skills listadas' : 'Selecionar todas as skills listadas'}
                  onChange={() => setMany(visibleNames, !allVisibleSelected)}
                />
              </th>
              <th scope="col" className="matrix-head text-left">
                Skill
              </th>
              {agents.map((a) => (
                <th key={a.id} scope="col" className="matrix-head px-2 text-left" title={a.writable ? a.name : `${a.name} (somente leitura)`}>
                  <span className="flex items-center gap-1.5">
                    <AgentIcon id={a.id} color={a.color} size="sm" />
                    {/* full name, wrapping to two lines when the column is narrow (never cut) */}
                    <span className="min-w-0 leading-tight text-fg [overflow-wrap:anywhere]">{a.name}</span>
                    {!a.writable && <Lock size={11} className="shrink-0 text-fg-3" aria-label="somente leitura" />}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          {groups.map((g) => {
            const open = openGroups[g.origin] || query.trim() !== '';
            const names = g.skills.map((s) => s.name);
            const all = names.every((n) => selected.has(n));
            const some = !all && names.some((n) => selected.has(n));
            const gid = `group-${g.origin}`;
            return (
              <tbody key={g.origin} aria-labelledby={gid}>
                <tr className="matrix-group">
                  <td className="pl-3">
                    <Checkbox
                      checked={all}
                      indeterminate={some}
                      label={`${all ? 'Desmarcar' : 'Selecionar'} todas as ${ORIGIN_META[g.origin].group.toLowerCase()}`}
                      onChange={() => setMany(names, !all)}
                    />
                  </td>
                  <td colSpan={agents.length + 1}>
                    <button
                      type="button"
                      id={gid}
                      className="group flex h-8 w-full items-center gap-1.5 rounded-sm text-left text-xs font-semibold text-fg-2 hover:text-fg"
                      aria-expanded={open}
                      onClick={() => setOpenGroups((o) => ({ ...o, [g.origin]: !o[g.origin] }))}
                      disabled={query.trim() !== ''}
                    >
                      <ChevronRight size={13} className={`transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden />
                      {ORIGIN_META[g.origin].group}
                      <span className="num font-medium text-fg-3">{g.skills.length}</span>
                      {!open && g.origin === 'plugin' && <span className="font-normal text-fg-3">· vêm dos plugins ativos; não se mexem aqui</span>}
                    </button>
                  </td>
                </tr>
                {open &&
                  g.skills.map((s) => (
                    <Row
                      key={s.name}
                      skill={s}
                      agents={agents}
                      selected={selected.has(s.name)}
                      open={openSkill === s.name}
                      onSelect={toggleRow}
                      onCell={onCell}
                      onPlace={place.toggle}
                      onOpen={openDetail}
                    />
                  ))}
              </tbody>
            );
          })}
          {packageRows.length > 0 && (
            <PackageRows
              inv={inv}
              skills={packageRows}
              agents={agents}
              open={openGroups.packages || query.trim() !== ''}
              locked={query.trim() !== ''}
              current={openPackage}
              onToggle={() => setOpenGroups((o) => ({ ...o, packages: !o.packages }))}
              onCell={onCell}
              onOpen={openLibrary}
            />
          )}
        </table>
        )}
        {library.error && !library.data && (
          <p className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2 text-xs text-fg-2" role="status">
            <TriangleAlert size={13} className="text-warn" aria-hidden />
            Não consegui ler a pasta de pacotes, então ela não aparece aqui.
            <button type="button" className="btn btn-ghost" onClick={library.reload}>
              Tentar de novo
            </button>
          </p>
        )}
        {rows.length + packageRows.length === 0 && (
          <EmptyState
            icon={filtered ? SearchX : Sparkles}
            title={filtered ? 'Nenhuma skill com estes filtros' : 'Nenhuma skill encontrada'}
            action={
              filtered ? (
                <button type="button" className="btn btn-outline" onClick={() => setFilter(EMPTY_FILTER)}>
                  Limpar filtros
                </button>
              ) : undefined
            }
          >
            {filtered
              ? 'Tente outro termo, ou tire um filtro de agente, de estado ou de origem.'
              : 'As pastas de skills dos agentes estão vazias. Uma skill criada em ~/.agents/skills aparece aqui sozinha.'}
          </EmptyState>
        )}
      </div>

      {selected.size > 0 && <BatchBar inv={inv} skills={selectedSkills} onClear={() => setSelected(new Set())} />}
      {place.open && placeSkill && placeAgent && (
        <CellPopover inv={inv} skill={placeSkill} agent={placeAgent} anchor={place.open.anchor} onClose={place.close} onDetail={openDetail} />
      )}
      {openSkill !== null && <SkillDrawer inv={inv} name={openSkill} onClose={() => selectSkill(null)} onSelect={selectSkill} />}
      {packageDetail && <LibraryDrawer key={packageDetail.id} inv={inv} skill={packageDetail} onClose={() => setOpenPackage(null)} />}
      {creating && <NewSkillDialog agents={inv.agents} onClose={() => setCreating(false)} onCreated={selectSkill} />}
    </>
  );
}

// ---------- toolbar ----------

type Facets = { states: Record<CellState, number>; origins: Record<OriginFilter, number> };

/** How many skills each filter chip would match (states counted in the chosen agents, or in any agent). */
function countFacets(skills: Skill[], packages: PackageSkill[], agents: string[]): Facets {
  const states = Object.fromEntries(STATE_ORDER.map((s) => [s, 0])) as Record<CellState, number>;
  const origins = { ...Object.fromEntries(ORIGIN_ORDER.map((o) => [o, 0])), packages: packages.length } as Record<OriginFilter, number>;
  for (const s of skills) {
    if (concernsAgents(s, agents)) origins[skillOrigin(s)] += 1;
    const seen = new Set<CellState>();
    for (const c of cellsOf(s, agents)) for (const st of c?.states ?? []) seen.add(st);
    for (const st of seen) states[st] += 1;
  }
  return { states, origins };
}

const toggleIn = <T,>(xs: T[], x: T) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);

function Toolbar({
  inv,
  filter,
  setFilter,
  counts,
  searchRef,
  filtered,
  view,
  onView,
}: {
  inv: Inventory;
  filter: MatrixFilter;
  setFilter: (f: (f: MatrixFilter) => MatrixFilter) => void;
  counts: Facets;
  searchRef: RefObject<HTMLInputElement | null>;
  filtered: boolean;
  view: SkillsView;
  onView: (v: SkillsView) => void;
}) {
  const agentNames = inv.agents.filter((a) => filter.agents.includes(a.id)).map((a) => a.name);
  return (
    <div className="flex flex-col gap-2.5" role="search" aria-label="Filtros das skills">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative flex min-w-[16rem] flex-1 items-center">
          <span className="sr-only">Buscar por nome ou descrição</span>
          <Search size={14} className="pointer-events-none absolute left-2.5 text-fg-3" aria-hidden />
          <input
            ref={searchRef}
            type="search"
            value={filter.query}
            onChange={(e) => {
              const query = e.target.value;
              setFilter((f) => ({ ...f, query }));
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && filter.query) {
                e.preventDefault();
                setFilter((f) => ({ ...f, query: '' }));
              }
            }}
            placeholder="Buscar por nome ou descrição"
            className="h-8 w-full rounded-md border border-line bg-surface pr-8 pl-8 text-sm text-fg placeholder:text-fg-3 focus-visible:border-line-strong"
          />
          {!filter.query && (
            <span className="kbd pointer-events-none absolute right-2.5" aria-hidden>
              /
            </span>
          )}
        </label>
        <div className="flex items-center gap-0.5 rounded-md border border-line bg-surface p-0.5" role="group" aria-label="Agentes">
          <SegButton pressed={filter.agents.length === 0} onClick={() => setFilter((f) => ({ ...f, agents: [] }))}>
            Todos
          </SegButton>
          {inv.agents.map((a) => (
            <SegButton
              key={a.id}
              pressed={filter.agents.includes(a.id)}
              onClick={() => setFilter((f) => ({ ...f, agents: toggleIn(f.agents, a.id) }))}
              title={`${filter.agents.includes(a.id) ? `Tirar ${a.name} do` : `Incluir ${a.name} no`} filtro. Dá para marcar mais de um agente`}
            >
              <AgentIcon id={a.id} color={a.color} size="sm" />
              <span className="hidden lg:inline">{a.name}</span>
              <span className="sr-only lg:hidden">{a.name}</span>
            </SegButton>
          ))}
        </div>
        <div className="flex items-center gap-0.5 rounded-md border border-line bg-surface p-0.5" role="group" aria-label="Visualização">
          <SegButton pressed={view === 'table'} onClick={() => onView('table')} title="Skills em linhas, agentes em colunas">
            <Table2 size={13} aria-hidden />
            Tabela
          </SegButton>
          <SegButton pressed={view === 'tree'} onClick={() => onView('tree')} title="Skills pela pasta onde estão guardadas">
            <ListTree size={13} aria-hidden />
            Árvore
          </SegButton>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <ChipGroup label={agentNames.length ? `Estado no ${listOr.format(agentNames)}` : 'Estado'} info={<StateGuide />}>
          {STATE_ORDER.filter((s) => counts.states[s] > 0 || filter.states.includes(s)).map((s) => (
            <Chip key={s} pressed={filter.states.includes(s)} onClick={() => setFilter((f) => ({ ...f, states: toggleIn(f.states, s) }))} title={STATE_META[s].hint}>
              <StateBadge state={s} count={counts.states[s]} />
            </Chip>
          ))}
        </ChipGroup>
        <ChipGroup label="Origem">
          {ORIGIN_FILTERS.filter((o) => counts.origins[o] > 0 || filter.origins.includes(o)).map((o) => (
            <Chip key={o} pressed={filter.origins.includes(o)} onClick={() => setFilter((f) => ({ ...f, origins: toggleIn(f.origins, o) }))}>
              <span className="inline-flex h-5.5 items-center gap-1 px-1.5 text-xs font-medium text-fg-2">
                {ORIGIN_META[o].label}
                <span className="num text-fg-3">{counts.origins[o]}</span>
              </span>
            </Chip>
          ))}
        </ChipGroup>
        {filtered && (
          <button type="button" className="btn btn-ghost h-6 px-2 text-xs" onClick={() => setFilter(() => EMPTY_FILTER)}>
            <X size={12} aria-hidden />
            Limpar filtros
          </button>
        )}
      </div>
    </div>
  );
}

function ChipGroup({ label, info, children }: { label: string; info?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label={label}>
      <span className="text-xs font-medium text-fg-2">{label}</span>
      {info ?? <span className="w-1" />}
      {children}
    </div>
  );
}

function Chip({ pressed, onClick, title, children }: { pressed: boolean; onClick: () => void; title?: string; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={pressed} onClick={onClick} title={title} className="filter-chip rounded-md">
      {children}
    </button>
  );
}

function SegButton({ pressed, onClick, title, children }: { pressed: boolean; onClick: () => void; title?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      title={title}
      className={`inline-flex h-6.5 items-center gap-1.5 rounded-[5px] px-2 text-xs font-medium transition-colors ${
        pressed ? 'bg-surface-active text-fg' : 'text-fg-2 hover:bg-surface-hover hover:text-fg'
      }`}
    >
      {children}
    </button>
  );
}

// ---------- rows ----------

type OnPlace = (anchor: HTMLElement, at: { skill: string; agent: string }) => void;

const Row = memo(function Row({
  skill,
  agents,
  selected,
  open,
  onSelect,
  onCell,
  onPlace,
  onOpen,
}: {
  skill: Skill;
  agents: AgentInfo[];
  selected: boolean;
  open: boolean;
  onSelect: (name: string) => void;
  onCell: (req: OpRequest) => void;
  onPlace: OnPlace;
  onOpen: (name: string) => void;
}) {
  const description = skill.copies.find((c) => c.frontmatter.description)?.frontmatter.description;
  const problems = skill.copies.flatMap((c) => c.frontmatter.errors);
  return (
    <tr className="matrix-row" aria-selected={selected}>
      <td className="pl-3">
        <Checkbox checked={selected} label={`Selecionar ${skill.name}`} onChange={() => onSelect(skill.name)} />
      </td>
      <th scope="row" className="max-w-0 pr-3 text-left font-normal">
        <span className="flex items-center gap-1.5">
          {/* name and description are one target */}
          <button
            type="button"
            className="skill-open min-w-0 flex-1 py-2 text-left"
            aria-current={open ? 'true' : undefined}
            aria-label={`Abrir o detalhe de ${skill.name}`}
            onClick={() => onOpen(skill.name)}
          >
            <span className="skill-link block truncate font-medium text-fg">{skill.name}</span>
            {description && (
              <span className="block truncate text-xs text-fg-3" title={description}>
                {description}
              </span>
            )}
          </button>
          {problems.length > 0 && (
            <TriangleAlert size={12} className="shrink-0 text-warn" aria-label={`Alerta: ${problems.join('; ')}`}>
              <title>{problems.join('; ')}</title>
            </TriangleAlert>
          )}
        </span>
      </th>
      {agents.map((a) => (
        <MatrixCell key={a.id} skill={skill} agent={a} labelled={agents.length <= 2} onCell={onCell} onPlace={onPlace} />
      ))}
    </tr>
  );
});

/** Switch (when it applies) and state. The state is a button: it says where the skill is and opens it in the editor. */
function MatrixCell({
  skill,
  agent,
  labelled,
  onCell,
  onPlace,
}: {
  skill: Skill;
  agent: AgentInfo;
  /** few columns: there is room for the state's name */
  labelled: boolean;
  onCell: (req: OpRequest) => void;
  onPlace: OnPlace;
}) {
  const cell = skill.cells[agent.id];
  const action = cellAction(cell, agent, hasSharedCopy(skill));
  const states = cell?.states ?? ['off'];
  const color = agentIdentity(agent.id, agent.color).color;
  return (
    <td className="px-2 py-1.5">
      <span className="flex items-center gap-1.5">
        {action && (
          <button
            type="button"
            role="switch"
            aria-checked={action === 'deactivate'}
            aria-label={`${action === 'activate' ? 'Ativar' : 'Desativar'} ${skill.name} no ${agent.name}`}
            title={`${action === 'activate' ? 'Ativar' : 'Desativar'} no ${agent.name} (abre a prévia)`}
            className="switch"
            style={{ '--agent': color } as CSSProperties}
            onClick={() => onCell({ op: action, skill: skill.name, agent: agent.id })}
          />
        )}
        {/* keeps the states of a column aligned, with or without a switch */}
        {!action && agent.writable && states.length <= 2 && <span className="w-7 shrink-0" aria-hidden />}
        <button
          type="button"
          className="cell-state"
          data-off={states.every((s) => s === 'off') || undefined}
          aria-haspopup="dialog"
          aria-expanded="false"
          aria-label={`${skill.name} no ${agent.name}: ${states.map((s) => STATE_META[s].label).join(', ')}. Ver onde está`}
          title={`${states.map((s) => STATE_META[s].label).join(', ')}: ver onde está`}
          onClick={(e) => onPlace(e.currentTarget, { skill: skill.name, agent: agent.id })}
        >
          {states.map((s) => (
            <StateBadge key={s} state={s} compact={!labelled || states.length > 1} plain />
          ))}
        </button>
      </span>
    </td>
  );
}

function Checkbox({
  checked,
  indeterminate = false,
  disabled = false,
  label,
  onChange,
}: {
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  label: string;
  onChange: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return (
    <input
      ref={ref}
      type="checkbox"
      className="matrix-check size-3.5 align-middle"
      checked={checked}
      disabled={disabled}
      onChange={onChange}
      aria-label={label}
    />
  );
}

// ---------- batch bar ----------

function BatchBar({ inv, skills, onClear }: { inv: Inventory; skills: Skill[]; onClear: () => void }) {
  const preview = usePreview();
  const writable = inv.agents.filter((a) => a.writable);
  const [agentId, setAgentId] = useState<string>(() => writable[0]?.id ?? '');
  const agent = writable.find((a) => a.id === agentId);

  const plans = useMemo(() => {
    const of = (k: BatchKind) => batchRequests(k, skills, agentId || null, inv.agents);
    return { activate: of('activate'), deactivate: of('deactivate'), remove: of('remove') };
  }, [skills, agentId, inv.agents]);

  const run = (k: BatchKind) => {
    const { requests } = plans[k];
    if (requests.length) preview.open({ requests }, { onDone: onClear });
  };
  const n = (k: BatchKind) => plans[k].requests.length;
  const rowsFor = (k: BatchKind) => skills.length - plans[k].skipped.length;
  const hint = (k: BatchKind, verb: string) =>
    rowsFor(k) === skills.length
      ? `${verb} as ${skills.length} selecionadas`
      : `${verb} ${rowsFor(k)} de ${skills.length}; as outras não se aplicam (${plans[k].skipped.slice(0, 4).join(', ')}${plans[k].skipped.length > 4 ? '…' : ''})`;

  return (
    <div className="pointer-events-none sticky bottom-4 z-30 mt-4 flex justify-center">
      <div
        className="batch-bar pointer-events-auto flex flex-wrap items-center gap-2 rounded-xl border border-line-strong bg-surface-2 py-1.5 pr-1.5 pl-3 shadow-pop"
        role="toolbar"
        aria-label="Ações em lote"
      >
        <span className="num text-sm font-medium text-fg" aria-live="polite">
          {plural(skills.length, 'selecionada', 'selecionadas')}
        </span>
        <span className="h-5 w-px bg-line-strong" aria-hidden />
        {writable.length > 0 && (
          <>
            <label className="flex items-center gap-1.5 text-xs text-fg-2">
              No agente
              <select
                value={agentId}
                onChange={(e) => setAgentId(e.target.value)}
                className="h-7 rounded-md border border-line-strong bg-surface px-1.5 text-sm text-fg"
              >
                {writable.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="btn btn-outline" disabled={n('activate') === 0} onClick={() => run('activate')} title={hint('activate', 'Ativar')}>
              Ativar
              <span className="num text-fg-3">{rowsFor('activate')}</span>
            </button>
            <button
              type="button"
              className="btn btn-outline"
              disabled={n('deactivate') === 0}
              onClick={() => run('deactivate')}
              title={hint('deactivate', 'Desativar')}
            >
              Desativar
              <span className="num text-fg-3">{rowsFor('deactivate')}</span>
            </button>
            <span className="h-5 w-px bg-line-strong" aria-hidden />
          </>
        )}
        <button type="button" className="btn btn-outline btn-danger" disabled={n('remove') === 0} onClick={() => run('remove')} title={hint('remove', 'Remover')}>
          <Trash2 size={13} aria-hidden />
          Remover
          <span className="num opacity-70">{rowsFor('remove')}</span>
        </button>
        <button type="button" className="btn btn-ghost size-7 justify-center p-0" onClick={onClear} aria-label="Limpar seleção" title="Limpar seleção">
          <X size={14} aria-hidden />
        </button>
        {agent === undefined && writable.length === 0 && <span className="text-xs text-fg-3">Nenhum agente aceita edição</span>}
      </div>
    </div>
  );
}

// ---------- loading ----------

function MatrixSkeleton({ actions }: { actions: ReactNode }) {
  return (
    <div aria-busy="true" aria-label="Carregando as skills">
      <ScreenHeader title="Skills" subtitle={<span className="skeleton inline-block h-3.5 w-48 align-middle" />} actions={actions} />
      <div className="skeleton h-8 w-full" />
      <div className="mt-2.5 flex gap-1.5">
        {[24, 20, 18, 22, 16].map((w, i) => (
          <span key={i} className="skeleton h-5.5" style={{ width: `${w * 4}px` }} />
        ))}
      </div>
      <div className="panel mt-3 flex flex-col gap-2 p-3">
        {Array.from({ length: 8 }, (_, i) => (
          <span key={i} className="skeleton h-8 w-full" />
        ))}
      </div>
    </div>
  );
}
