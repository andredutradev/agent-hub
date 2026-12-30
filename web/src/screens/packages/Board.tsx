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
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import type { Point } from '../../types';
import { areaRect, countLabel, followers, neighbours, OBJECT, SKILL, STATUS_LABEL, type BoardModel } from './canvas-data';
import { nodeTypes, ToggleContext, type AreaNode, type ObjectNode } from './nodes';
import { DRAG_TYPE } from './SkillTray';

const labels = (editable: boolean): Partial<AriaLabelConfig> => ({
  'node.a11yDescription.default': `Enter abre os detalhes, e Enter de novo leva até eles. Com os detalhes abertos, as setas movem o objeto e Delete tira ${editable ? 'da aba' : 'a skill do canva'}.`,
  'node.a11yDescription.ariaLiveMessage': ({ x, y }) => `Objeto movido para ${Math.round(x)}, ${Math.round(y)}`,
  'edge.a11yDescription.default': 'Enter seleciona a ligação. Delete desfaz.',
  'controls.ariaLabel': 'Controles do canva',
  'controls.zoomIn.ariaLabel': 'Aproximar',
  'controls.zoomOut.ariaLabel': 'Afastar',
  'controls.fitView.ariaLabel': 'Ver tudo',
  'controls.interactive.ariaLabel': 'Travar o canva',
  'handle.ariaLabel': 'Ponto de ligação',
});
const LABELS = { tab: labels(true), library: labels(false) };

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

/** The part of the canvas that no side panel covers (they do in narrow windows); null when next to nothing is left. */
function freeArea(stage: HTMLElement | null): { left: number; right: number } | null {
  if (!stage) return null;
  const r = stage.getBoundingClientRect();
  let [left, right] = [r.left, r.right];
  for (const el of document.querySelectorAll('.canvas-side')) {
    const b = el.getBoundingClientRect();
    if (b.width === 0) continue;
    if (b.left <= r.left) left = Math.max(left, b.right);
    else right = Math.min(right, b.left);
  }
  return right - left < 120 ? null : { left, right };
}

/** How far right of its middle the free part of the canvas is. */
function hiddenShift(stage: HTMLElement | null): number {
  const free = freeArea(stage);
  if (!stage || !free) return 0;
  const r = stage.getBoundingClientRect();
  return (free.left + free.right - r.left - r.right) / 2;
}

