import '@xyflow/react/dist/base.css';
import {
  Background,
  ConnectionMode,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  type AriaLabelConfig,
  type Edge,
  type Viewport,
} from '@xyflow/react';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import type { Point } from '../../types';
import { areaRect, countLabel, followers, neighbours, OBJECT, SKILL, STATUS_LABEL, type BoardModel } from './canvas-data';
import { nodeTypes, ToggleContext, type AreaNode, type ObjectNode } from './nodes';
import { DRAG_TYPE } from './SkillTray';

const LABELS: Partial<AriaLabelConfig> = {
  'node.a11yDescription.default': 'Enter abre os detalhes. As setas movem o objeto.',
  'node.a11yDescription.keyboardDisabled': 'Enter abre os detalhes. As setas movem o objeto; Delete tira do canva.',
  'node.a11yDescription.ariaLiveMessage': ({ x, y }) => `Objeto movido para ${Math.round(x)}, ${Math.round(y)}`,
  'edge.a11yDescription.default': 'Enter seleciona a ligação. Delete desfaz.',
  'controls.ariaLabel': 'Controles do canva',
  'controls.zoomIn.ariaLabel': 'Aproximar',
  'controls.zoomOut.ariaLabel': 'Afastar',
  'controls.fitView.ariaLabel': 'Ver tudo',
  'controls.interactive.ariaLabel': 'Travar o canva',
  'handle.ariaLabel': 'Ponto de ligação',
};

export type BoardProps = {
  model: BoardModel;
  /** Skills some agent uses. */
  active: Set<string>;
  /** Work tab: lines can be drawn and removed. */
  editable: boolean;
  viewport: Viewport | undefined;
  selected: string | null;
  /** Fits everything in view again when it changes. */
  fitKey: number;
  onSelect: (nodeId: string | null) => void;
  onToggle: (nodeId: string) => void;
  onMove: (positions: Record<string, Point>) => void;
  onViewport: (v: Viewport) => void;
  onLink: (a: string, b: string) => void;
  onDropSkill: (skillId: string, at: Point, over: string | null) => void;
  onDelete: (nodeIds: string[], edges: { source: string; target: string }[]) => void;
  /** Brings a node to the middle of the view when `key` changes. */
  center: { id: string; key: number } | null;
};

const FIT = { padding: '6%', maxZoom: 1 } as const;
const ANIM = () => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 250);
const nodeAt = (x: number, y: number) =>
  document
    .elementsFromPoint(x, y)
    .map((el) => el.closest<HTMLElement>('.react-flow__node:not(.react-flow__node-area)')?.dataset.id)
    .find((id) => id !== undefined) ?? null;

/** The model's nodes, keeping what React Flow knows about the ones already there (measurements, selection, drag). */
function toNodes(model: BoardModel, active: Set<string>, editable: boolean, prev: ObjectNode[]): ObjectNode[] {
  const old = new Map(prev.map((n) => [n.id, n]));
  return model.nodes.map((n): ObjectNode => {
    const before = old.get(n.id);
    const skill = n.kind === 'skill';
    const isActive = skill && n.skill !== null && active.has(n.skill.id);
    const sub = !skill ? (n.status ? STATUS_LABEL[n.status] : countLabel(n.total)) : n.skill === null ? 'skill não encontrada' : isActive ? 'skill em uso' : 'skill';
    return {
      ...before,
      id: n.id,
      type: skill ? 'skill' : 'object',
      position: before?.dragging ? before.position : n.pos,
      initialWidth: (skill ? SKILL : OBJECT).w,
      initialHeight: (skill ? SKILL : OBJECT).h,
      data: { node: n, active: isActive, linkable: editable },
      connectable: editable,
      deletable: editable || skill,
      ariaLabel: `${n.label}, ${sub}`,
    };
  });
}

export default function Board(props: BoardProps) {
  return (
    <ReactFlowProvider>
      <Flow {...props} />
    </ReactFlowProvider>
  );
}

