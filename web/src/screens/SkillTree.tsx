import { ChevronRight, ChevronsDownUp, ChevronsUpDown, Folder, FolderOpen, Lock, Puzzle, Share2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { AgentIcon } from '../components/AgentIcon';
import { OpenEditorButton } from '../components/SkillPlace';
import { StateBadge } from '../components/StateBadge';
import { plural } from '../components/ui';
import { tildePath } from '../preview';
import type { AgentId, AgentInfo, Inventory, PackageSkill, Skill } from '../types';
import { PackageBranch } from './PackageRows';
import { buildTree, packageTree, type TreeFolder, type TreeSkill } from './tree-data';

const folderKey = (owner: string, f: TreeFolder) => `${owner}\n${f.path}`;

/**
 * The same skills by where they sit on disk: owner → folder → skill. Nested lists with disclosure buttons, so the
 * keyboard and screen readers need nothing special. A search opens every folder.
 */
export function SkillTree({
  inv,
  skills,
  packages,
  chosen,
  searching,
  openSkill,
  openPackage,
  onOpen,
  onOpenPackage,
}: {
  inv: Inventory;
  skills: Skill[];
  packages: PackageSkill[];
  chosen: AgentId[];
  searching: boolean;
  openSkill: string | null;
  openPackage: string | null;
  onOpen: (name: string) => void;
  onOpenPackage: (id: string) => void;
}) {
  const owners = useMemo(() => buildTree(skills, inv.agents, chosen), [skills, inv.agents, chosen]);
  // plugin folders start closed: there are many and they are read-only
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const isOpen = (key: string, f?: TreeFolder) => searching || (toggled[key] ?? f?.plugin === undefined);
  const isOpenPackage = (key: string) => searching || (toggled[key] ?? false);
  const setAll = (open: boolean) =>
    setToggled(
      Object.fromEntries([
        ...owners.flatMap((o) => [[o.owner, true], ...o.folders.map((f) => [folderKey(o.owner, f), open])]),
        ['packages', open],
        ...packageTree(packages).map((f) => [`packages\n${f.name}`, open]),
      ]),
    );

  return (
    <div>
      {!searching && owners.length + packages.length > 0 && (
        <div className="flex justify-end gap-1 border-b border-line px-2 py-1.5">
          <button type="button" className="btn btn-ghost" onClick={() => setAll(true)}>
            <ChevronsUpDown size={13} aria-hidden />
            Abrir todas as pastas
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => setAll(false)}>
            <ChevronsDownUp size={13} aria-hidden />
            Fechar todas
          </button>
        </div>
      )}
      <ul className="tree p-2" aria-label="Skills por pasta">
        {owners.map((o) => {
          const agent = inv.agents.find((a) => a.id === o.owner);
          const open = isOpen(o.owner);
          return (
            <li key={o.owner}>
              <button type="button" className="tree-node font-semibold text-fg" aria-expanded={open} disabled={searching} onClick={() => setToggled((t) => ({ ...t, [o.owner]: !open }))}>
                <Chevron open={open} />
                {agent ? (
                  <AgentIcon id={agent.id} color={agent.color} size="sm" />
                ) : (
                  <span className="inline-flex size-5 items-center justify-center text-fg-2">
                    <Share2 size={14} aria-hidden />
                  </span>
                )}
                {agent?.name ?? 'Compartilhadas'}
                <span className="num font-normal text-fg-3">{plural(o.count, 'skill', 'skills')}</span>
              </button>
              {open && (
                <ul className="tree-branch">
                  {o.folders.map((f) => {
                    const key = folderKey(o.owner, f);
                    const fOpen = isOpen(key, f);
                    const Icon = f.plugin !== undefined ? Puzzle : fOpen ? FolderOpen : Folder;
                    return (
                      <li key={key}>
                        <button type="button" className="tree-node" aria-expanded={fOpen} disabled={searching} onClick={() => setToggled((t) => ({ ...t, [key]: !fOpen }))}>
                          <Chevron open={fOpen} />
                          <Icon size={14} className="shrink-0 text-fg-2" aria-hidden />
                          {f.plugin !== undefined && <span className="shrink-0 font-medium text-fg">{f.plugin}</span>}
                          <span className="truncate font-mono text-xs text-fg-2" title={tildePath(f.path, inv.home)}>
                            {tildePath(f.path, inv.home)}
                          </span>
                          {f.mode === 'read' && f.plugin === undefined && <Lock size={11} className="shrink-0 text-fg-3" aria-label="somente leitura" />}
                          <span className="num shrink-0 text-xs text-fg-3">{f.skills.length}</span>
                        </button>
                        {fOpen && (
                          <ul className="tree-branch">
                            {f.skills.map((s) => (
                              <Leaf key={s.copy.id} item={s} agents={inv.agents} home={inv.home} current={openSkill === s.skill.name} onOpen={onOpen} />
                            ))}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
        <PackageBranch inv={inv} skills={packages} isOpen={isOpenPackage} locked={searching} current={openPackage} onToggle={(k) => setToggled((t) => ({ ...t, [k]: !isOpenPackage(k) }))} onOpen={onOpenPackage} />
      </ul>
    </div>
  );
}

function Chevron({ open }: { open: boolean }) {
  return <ChevronRight size={13} className={`shrink-0 text-fg-3 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden />;
}

function Leaf({ item, agents, home, current, onOpen }: { item: TreeSkill; agents: AgentInfo[]; home: string; current: boolean; onOpen: (name: string) => void }) {
  const { skill, copy, label, state, usedBy } = item;
  const target = !copy.isLink ? null : copy.realPath === null ? `${copy.linkTarget ?? '?'} (não existe)` : tildePath(copy.realPath, home);
  const users = agents.filter((a) => usedBy.includes(a.id));
  return (
    <li className="tree-leaf">
      <button
        type="button"
        className="skill-link min-w-0 truncate font-medium text-fg"
        aria-current={current ? 'true' : undefined}
        onClick={() => onOpen(skill.name)}
        title={copy.frontmatter.description ?? `Abrir o detalhe de ${skill.name}`}
      >
        {label}
      </button>
      <span className="hidden min-w-0 flex-1 truncate font-mono text-xs text-fg-3 md:block" title={target ?? undefined}>
        {target && `→ ${target}`}
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-2">
        <span className="flex gap-1" title={users.length ? `Em uso por ${users.map((a) => a.name).join(', ')}` : 'Nenhum agente usa'}>
          <span className="sr-only">{users.length ? `Em uso por ${users.map((a) => a.name).join(', ')}` : 'Nenhum agente usa'}</span>
          {users.map((a) => (
            <AgentIcon key={a.id} id={a.id} color={a.color} size="sm" />
          ))}
        </span>
        <span className="flex w-29 justify-start">
          <StateBadge state={state} />
        </span>
        <OpenEditorButton copy={copy} compact label={skill.name} />
      </span>
    </li>
  );
}
