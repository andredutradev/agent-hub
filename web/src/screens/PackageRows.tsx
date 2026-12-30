import { ChevronRight, Lock, Package } from 'lucide-react';
import { memo, useMemo, type CSSProperties } from 'react';
import { agentIdentity } from '../agents';
import { AgentIcon } from '../components/AgentIcon';
import { OpenEditorButton } from '../components/SkillPlace';
import { StateBadge } from '../components/StateBadge';
import { plural } from '../components/ui';
import { tildePath } from '../preview';
import type { AgentInfo, CellState, Inventory, OpRequest, PackageSkill } from '../types';
import { ORIGIN_META } from './matrix-data';
import { usesOf, type Use } from './packages/canvas-data';
import { packageTree } from './tree-data';

const STATE: Record<Use['state'], CellState> = { off: 'off', on: 'external', shared: 'external', disabled: 'disabled' };

/** The switch of one agent: turning on links the skill, turning off takes back what brought it in. */
function toggleOf(skill: PackageSkill, u: Use): { on: boolean; req: OpRequest } | null {
  if (u.state === 'off' || u.state === 'disabled') return { on: false, req: { op: 'activatePackage', skillId: skill.id, target: u.target } };
  return u.off && { on: true, req: u.off };
}

/** Last group of the table: skills kept in the packages folder, whether or not an agent uses them. */
export function PackageRows({
  inv,
  skills,
  agents,
  open,
  locked,
  current,
  onToggle,
  onCell,
  onOpen,
}: {
  inv: Inventory;
  skills: PackageSkill[];
  agents: AgentInfo[];
  open: boolean;
  /** a search keeps it open */
  locked: boolean;
  current: string | null;
  onToggle: () => void;
  onCell: (req: OpRequest) => void;
  onOpen: (id: string) => void;
}) {
  return (
    <tbody aria-labelledby="group-packages">
      <tr className="matrix-group">
        <td />
        <td colSpan={agents.length + 1}>
          <button
            type="button"
            id="group-packages"
            className="group flex h-8 w-full items-center gap-1.5 rounded-sm text-left text-xs font-semibold text-fg-2 hover:text-fg"
            aria-expanded={open}
            onClick={onToggle}
            disabled={locked}
          >
            <ChevronRight size={13} className={`transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden />
            {ORIGIN_META.packages.group}
            <span className="num font-medium text-fg-3">{skills.length}</span>
            {!open && <span className="font-normal text-fg-3">· guardadas na pasta de pacotes, prontas para ativar</span>}
          </button>
        </td>
      </tr>
      {open && skills.map((s) => <Row key={s.id} inv={inv} skill={s} agents={agents} current={current === s.id} onCell={onCell} onOpen={onOpen} />)}
    </tbody>
  );
}

const Row = memo(function Row({ inv, skill, agents, current, onCell, onOpen }: { inv: Inventory; skill: PackageSkill; agents: AgentInfo[]; current: boolean; onCell: (req: OpRequest) => void; onOpen: (id: string) => void }) {
  const uses = useMemo(() => usesOf(skill, inv), [skill, inv]);
  const where = skill.package ?? `playbooks/${skill.playbook}`;
  return (
    <tr className="matrix-row">
      <td />
      <th scope="row" className="max-w-0 pr-3 text-left font-normal">
        <button type="button" className="skill-open w-full min-w-0 py-2 text-left" aria-current={current ? 'true' : undefined} aria-label={`Abrir o detalhe de ${skill.name}, de ${where}`} onClick={() => onOpen(skill.id)}>
          <span className="skill-link block truncate font-medium text-fg">{skill.name}</span>
          <span className="block truncate text-xs text-fg-3" title={skill.description}>
            <span className="text-fg-2">{where}</span>
            {skill.description && ` · ${skill.description}`}
          </span>
        </button>
      </th>
      {agents.map((a) => {
        const u = uses.find((x) => x.target === a.id);
        const t = u ? toggleOf(skill, u) : null;
        const verb = t?.on ? 'Desativar' : 'Ativar';
        return (
          <td key={a.id} className="px-2 py-1.5">
            <span className="flex items-center gap-1.5">
              {t ? (
                <button
                  type="button"
                  role="switch"
                  aria-checked={t.on}
                  aria-label={`${verb} ${skill.name}, de ${where}, no ${a.name}`}
                  title={`${verb} no ${a.name} (abre a prévia)`}
                  className="switch"
                  style={{ '--agent': agentIdentity(a.id, a.color).color } as CSSProperties}
                  onClick={() => onCell(t.req)}
                />
              ) : (
                a.writable && <span className="w-7 shrink-0" aria-hidden />
              )}
              <StateBadge state={STATE[u?.state ?? 'off']} compact={agents.length > 2} plain />
            </span>
          </td>
        );
      })}
    </tr>
  );
});

/** Last branch of the tree: package → skill. */
export function PackageBranch({
  inv,
  skills,
  isOpen,
  locked,
  current,
  onToggle,
  onOpen,
}: {
  inv: Inventory;
  skills: PackageSkill[];
  isOpen: (key: string) => boolean;
  locked: boolean;
  current: string | null;
  onToggle: (key: string) => void;
  onOpen: (id: string) => void;
}) {
  const folders = useMemo(() => packageTree(skills), [skills]);
  if (folders.length === 0) return null;
  const open = isOpen('packages');
  return (
    <li>
      <button type="button" className="tree-node font-semibold text-fg" aria-expanded={open} disabled={locked} onClick={() => onToggle('packages')}>
        <ChevronRight size={13} className={`shrink-0 text-fg-3 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden />
        <span className="inline-flex size-5 items-center justify-center text-fg-2">
          <Package size={14} aria-hidden />
        </span>
        {ORIGIN_META.packages.group}
        <span className="num font-normal text-fg-3">{plural(skills.length, 'skill', 'skills')}</span>
        <Lock size={11} className="shrink-0 text-fg-3" aria-label="somente leitura" />
      </button>
      {open && (
        <ul className="tree-branch">
          {folders.map((f) => {
            const key = `packages\n${f.name}`;
            const fOpen = isOpen(key);
            return (
              <li key={key}>
                <button type="button" className="tree-node" aria-expanded={fOpen} disabled={locked} onClick={() => onToggle(key)}>
                  <ChevronRight size={13} className={`shrink-0 text-fg-3 transition-transform ${fOpen ? 'rotate-90' : ''}`} aria-hidden />
                  <Package size={14} className="shrink-0 text-fg-2" aria-hidden />
                  <span className="truncate font-mono text-xs text-fg-2">{f.name}</span>
                  <span className="num shrink-0 text-xs text-fg-3">{f.skills.length}</span>
                </button>
                {fOpen && (
                  <ul className="tree-branch">
                    {f.skills.map((s) => (
                      <Leaf key={s.id} inv={inv} skill={s} current={current === s.id} onOpen={onOpen} />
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
}

function Leaf({ inv, skill, current, onOpen }: { inv: Inventory; skill: PackageSkill; current: boolean; onOpen: (id: string) => void }) {
  const users = useMemo(() => {
    const on = usesOf(skill, inv).filter((u) => u.state === 'on' || u.state === 'shared').map((u) => u.target);
    return inv.agents.filter((a) => on.includes(a.id));
  }, [skill, inv]);
  const label = users.length ? `Em uso por ${users.map((a) => a.name).join(', ')}` : 'Nenhum agente usa';
  const path = tildePath(skill.copy.path, inv.home);
  return (
    <li className="tree-leaf">
      <button type="button" className="skill-link min-w-0 truncate font-medium text-fg" aria-current={current ? 'true' : undefined} onClick={() => onOpen(skill.id)} title={skill.description ?? `Abrir o detalhe de ${skill.name}`}>
        {skill.name}
      </button>
      <span className="hidden min-w-0 flex-1 truncate font-mono text-xs text-fg-3 md:block" title={path}>
        {path}
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-2">
        <span className="flex gap-1" title={label}>
          <span className="sr-only">{label}</span>
          {users.map((a) => (
            <AgentIcon key={a.id} id={a.id} color={a.color} size="sm" />
          ))}
        </span>
        <OpenEditorButton copy={skill.copy} compact label={skill.name} />
      </span>
    </li>
  );
}
