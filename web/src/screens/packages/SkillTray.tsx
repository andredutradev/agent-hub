import { ChevronRight, FolderPlus, GripVertical, Search, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Popover, usePopover } from '../../components/Popover';
import { plural } from '../../components/ui';
import type { Catalog, DraftFolder, PackageSkill } from '../../types';
import { FolderChecks } from './panels';

export const DRAG_TYPE = 'application/x-agent-hub-skill';

/** Every skill of the library, by package: drag one onto the canvas, or click to put it there. */
export function SkillTray({
  cat,
  shown,
  folders,
  onPick,
  onLink,
  onClose,
}: {
  cat: Catalog;
  shown: Set<string>;
  /** Folders of the work tab; null in the library, where skills only show or hide. */
  folders: DraftFolder[] | null;
  onPick: (s: PackageSkill) => void;
  onLink: (s: PackageSkill, folderId: string, on: boolean) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const pop = usePopover<PackageSkill>();
  const query = q.trim().toLowerCase();
  const groups = useMemo(() => {
    const byId = new Map(cat.skills.map((s) => [s.id, s]));
    return cat.packages.flatMap((p) => {
      const all = p.skillIds.flatMap((id) => byId.get(id) ?? []);
      const skills = query ? all.filter((s) => s.name.toLowerCase().includes(query) || p.name.toLowerCase().includes(query) || s.description?.toLowerCase().includes(query)) : all;
      return skills.length ? [{ pkg: p, skills }] : [];
    });
  }, [cat, query]);
  const found = groups.reduce((n, g) => n + g.skills.length, 0);

  return (
    <aside className="canvas-side left-0 w-[min(17rem,100%)] border-r" aria-label="Lista de skills">
      <div className="flex flex-col gap-2 border-b border-line p-3">
        <div className="flex items-center gap-2">
          <h2 className="flex-1 pl-1 font-semibold text-fg">Skills</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Fechar a lista de skills">
            <X size={15} aria-hidden />
          </button>
        </div>
        <label className="relative block">
          <span className="sr-only">Buscar skills</span>
          <Search size={13} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-fg-3" aria-hidden />
          <input type="search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nome, pacote ou descrição" className="field w-full pl-8" />
        </label>
        <p className="pl-1 text-xs text-pretty text-fg-2" aria-live="polite">
          {query ? plural(found, 'skill encontrada', 'skills encontradas') : folders ? 'Arraste para o canva, ou direto sobre uma pasta.' : 'Arraste para o canva, ou clique para mostrar.'}
        </p>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
        {groups.map(({ pkg, skills }) => {
          const isOpen = query !== '' || (open[pkg.id] ?? false);
          return (
            <li key={pkg.id}>
              <button type="button" className="tree-node" aria-expanded={isOpen} disabled={query !== ''} onClick={() => setOpen((o) => ({ ...o, [pkg.id]: !isOpen }))}>
                <ChevronRight size={13} className={`shrink-0 text-fg-3 transition-transform ${isOpen ? 'rotate-90' : ''}`} aria-hidden />
                <span className="min-w-0 flex-1 truncate font-medium text-fg" title={pkg.id}>
                  {pkg.name}
                </span>
                <span className="num text-xs text-fg-3">{skills.length}</span>
              </button>
              {isOpen && (
                <ul className="mb-1">
                  {skills.map((s) => (
                    <li
                      key={s.id}
                      className="tray-item"
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData(DRAG_TYPE, s.id);
                        e.dataTransfer.effectAllowed = 'copy';
                      }}
                    >
                      <GripVertical size={12} className="shrink-0 text-fg-3" aria-hidden />
                      <button type="button" className="min-w-0 flex-1 truncate py-1.5 text-left" title={s.description ?? s.name} onClick={() => onPick(s)}>
                        {s.name}
                        {shown.has(s.id) && <span className="ml-1.5 text-xs text-fg-3">no canva</span>}
                      </button>
                      {folders && (
                        <button type="button" className="icon-btn" aria-haspopup="dialog" aria-label={`Adicionar ${s.name} a uma pasta`} title="Adicionar à pasta…" onClick={(e) => pop.toggle(e.currentTarget, s)}>
                          <FolderPlus size={13} aria-hidden />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
        {groups.length === 0 && <li className="px-3 py-8 text-center text-fg-2">Nenhuma skill encontrada.</li>}
      </ul>
      {pop.open && folders && (
        <Popover anchor={pop.open.anchor} title={`Adicionar ${pop.open.data.name}`} width={280} onClose={pop.close}>
          <FolderChecks skill={pop.open.data} folders={folders} onToggle={(id, on) => onLink(pop.open!.data, id, on)} />
        </Popover>
      )}
    </aside>
  );
}
