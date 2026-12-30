import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { BookOpenText, ChevronDown, ChevronUp, CircleAlert, FolderPen, Package, type LucideIcon } from 'lucide-react';
import { createContext, memo, useContext } from 'react';
import { countLabel, isOpen, STATUS_LABEL, type BoardNode, type NodeKind } from './canvas-data';

export type ObjectData = { node: BoardNode; active: boolean; linkable: boolean };
export type AreaData = { label: string };
export type ObjectNode = Node<ObjectData, 'object' | 'skill'>;
export type AreaNode = Node<AreaData, 'area'>;

/** Shows or hides an object's skills (from the button on the object itself). */
export const ToggleContext = createContext<(nodeId: string) => void>(() => {});

const ICON: Record<Exclude<NodeKind, 'skill'>, LucideIcon> = { package: Package, playbook: BookOpenText, folder: FolderPen };
/** Lines run center to center, so every node has one hidden handle in its middle. */
const Center = () => (
  <>
    <Handle id="c" type="source" position={Position.Top} isConnectable={false} className="handle-center" />
    <Handle id="c" type="target" position={Position.Top} isConnectable={false} className="handle-center" />
  </>
);

const Link = () => <Handle id="link" type="source" position={Position.Right} className="handle-link" title="Arraste até outro objeto para ligar" />;

const ObjectView = memo(function ObjectView({ id, data }: NodeProps<ObjectNode>) {
  const { node, linkable } = data;
  const toggle = useContext(ToggleContext);
  const kind = node.kind as Exclude<NodeKind, 'skill'>;
  const Icon = ICON[kind];
  const open = isOpen(node);
  return (
    <div className="canvas-object" data-kind={kind} data-status={node.status}>
      <Center />
      <span className="canvas-object-icon">
        <Icon size={16} aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 font-medium text-fg [overflow-wrap:anywhere]">{node.label}</span>
        <span className="num block truncate text-xs text-fg-2">
          {node.status && node.status !== 'saved' ? STATUS_LABEL[node.status].split(',')[0] : countLabel(node.total)}
        </span>
      </span>
      {kind !== 'folder' && node.total > 0 && (
        <button
          type="button"
          className="icon-btn nodrag nopan"
          aria-label={`${open ? 'Ocultar' : 'Mostrar'} as skills de ${node.label}`}
          title={open ? 'Ocultar skills' : 'Mostrar skills'}
          onClick={(e) => {
            e.stopPropagation();
            toggle(id);
          }}
          onKeyDown={(e) => e.stopPropagation()}
        >
          {open ? <ChevronUp size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />}
        </button>
      )}
      {linkable && <Link />}
    </div>
  );
});

const SkillView = memo(function SkillView({ data }: NodeProps<ObjectNode>) {
  const { node, active, linkable } = data;
  return (
    <div className="canvas-skill" data-active={active || undefined} data-lost={node.skill === null || undefined}>
      <Center />
      <span className="canvas-skill-dot" aria-hidden />
      <span className="canvas-skill-label">
        {node.skill === null && <CircleAlert size={11} className="mr-1 inline text-warn" aria-label="não encontrada:" />}
        {node.label}
      </span>
      {linkable && <Link />}
    </div>
  );
});

const AreaView = memo(function AreaView({ data }: NodeProps<AreaNode>) {
  return (
    <div className="canvas-area">
      <span className="canvas-area-title" title="Arraste para mover o grupo inteiro">
        {data.label}
      </span>
    </div>
  );
});

export const nodeTypes = { object: ObjectView, skill: SkillView, area: AreaView };