/** The model's nodes, keeping what React Flow knows about the ones already there (measurements, selection, drag). */
function toNodes(model: BoardModel, active: Set<string>, editable: boolean, prev: ObjectNode[], keyed = false): ObjectNode[] {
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
      position: before && (before.dragging || keyed) ? before.position : n.pos,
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
  /** A move in progress: the object held, where everything was, and what goes along with it. */
  const drag = useRef<{ from: Point; all: Map<string, Point>; start: Map<string, Point> } | null>(null);
  const stage = useRef<HTMLDivElement>(null);

  // the model decides which nodes exist and where
  useEffect(() => setNodes((prev) => toNodes(model, active, editable, prev, keyTimer.current !== null)), [model, active, editable, setNodes]);

  /** Saves only what moved since `all`: another window may have moved the rest. */
  const commit = useCallback(
    (list: ObjectNode[], all: Map<string, Point>) => {
      const moved = list.filter((n) => all.get(n.id)?.x !== n.position.x || all.get(n.id)?.y !== n.position.y);
      if (moved.length) onMove(Object.fromEntries(moved.map((n) => [n.id, { x: Math.round(n.position.x), y: Math.round(n.position.y) }])));
    },
    [onMove],
  );

  /** `held`: everything the person is moving. What was selected before does not count: a drag drops that selection. */
  const begin = (id: string, held: string[], at?: Point) => {
    endKeys();
    const along = new Set([id, ...held].flatMap((x) => followers(model, x)));
    const all = new Map(nodes.map((x) => [x.id, { ...x.position }]));
    // an area is not one of `nodes`: it follows from its members
    drag.current = { from: { ...(at ?? all.get(id) ?? { x: 0, y: 0 }) }, all, start: new Map([...all].filter(([k]) => along.has(k) && !held.includes(k))) };
  };
  /** Brings the followers to the same distance as the object held. */
  const carry = (id: string, at?: Point) => {
    const d = drag.current;
    if (!d || d.start.size === 0) return;
    setNodes((prev) => {
      const now = at ?? prev.find((x) => x.id === id)?.position ?? d.from;
      const [dx, dy] = [now.x - d.from.x, now.y - d.from.y];
      return prev.map((x) => (d.start.has(x.id) ? { ...x, position: { x: d.start.get(x.id)!.x + dx, y: d.start.get(x.id)!.y + dy } } : x));
    });
  };

  // arrow keys move without a drag: saved once they pause, or when the board closes
  const latest = useRef({ nodes, commit });
  latest.current = { nodes, commit };
  const keyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const endKeys = useCallback(() => {
    if (!keyTimer.current) return;
    clearTimeout(keyTimer.current);
    keyTimer.current = null;
    if (drag.current) latest.current.commit(latest.current.nodes, drag.current.all);
    drag.current = null;
  }, []);
  // a layout effect, to run before the screen's last save
  useLayoutEffect(() => endKeys, [endKeys]);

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

  const names = useMemo(() => new Map(model.nodes.map((n) => [n.id, n.label])), [model]);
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
        ariaLabel: `Ligação entre ${names.get(e.source)} e ${names.get(e.target)}`,
        className: `line-${e.kind}${near && (e.source === focus || e.target === focus) ? ' near' : ''}`,
      })),
    [model.edges, names, near, focus, editable, pickedEdges],
  );

  // the panel closed: nothing stays selected behind it, or Delete would act on something that looks closed
  useEffect(() => {
    if (selected === null) setNodes((prev) => (prev.some((n) => n.selected) ? prev.map((n) => ({ ...n, selected: false })) : prev));
  }, [selected, setNodes]);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  const saveView = () => mounted.current && onViewport(flow.getViewport());
  const saveViewRef = useRef(saveView);
  saveViewRef.current = saveView;

  const centered = useRef<number | null>(null);
  const centering = useRef(0);
  const ready = flow.viewportInitialized;
  useEffect(() => {
    const node = center && model.nodes.find((n) => n.id === center.id);
    if (!ready || !node || centered.current === center.key) return;
    centered.current = center.key;
    centering.current = Date.now() + 500;
    // a side panel may be opening in the same click: wait for the canvas to have its new size
    setTimeout(() => {
      const zoom = Math.max(flow.getZoom(), 0.8);
      void flow.setCenter(node.pos.x - hiddenShift(stage.current) / zoom, node.pos.y, { zoom, duration: ANIM() }).then(() => saveViewRef.current());
    }, 60);
  }, [center, model, flow, ready]);

  // opening the details must not hide the object they are about
  useEffect(() => {
    if (!selected || !ready || Date.now() < centering.current) return;
    const t = setTimeout(() => {
      const node = flow.getNode(selected);
      const free = node && freeArea(stage.current);
      if (!free) return;
      const x = flow.flowToScreenPosition(node.position).x;
      if (x > free.left + 24 && x < free.right - 24) return;
      const v = flow.getViewport();
      void flow.setViewport({ ...v, x: v.x + (free.left + free.right) / 2 - x }, { duration: ANIM() }).then(() => saveViewRef.current());
    }, 60);
    return () => clearTimeout(t);
  }, [selected, flow, ready]);

  const fitted = useRef(fitKey);
  useEffect(() => {
    if (fitted.current === fitKey) return;
    const t = setTimeout(() => {
      fitted.current = fitKey;
      void flow.fitView({ ...FIT, duration: ANIM() }).then(() => saveViewRef.current());
    }, 60);
    return () => clearTimeout(t);
  }, [fitKey, flow]);

  /** The buttons move the view without an event of their own. */
  const savedZoom = () => void setTimeout(() => saveViewRef.current(), 100);

  const onKeyDown = (e: KeyboardEvent) => {
    const on = (e.target as HTMLElement).classList;
    // after a box selection the focus is on the box, not on an object
    const box = on.contains('react-flow__nodesselection-rect');
    const picked = nodes.filter((n) => n.selected).map((n) => n.id);
    const id = box ? picked[0] : on.contains('react-flow__node') ? (e.target as HTMLElement).dataset.id : undefined;
    if (!id) return;
    if (e.key === 'Enter' && !box) {
      if (id === selected) document.querySelector<HTMLElement>('[data-panel-title]')?.focus();
      else onSelect(id);
    }
    if (e.key.startsWith('Arrow')) {
      if (keyTimer.current) clearTimeout(keyTimer.current);
      else begin(id, [id, ...picked]);
      keyTimer.current = setTimeout(endKeys, 300);
      // React Flow moves the object itself right after this
      setTimeout(() => carry(id));
    }
  };

  const drop = (held: ObjectNode, dragged: ObjectNode[]) => {
    const all = drag.current?.all;
    drag.current = null;
    const skills = dragged.filter((x) => x.id.startsWith('skill:'));
    if (editable && all && skills.length === dragged.length) {
      const over = [held, ...skills].map((s) => flow.getIntersectingNodes({ id: s.id }).find((x) => x.id.startsWith('folder:'))).find((x) => x !== undefined);
      if (over) {
        // dropped on a folder: linked, and back where they were instead of hidden under it
        const ids = new Set(skills.map((s) => s.id));
        setNodes((prev) => prev.map((x) => (ids.has(x.id) ? { ...x, position: all.get(x.id) ?? x.position, dragging: false } : x)));
        for (const id of ids) onLink(id, over.id);
        return;
      }
    }
    // the last move is still in the state updater
    const at = new Map(dragged.map((x) => [x.id, x.position]));
    setNodes((prev) => {
      if (all) queueMicrotask(() => commit(prev.map((x) => (at.has(x.id) ? { ...x, position: at.get(x.id)! } : x)), all));
      return prev;
    });
  };

  const hasDrag = (e: DragEvent) => e.dataTransfer.types.includes(DRAG_TYPE);

  return (
    <div ref={stage} className="canvas-board" data-focus={near ? '' : undefined} onKeyDownCapture={onKeyDown}>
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
          onNodeDragStart={(_, n, dragged) => begin(n.id, dragged.map((x) => x.id), n.position)}
          onNodeDrag={(_, n) => carry(n.id, { ...n.position })}
          onNodeDragStop={(_, n, dragged) => drop(n as ObjectNode, dragged as ObjectNode[])}
          onSelectionDragStart={(_, ns) => ns[0] && begin(ns[0].id, ns.map((x) => x.id), ns[0].position)}
          onSelectionDrag={(_, ns) => ns[0] && carry(ns[0].id, { ...ns[0].position })}
          onSelectionDragStop={(_, ns) => ns[0] && drop(ns[0] as ObjectNode, ns as ObjectNode[])}
          onConnectEnd={(e, c) => {
            if (!c.fromNode) return;
            const p = 'changedTouches' in e ? e.changedTouches[0]! : e;
            const to = nodeAt(p.clientX, p.clientY) ?? c.toNode?.id;
            if (to && to !== c.fromNode.id) onLink(c.fromNode.id, to);
          }}
          onBeforeDelete={async ({ nodes: ns, edges: es }) => {
            // the key is heard on the whole page: only a person who is on the canvas means its objects
            if (!stage.current?.contains(document.activeElement) || document.querySelector('dialog[open]')) return false;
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
          ariaLabelConfig={editable ? LABELS.tab : LABELS.library}
          aria-label="Canva de pacotes"
        >
          <Background gap={24} size={1} />
          <Controls showInteractive={false} position="bottom-left" fitViewOptions={FIT} onZoomIn={savedZoom} onZoomOut={savedZoom} onFitView={savedZoom} />
        </ReactFlow>
      </ToggleContext.Provider>
    </div>
  );
}