function Flow({ model, active, editable, viewport, selected, fitKey, onSelect, onToggle, onMove, onViewport, onLink, onDropSkill, onDelete, center }: BoardProps) {
  const flow = useReactFlow();
  const [nodes, setNodes, onNodesChange] = useNodesState<ObjectNode>(useState(() => toNodes(model, active, editable, []))[0]);
  const [hovered, setHovered] = useState<string | null>(null);
  const [pickedEdges, setPickedEdges] = useState<Set<string>>(new Set());
  const drag = useRef<{ from: Point; start: Map<string, Point> } | null>(null);

  // the model decides which nodes exist and where
  useEffect(() => setNodes((prev) => toNodes(model, active, editable, prev)), [model, active, editable, setNodes]);

  /** Saves every place, not only the moved one: nothing else shifts when the library grows. */
  const commit = useCallback(
    (list: ObjectNode[]) => onMove(Object.fromEntries(list.map((n) => [n.id, { x: Math.round(n.position.x), y: Math.round(n.position.y) }]))),
    [onMove],
  );

  // arrow keys move without a drag: saved once they pause
  const latest = useRef(nodes);
  latest.current = nodes;
  const keyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (keyTimer.current && clearTimeout(keyTimer.current)), []);

  const areas = useMemo(() => {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    return model.areas.flatMap((a): AreaNode[] => {
      const members = a.members.flatMap((id) => byId.get(id) ?? []).map((n) => ({ kind: n.data.node.kind, pos: n.position }));
      if (members.length === 0) return [];
      const r = areaRect(members);
      const size = { width: r.w, height: r.h };
      return [{ id: a.id, type: 'area', position: { x: r.x, y: r.y }, origin: [0, 0], data: { label: a.label }, ...size, measured: size, zIndex: -1, dragHandle: '.canvas-area-title', selectable: false, focusable: false, connectable: false, deletable: false }];
    });
  }, [model.areas, nodes]);

  const focus = hovered ?? selected;
  const near = useMemo(() => (focus && model.nodes.some((n) => n.id === focus) ? neighbours(model, focus) : null), [model, focus]);

  const shownNodes = useMemo(() => {
    const own = nodes.map((n) => {
      const cls = [near?.has(n.id) ? 'near' : '', n.id === selected ? 'is-open' : ''].filter(Boolean).join(' ');
      return cls ? { ...n, className: cls } : n;
    });
    return [...areas, ...own] as (AreaNode | ObjectNode)[];
  }, [areas, nodes, near, selected]);

  const edges = useMemo(
    () =>
      model.edges.map((e): Edge => ({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: 'c',
        targetHandle: 'c',
        type: 'straight',
        selected: pickedEdges.has(e.id),
        selectable: editable,
        focusable: editable,
        deletable: editable,
        interactionWidth: editable ? 16 : 0,
        className: `line-${e.kind}${near && (e.source === focus || e.target === focus) ? ' near' : ''}`,
      })),
    [model.edges, near, focus, editable, pickedEdges],
  );

  const centered = useRef(center?.key);
  useEffect(() => {
    const node = center && model.nodes.find((n) => n.id === center.id);
    if (!node || centered.current === center.key) return;
    centered.current = center.key;
    // a side panel may be opening in the same click: wait for the canvas to have its new size
    setTimeout(() => void flow.setCenter(node.pos.x, node.pos.y, { zoom: Math.max(flow.getZoom(), 0.8), duration: ANIM() }), 60);
  }, [center, model, flow]);

  const firstFit = useRef(true);
  useEffect(() => {
    if (firstFit.current) {
      firstFit.current = false;
      return;
    }
    const t = setTimeout(() => void flow.fitView({ ...FIT, duration: ANIM() }), 60);
    return () => clearTimeout(t);
  }, [fitKey, flow]);

  const onKeyDown = (e: KeyboardEvent) => {
    const id = (e.target as HTMLElement).classList.contains('react-flow__node') ? (e.target as HTMLElement).dataset.id : undefined;
    if (!id) return;
    if (e.key === 'Enter') onSelect(id);
    if (e.key.startsWith('Arrow')) {
      if (keyTimer.current) clearTimeout(keyTimer.current);
      keyTimer.current = setTimeout(() => commit(latest.current), 300);
    }
  };

  const hasDrag = (e: DragEvent) => e.dataTransfer.types.includes(DRAG_TYPE);

  return (
    <div className="canvas-board" data-focus={near ? '' : undefined} onKeyDownCapture={onKeyDown}>
      <ToggleContext.Provider value={onToggle}>
        <ReactFlow<AreaNode | ObjectNode, Edge>
          nodes={shownNodes}
          edges={edges}
          nodeTypes={nodeTypes}
          nodeOrigin={[0.5, 0.5]}
          onNodesChange={(changes) => onNodesChange(changes as never)}
          onEdgesChange={(changes) => setPickedEdges((p) => new Set(changes.applyTo(edges.map((x) => ({ ...x, selected: p.has(x.id) }))).filter((x) => x.selected).map((x) => x.id)))}
          onNodeClick={(_, n) => n.type !== 'area' && onSelect(n.id)}
          onPaneClick={() => onSelect(null)}
          onNodeMouseEnter={(_, n) => n.type !== 'area' && setHovered(n.id)}
          onNodeMouseLeave={() => setHovered(null)}
          onNodeDragStart={(_, n) => {
            const ids = new Set(followers(model, n.id));
            drag.current = { from: { ...n.position }, start: new Map(nodes.filter((x) => ids.has(x.id) && !x.selected).map((x) => [x.id, x.position])) };
          }}
          onNodeDrag={(_, n) => {
            const d = drag.current;
            if (!d || d.start.size === 0) return;
            const dx = n.position.x - d.from.x;
            const dy = n.position.y - d.from.y;
            setNodes((prev) => prev.map((x) => (d.start.has(x.id) ? { ...x, position: { x: d.start.get(x.id)!.x + dx, y: d.start.get(x.id)!.y + dy } } : x)));
          }}
          onNodeDragStop={(_, n) => {
            const start = drag.current?.from;
            drag.current = null;
            if (editable && n.id.startsWith('skill:') && start) {
              const over = flow.getIntersectingNodes({ id: n.id }).find((x) => x.id.startsWith('folder:'));
              if (over) {
                // dropped on a folder: linked, and back where it was instead of hidden under it
                setNodes((prev) => prev.map((x) => (x.id === n.id ? { ...x, position: start, dragging: false } : x)));
                onLink(n.id, over.id);
                return;
              }
            }
            // the followers' last move is still in the state updater
            setNodes((prev) => {
              queueMicrotask(() => commit(prev.map((x) => (x.id === n.id ? { ...x, position: n.position } : x))));
              return prev;
            });
          }}
          onSelectionDragStop={() => setNodes((prev) => (queueMicrotask(() => commit(prev)), prev))}
          onConnectEnd={(e, c) => {
            if (!c.fromNode) return;
            const p = 'changedTouches' in e ? e.changedTouches[0]! : e;
            const to = nodeAt(p.clientX, p.clientY) ?? c.toNode?.id;
            if (to && to !== c.fromNode.id) onLink(c.fromNode.id, to);
          }}
          onBeforeDelete={async ({ nodes: ns, edges: es }) => {
            const ids = ns.filter((n) => n.type !== 'area').map((n) => n.id);
            // React Flow adds every line of a deleted node: only the lines picked by themselves count
            onDelete(ids, es.filter((x) => !ids.includes(x.source) && !ids.includes(x.target)).map(({ source, target }) => ({ source, target })));
            return false;
          }}
          onMoveEnd={(event, v) => event && onViewport(v)}
          onDragOver={(e) => {
            if (!hasDrag(e)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
          }}
          onDrop={(e) => {
            if (!hasDrag(e)) return;
            e.preventDefault();
            const at = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
            onDropSkill(e.dataTransfer.getData(DRAG_TYPE), { x: Math.round(at.x), y: Math.round(at.y) }, nodeAt(e.clientX, e.clientY));
          }}
          {...(viewport ? { defaultViewport: viewport } : { fitView: true, fitViewOptions: FIT })}
          minZoom={0.08}
          maxZoom={2}
          panOnScroll
          zIndexMode="manual"
          selectNodesOnDrag={false}
          nodeDragThreshold={4}
          connectionMode={ConnectionMode.Loose}
          connectionRadius={36}
          deleteKeyCode={['Backspace', 'Delete']}
          ariaLabelConfig={LABELS}
          aria-label="Canva de pacotes"
        >
          <Background gap={24} size={1} />
          <Controls showInteractive={false} position="bottom-left" fitViewOptions={FIT} />
        </ReactFlow>
      </ToggleContext.Provider>
    </div>
  );
}
