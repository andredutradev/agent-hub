/**
 * Pure logic of the Pacotes canvas: which objects and lines a board has, where they sit when nobody placed them yet,
 * and how a draft folder follows the file on disk. No React here, so it is tested on its own.
 *
 * Positions are the CENTER of each object. Node ids: `pkg:<id>`, `pb:<name>`, `folder:<draft id>`, `skill:<id>`.
 */
import type { AgentId, Board, CanvasState, CanvasTab, Catalog, DraftFolder, Inventory, OpRequest, PackageSkill, PlaybookInfo, Point, Skill, SkillCopy } from '../../types';
import { normPath } from '../matrix-data';

export type SkillRef = { id: string; name: string };
export type NodeKind = 'package' | 'playbook' | 'folder' | 'skill';
export type BoardNode = {
  id: string;
  kind: NodeKind;
  label: string;
  /** Objects: how many skills it holds, and how many of them are on the board. */
  total: number;
  visible: number;
  /** Skills: the catalog skill, or null when it is not on disk anymore. */
  skill: PackageSkill | null;
  /** Draft folders only. */
  status?: FolderStatus;
  pos: Point;
};
export type BoardEdge = { id: string; source: string; target: string; kind: 'package' | 'playbook' | 'folder' };
export type Area = { id: string; label: string; members: string[] };
export type BoardModel = { nodes: BoardNode[]; edges: BoardEdge[]; areas: Area[] };

/** Up to this many skills a click on the object shows them all; above it, the person picks from the list. */
export const FEW = 20;

/** Whether an object counts as open: all its skills are on the board (any of them, for one too big to show at once). */
export const isOpen = (n: { total: number; visible: number }) => n.visible > 0 && (n.visible >= n.total || n.total > FEW);

export const skillNode = (id: string) => `skill:${id}`;
export const skillIdOfNode = (nodeId: string) => (nodeId.startsWith('skill:') ? nodeId.slice(6) : null);
export const groupLabel = (group: string) => group || 'Sem grupo';

// ---------- catalog index ----------

export type Index = {
  cat: Catalog;
  /** By skill id, or by the id of a reference whose skill moved. */
  skill: (id: string) => PackageSkill | null;
  /** The id a skill goes by now: a reference to a place it left becomes the skill's own. Unknown ids stay. */
  canon: (id: string) => string;
  playbook: (name: string) => PlaybookInfo | undefined;
  refsOfPackage: (id: string) => SkillRef[];
};

export function indexCatalog(cat: Catalog): Index {
  const skills = new Map(cat.skills.map((s) => [s.id, s]));
  const moved = new Map<string, string>();
  for (const p of cat.playbooks) for (const r of p.refs) if (r.skillId !== null && r.skillId !== r.id) moved.set(r.id, r.skillId);
  const playbooks = new Map(cat.playbooks.map((p) => [p.name, p]));
  const packages = new Map(cat.packages.map((p) => [p.id, p.skillIds.flatMap((id) => (skills.has(id) ? [{ id, name: skills.get(id)!.name }] : []))]));
  return {
    cat,
    skill: (id) => skills.get(id) ?? skills.get(moved.get(id) ?? '') ?? null,
    canon: (id) => (skills.has(id) ? id : (moved.get(id) ?? id)),
    playbook: (name) => playbooks.get(name),
    refsOfPackage: (id) => packages.get(id) ?? [],
  };
}

// ---------- geometry ----------

/** Sizes as drawn (styles.css, `.canvas-object` and `.canvas-skill`). */
export const OBJECT = { w: 208, h: 60 };
export const SKILL = { w: 128, h: 46 };
const GAP = 32;
/** Between areas: their frames and titles go in here. */
const AREA_GAP = 120;
type Rect = Point & { w: number; h: number };
const rectOf = (n: { kind: NodeKind; pos: Point }): Rect => ({ ...n.pos, ...(n.kind === 'skill' ? SKILL : OBJECT) });
const hits = (a: Rect, b: Rect, gap = 8) => Math.abs(a.x - b.x) * 2 < a.w + b.w + gap * 2 && Math.abs(a.y - b.y) * 2 < a.h + b.h + gap * 2;

/**
 * `n` offsets around a center, nearest first, on staggered rows so that labels never touch. `hollow` leaves room for
 * the object in the middle. The first one sits right below it.
 */
export function rings(n: number, hollow = true): Point[] {
  const dx = SKILL.w + 14;
  const dy = SKILL.h + 18;
  const reach = Math.ceil(Math.sqrt(n)) + 2;
  const all: (Point & { d: number })[] = [];
  for (let row = -reach; row <= reach; row++) {
    const y = row === 0 ? 0 : Math.sign(row) * ((hollow ? 84 : dy) + (Math.abs(row) - 1) * dy);
    const shift = row % 2 === 0 && row !== 0 ? dx / 2 : 0;
    for (let col = -reach; col <= reach; col++) {
      let x = col * dx + shift;
      if (row === 0 && hollow) {
        if (col === 0) continue;
        x = Math.sign(col) * (OBJECT.w / 2 + SKILL.w / 2 + 24 + (Math.abs(col) - 1) * dx);
      }
      all.push({ x, y, d: Math.hypot(x * 0.75, y) });
    }
  }
  // same distance: below before above, left before right
  all.sort((p, q) => p.d - q.d || q.y - p.y || p.x - q.x);
  return all.slice(0, n).map(({ x, y }) => ({ x, y }));
}

/** Size of an object with skills at `points` around it, and where the object's center falls in that box. */
function extent(points: Point[]): { w: number; h: number; cx: number; cy: number } {
  const xs = points.flatMap((p) => [p.x - SKILL.w / 2, p.x + SKILL.w / 2]);
  const ys = points.flatMap((p) => [p.y - SKILL.h / 2, p.y + SKILL.h / 2]);
  const x0 = Math.min(-OBJECT.w / 2, ...xs);
  const y0 = Math.min(-OBJECT.h / 2, ...ys);
  return { w: Math.max(OBJECT.w / 2, ...xs) - x0, h: Math.max(OBJECT.h / 2, ...ys) - y0, cx: -x0, cy: -y0 };
}

/** The free place nearest to `near` for a `size` box. */
export function freeSpot(near: Point, size: { w: number; h: number }, taken: Rect[]): Point {
  const free = (p: Point) => !taken.some((t) => hits({ ...p, ...size }, t));
  if (free(near)) return near;
  for (let d = 40; d < 8000; d += 40) {
    const steps = Math.min(48, 8 + Math.floor(d / 40) * 2);
    for (let i = 0; i < steps; i++) {
      const a = Math.PI / 2 + (2 * Math.PI * i) / steps;
      const p = { x: Math.round(near.x + Math.cos(a) * d), y: Math.round(near.y + Math.sin(a) * d) };
      if (free(p)) return p;
    }
  }
  return near;
}

/** Boxes laid out in rows no wider than `width`, lined up by `cy` when they have one; each top-left corner and the size. */
function flow(boxes: { w: number; h: number; cy?: number }[], width: number, gap: number): { corners: Point[]; w: number; h: number } {
  const corners: Point[] = [];
  let y = 0;
  let w = 0;
  for (let i = 0; i < boxes.length; ) {
    const row: typeof boxes = [];
    let x = 0;
    while (i < boxes.length && (x === 0 || x + boxes[i]!.w <= width)) {
      row.push(boxes[i]!);
      corners.push({ x, y });
      x += boxes[i++]!.w + gap;
    }
    const line = Math.max(...row.map((b) => b.cy ?? 0));
    row.forEach((b, k) => (corners[i - row.length + k]!.y = y + line - (b.cy ?? line)));
    w = Math.max(w, x - gap);
    y += Math.max(...row.map((b) => line - (b.cy ?? line) + b.h)) + gap;
  }
  return { corners, w, h: Math.max(0, y - gap) };
}

/** Row width that gives a block about as wide as a screen. */
const screenWide = (sizes: { w: number; h: number }[], gap: number) => Math.max(...sizes.map((s) => s.w), Math.sqrt(sizes.reduce((n, s) => n + (s.w + gap) * (s.h + gap), 0)) * 1.35);

// ---------- library ----------

/** Packages with few skills keep a fixed place for each one around them, so nothing jumps when they are shown. */
const hasSlots = (total: number) => total <= FEW;

type Placed = Record<string, Point>;

function libraryObjects(ix: Index): { id: string; kind: 'package' | 'playbook'; label: string; area: string; refs: SkillRef[] }[] {
  return [
    ...ix.cat.packages.map((p) => ({ id: `pkg:${p.id}`, kind: 'package' as const, label: p.name, area: `area:${p.group}`, refs: ix.refsOfPackage(p.id) })),
    ...ix.cat.playbooks.map((p) => ({ id: `pb:${p.name}`, kind: 'playbook' as const, label: p.name, area: 'area-playbooks', refs: p.refs as SkillRef[] })),
  ];
}

/** Where the objects go when nobody moved them: a block per area, the blocks in rows. */
function defaultLibrary(ix: Index): Placed {
  const objects = libraryObjects(ix);
  const blocks = [...new Set(objects.map((o) => o.area))].map((area) => {
    const own = objects.filter((o) => o.area === area);
    const boxes = own.map((o) => extent(o.kind === 'package' && hasSlots(o.refs.length) ? rings(o.refs.length) : []));
    return { own, boxes, ...flow(boxes, screenWide(boxes, GAP), GAP) };
  });
  const out: Placed = {};
  const { corners } = flow(blocks, screenWide(blocks, AREA_GAP), AREA_GAP);
  blocks.forEach((b, i) =>
    b.own.forEach((o, k) => {
      out[o.id] = { x: Math.round(corners[i]!.x + b.corners[k]!.x + b.boxes[k]!.cx), y: Math.round(corners[i]!.y + b.corners[k]!.y + b.boxes[k]!.cy) };
    }),
  );
  return out;
}

/** The node that stands for a reference: its own id, or the skill's when that one is what the board shows. */
function nodeFor(ref: { id: string; skillId?: string | null }, shown: Set<string>): string | null {
  if (shown.has(ref.id)) return skillNode(ref.id);
  return ref.skillId && shown.has(ref.skillId) ? skillNode(ref.skillId) : null;
}

export function libraryModel(ix: Index, board: Board): BoardModel {
  const objects = libraryObjects(ix);
  const shown = new Set(board.shown.map((s) => s.id));
  const defaults = defaultLibrary(ix);
  const untouched = !objects.some((o) => board.positions[o.id]);
  const taken: Rect[] = objects.flatMap((o) => (board.positions[o.id] ? [{ ...board.positions[o.id]!, ...OBJECT }] : []));

  const edges: BoardEdge[] = [];
  const nodes: BoardNode[] = objects.map((o) => {
    const refs = o.refs as (SkillRef & { skillId?: string | null })[];
    const targets = refs.map((r) => nodeFor(r, shown)).filter((t) => t !== null);
    for (const t of targets) edges.push({ id: `${o.id}>${t}`, source: o.id, target: t, kind: o.kind });
    let pos = board.positions[o.id];
    if (!pos) {
      pos = defaults[o.id]!;
      // a package that appeared after the board was arranged: a free place next to its group
      if (!untouched) {
        const mates = objects.filter((m) => m.area === o.area && board.positions[m.id]).map((m) => board.positions[m.id]!);
        pos = freeSpot(mates.at(-1) ?? pos, OBJECT, taken);
        taken.push({ ...pos, ...OBJECT });
      }
    }
    return { id: o.id, kind: o.kind, label: o.label, total: refs.length, visible: targets.length, skill: null, pos };
  });

  const at = new Map(nodes.map((n) => [n.id, n.pos]));
  const placed = placeSkills(ix, board, at);
  for (const s of board.shown) {
    const skill = ix.skill(s.id);
    nodes.push({ id: skillNode(s.id), kind: 'skill', label: skill?.name ?? s.name, total: 0, visible: 0, skill, pos: placed[skillNode(s.id)]! });
  }

  const areas = [...new Set(objects.map((o) => o.area))].map((id) => ({
    id,
    label: id === 'area-playbooks' ? 'playbooks' : groupLabel(id.slice('area:'.length)),
    members: objects.filter((o) => o.area === id).flatMap((o) => [o.id, ...(o.kind === 'package' ? board.shown.filter((s) => ix.skill(s.id)?.package === o.id.slice(4)).map((s) => skillNode(s.id)) : [])]),
  }));
  return { nodes, edges, areas };
}

/** Positions of every skill on the library board: saved, its slot around the package, or a free cluster nearby. */
function placeSkills(ix: Index, board: Board, objects: Map<string, Point>): Placed {
  const out: Placed = {};
  const pending = new Map<string, string[]>();
  for (const { id } of board.shown) {
    const saved = board.positions[skillNode(id)];
    if (saved) out[skillNode(id)] = saved;
  }
  const kept = Object.values(out).map((p) => ({ ...p, ...SKILL }));
  for (const { id } of board.shown) {
    const node = skillNode(id);
    if (out[node]) continue;
    const skill = ix.skill(id);
    const owner = skill?.package ? `pkg:${skill.package}` : ix.cat.playbooks.filter((p) => p.refs.some((r) => r.id === id || r.skillId === id)).map((p) => `pb:${p.name}`)[0];
    const list = skill?.package ? ix.refsOfPackage(skill.package) : [];
    const slot = list.findIndex((r) => r.id === skill?.id);
    const center = owner === undefined ? undefined : objects.get(owner);
    const o = center && slot >= 0 && hasSlots(list.length) ? rings(list.length)[slot]! : null;
    const p = center && o && { x: center.x + o.x, y: center.y + o.y };
    if (p && !covered(p, kept)) out[node] = p;
    else pending.set(owner ?? '', [...(pending.get(owner ?? '') ?? []), node]);
  }
  for (const [owner, ids] of pending) {
    const taken = [...[...objects].map(([, p]) => ({ ...p, ...OBJECT })), ...Object.values(out).map((p) => ({ ...p, ...SKILL }))];
    Object.assign(out, cluster(ids, objects.get(owner) ?? { x: 0, y: 0 }, taken));
  }
  return out;
}

/** Puts `ids` around `anchor` if there is room for all, else as one group in the nearest free area. */
export function cluster(ids: string[], anchor: Point, taken: Rect[]): Placed {
  const around = rings(ids.length).map((o) => ({ x: anchor.x + o.x, y: anchor.y + o.y }));
  const others = taken.filter((t) => t.x !== anchor.x || t.y !== anchor.y);
  if (!around.some((p) => others.some((t) => hits({ ...p, ...SKILL }, t)))) return Object.fromEntries(ids.map((id, i) => [id, around[i]!]));
  const disc = rings(ids.length, false);
  const xs = disc.map((p) => Math.abs(p.x));
  const ys = disc.map((p) => Math.abs(p.y));
  const c = freeSpot(anchor, { w: Math.max(...xs) * 2 + SKILL.w, h: Math.max(...ys) * 2 + SKILL.h }, taken);
  return Object.fromEntries(ids.map((id, i) => [id, { x: c.x + disc[i]!.x, y: c.y + disc[i]!.y }]));
}

// ---------- work tabs ----------

export type FolderStatus = 'draft' | 'changed' | 'saved' | 'gone';
export const STATUS_LABEL: Record<FolderStatus, string> = {
  draft: 'Rascunho, ainda não salvo',
  changed: 'Alterações não salvas',
  saved: 'Salvo',
  gone: 'Não está mais no disco',
};

export const countLabel = (n: number) => (n === 0 ? 'sem skills' : n === 1 ? '1 skill' : `${n} skills`);

/** `gone`: it was saved, but the folder is not on disk anymore (undone, moved or deleted). */
export function folderStatus(f: DraftFolder, ix: Index): FolderStatus {
  if (f.playbook === null) return 'draft';
  if (!ix.playbook(f.playbook)) return 'gone';
  const ids = f.refs.map((r) => r.id);
  return ids.length === f.base.length && ids.every((id) => f.base.includes(id)) ? 'saved' : 'changed';
}

export function tabModel(ix: Index, tab: CanvasTab): BoardModel {
  const { board, folders } = tab;
  const edges: BoardEdge[] = [];
  const nodes: BoardNode[] = [];
  const taken: Rect[] = Object.entries(board.positions).map(([id, p]) => ({ ...p, ...(id.startsWith('skill:') ? SKILL : OBJECT) }));
  const place = (id: string): Point => {
    const saved = board.positions[id];
    if (saved) return saved;
    const pos = freeSpot({ x: 0, y: 0 }, OBJECT, taken);
    taken.push({ ...pos, ...OBJECT });
    return pos;
  };
  for (const f of folders) {
    const id = `folder:${f.id}`;
    const pos = place(id);
    nodes.push({ id, kind: 'folder', label: f.name, total: f.refs.length, visible: f.refs.length, skill: null, status: folderStatus(f, ix), pos });
    for (const r of f.refs) edges.push({ id: `${id}>${skillNode(r.id)}`, source: id, target: skillNode(r.id), kind: 'folder' });
  }
  // a skill of a folder is always on the board, listed or not
  const all = new Map<string, SkillRef>();
  for (const s of [...board.shown, ...folders.flatMap((f) => f.refs)]) if (!all.has(s.id)) all.set(s.id, s);
  const owners = new Map<string, string>();
  for (const e of edges) if (!owners.has(e.target)) owners.set(e.target, e.source);
  const at = new Map(nodes.map((n) => [n.id, n.pos]));
  const pending = new Map<string, string[]>();
  for (const s of all.values()) {
    const id = skillNode(s.id);
    if (board.positions[id]) continue;
    const owner = owners.get(id) ?? '';
    pending.set(owner, [...(pending.get(owner) ?? []), id]);
  }
  const placed: Placed = {};
  for (const [owner, ids] of pending) {
    const group = cluster(ids, at.get(owner) ?? { x: 0, y: 0 }, taken);
    Object.assign(placed, group);
    taken.push(...Object.values(group).map((p) => ({ ...p, ...SKILL })));
  }
  for (const s of all.values()) {
    const id = skillNode(s.id);
    const skill = ix.skill(s.id);
    nodes.push({ id, kind: 'skill', label: skill?.name ?? s.name, total: 0, visible: 0, skill, pos: board.positions[id] ?? placed[id]! });
  }
  return { nodes, edges, areas: [] };
}

/** Folders in rows, each with its own skills around it; a skill of several folders goes between them. */
export function arrangeTab(tab: CanvasTab): Placed {
  const out: Placed = {};
  const owners = new Map<string, string[]>();
  for (const f of tab.folders) for (const r of f.refs) owners.set(r.id, [...(owners.get(r.id) ?? []), `folder:${f.id}`]);
  const own = (f: DraftFolder) => f.refs.filter((r) => owners.get(r.id)!.length === 1);
  const boxes = tab.folders.map((f) => extent(rings(own(f).length)));
  const { corners, h } = flow(boxes, boxes.length ? screenWide(boxes, AREA_GAP) : 0, AREA_GAP);
  tab.folders.forEach((f, i) => {
    const c = { x: Math.round(corners[i]!.x + boxes[i]!.cx), y: Math.round(corners[i]!.y + boxes[i]!.cy) };
    out[`folder:${f.id}`] = c;
    rings(own(f).length).forEach((o, k) => (out[skillNode(own(f)[k]!.id)] = { x: c.x + o.x, y: c.y + o.y }));
  });
  const rects = () => Object.entries(out).map(([id, p]) => ({ ...p, ...(id.startsWith('skill:') ? SKILL : OBJECT) }));
  for (const [id, folders] of owners) {
    if (folders.length < 2) continue;
    const mid = folders.reduce((m, f) => ({ x: m.x + out[f]!.x / folders.length, y: m.y + out[f]!.y / folders.length }), { x: 0, y: 0 });
    out[skillNode(id)] = freeSpot({ x: Math.round(mid.x), y: Math.round(mid.y) }, SKILL, rects());
  }
  tab.board.shown.forEach((s) => {
    if (!owners.has(s.id)) out[skillNode(s.id)] = freeSpot({ x: SKILL.w / 2, y: h + 60 }, SKILL, rects());
  });
  return out;
}

// ---------- drafts and the disk ----------

/**
 * The draft after the file changed on disk: what is on disk now, plus what the person added and minus what they
 * removed since draft and disk last agreed (`base`).
 */
export function mergeRefs(base: string[], draft: SkillRef[], disk: SkillRef[]): SkillRef[] {
  const has = (list: SkillRef[], id: string) => list.some((r) => r.id === id);
  const removed = base.filter((id) => !has(draft, id));
  return [...disk.filter((r) => !removed.includes(r.id)), ...draft.filter((r) => !base.includes(r.id) && !has(disk, r.id))];
}

const sameRefs = (a: SkillRef[], b: SkillRef[]) => a.length === b.length && a.every((r, i) => r.id === b[i]!.id && r.name === b[i]!.name);

const once = (refs: SkillRef[]): SkillRef[] => [...new Map(refs.map((r) => [r.id, r])).values()];

/** The board with every skill under its current id (see `Index.canon`), each one once, keeping its place. */
function canonBoard(board: Board, canon: (id: string) => string): Board {
  const renamed = Object.keys(board.positions).filter((k) => k.startsWith('skill:') && canon(k.slice(6)) !== k.slice(6));
  if (!renamed.length && board.shown.every((s) => canon(s.id) === s.id)) return board;
  const positions = { ...board.positions };
  for (const k of renamed) {
    positions[skillNode(canon(k.slice(6)))] ??= positions[k]!;
    delete positions[k];
  }
  return { ...board, positions, shown: once(board.shown.map((s) => ({ id: canon(s.id), name: s.name }))) };
}

/**
 * Brings the canvas up to date with the catalog: folders follow their file, and a skill that moved keeps its node
 * under its current id. Returns the same object when nothing changed.
 */
export function syncDrafts(state: CanvasState, ix: Index): CanvasState {
  let changed = false;
  const tabs = state.tabs.map((t) => {
    const folders = t.folders.map((f) => {
      // no playbook on disk yet, but one with its name is: the save went through and its answer was lost
      const found = (f.playbook === null || !ix.playbook(f.playbook)) && ix.playbook(f.name)?.editable && f.name !== f.playbook;
      const name = found ? f.name : f.playbook;
      const disk = name === null ? undefined : ix.playbook(name);
      const own = new Map(disk?.refs.map((r) => [r.id, r.skillId ?? r.id]));
      const canon = (id: string) => own.get(id) ?? ix.canon(id);
      const draft = once(f.refs.map((r) => ({ id: canon(r.id), name: r.name })));
      const onDisk = disk && once(disk.refs.map((r) => ({ id: canon(r.id), name: r.name })));
      const refs = onDisk ? mergeRefs(found ? [] : f.base.map(canon), draft, onDisk) : draft;
      const base = onDisk ? onDisk.map((r) => r.id) : f.base;
      const next = { ...f, playbook: disk ? name : f.playbook, refs, base, description: disk ? disk.description : f.description };
      if (sameRefs(refs, f.refs) && base.join() === f.base.join() && next.description === f.description && next.playbook === f.playbook) return f;
      changed = true;
      return next;
    });
    const kept = new Set(folders.flatMap((f) => f.refs.map((r) => r.id)));
    const board = canonBoard(t.board, (id) => (kept.has(id) ? id : ix.canon(id)));
    if (board !== t.board) changed = true;
    return { ...t, board, folders };
  });
  const library = canonBoard(state.library, ix.canon);
  return changed || library !== state.library ? { ...state, library, tabs } : state;
}

/** The skill's files are inside the folder's own playbook: it belongs there while they do, listed or not. */
export const livesIn = (f: DraftFolder, id: string, ix: Index) => f.playbook !== null && ix.skill(id)?.playbook === f.playbook;

export const isUnsaved = (f: DraftFolder, ix: Index) => folderStatus(f, ix) !== 'saved';

/** Folder name typed by a person → a valid folder name. */
export const slug = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 64);

// ---------- board changes ----------

export const isShown = (board: Board, id: string) => board.shown.some((s) => s.id === id);

/** `p` would sit on top of something, one hiding the other. Closer than usual is fine: a person may have wanted it. */
const covered = (p: Point, taken: Rect[]) => taken.some((t) => Math.abs(p.x - t.x) < t.w / 2 && Math.abs(p.y - t.y) < t.h / 2);

/**
 * Adds skills to a board. Their places come from the model unless `at` gives one. A skill shown before returns to
 * where it was, unless something else is there now.
 */
export function show(board: Board, refs: SkillRef[], at?: Point): Board {
  const add = refs.filter((r, i) => !isShown(board, r.id) && refs.findIndex((x) => x.id === r.id) === i).map(({ id, name }) => ({ id, name }));
  if (!add.length && !at) return board;
  const positions = { ...board.positions };
  const visible = new Set(board.shown.map((s) => skillNode(s.id)));
  const taken = Object.entries(positions).flatMap(([k, p]): Rect[] => (!k.startsWith('skill:') ? [{ ...p, ...OBJECT }] : visible.has(k) ? [{ ...p, ...SKILL }] : []));
  for (const s of add) {
    const k = skillNode(s.id);
    const old = positions[k];
    if (!old) continue;
    if (covered(old, taken)) delete positions[k];
    else taken.push({ ...old, ...SKILL });
  }
  if (at && refs[0]) positions[skillNode(refs[0].id)] = at;
  return { ...board, positions, shown: [...board.shown, ...add] };
}

/** Removes skills from view. Their places are kept: shown again, they come back to where they were. */
export function hide(board: Board, ids: string[]): Board {
  const gone = new Set(ids);
  return { ...board, shown: board.shown.filter((s) => !gone.has(s.id)) };
}

const settled = (board: Board, model: BoardModel): Board => ({ ...board, positions: { ...board.positions, ...Object.fromEntries(model.nodes.map((n) => [n.id, { x: Math.round(n.pos.x), y: Math.round(n.pos.y) }])) } });
/** Writes down where everything is, so that what comes next takes a free place instead of moving the rest. */
export const settleLibrary = (ix: Index, board: Board): Board => settled(board, libraryModel(ix, board));
export const settleTab = (ix: Index, tab: CanvasTab): CanvasTab => ({ ...tab, board: settled(tab.board, tabModel(ix, tab)) });

/** New places on the library board. A package takes its hidden skills along, so they reappear next to it. */
export function movePlaces(ix: Index, board: Board, moved: Record<string, Point>): Board {
  const positions = { ...board.positions, ...moved };
  for (const p of ix.cat.packages) {
    const [from, to] = [board.positions[`pkg:${p.id}`], moved[`pkg:${p.id}`]];
    if (!from || !to || (from.x === to.x && from.y === to.y)) continue;
    for (const id of p.skillIds) {
      const k = skillNode(id);
      const old = board.positions[k];
      if (old && !moved[k]) positions[k] = { x: old.x + to.x - from.x, y: old.y + to.y - from.y };
    }
  }
  return { ...board, positions };
}

export function connect(tab: CanvasTab, folderId: string, refs: SkillRef[]): CanvasTab {
  return {
    ...tab,
    board: show(tab.board, refs),
    folders: tab.folders.map((f) =>
      f.id === folderId ? { ...f, refs: [...f.refs, ...refs.filter((r) => !f.refs.some((x) => x.id === r.id)).map(({ id, name }) => ({ id, name }))] } : f,
    ),
  };
}

/** The line goes; the skill stays on the board. */
export function disconnect(tab: CanvasTab, folderId: string, skillId: string): CanvasTab {
  const ref = tab.folders.find((f) => f.id === folderId)?.refs.find((r) => r.id === skillId);
  if (!ref) return tab;
  return {
    ...tab,
    board: show(tab.board, [ref]),
    folders: tab.folders.map((f) => (f.id === folderId ? { ...f, refs: f.refs.filter((r) => r.id !== skillId) } : f)),
  };
}

/** Takes skills off the tab and out of its folders, and folders off the tab: their other skills stay on the board. */
export function removeItems(tab: CanvasTab, skillIds: string[], folderIds: string[]): CanvasTab {
  const gone = new Set(skillIds);
  const nodes = new Set([...skillIds.map(skillNode), ...folderIds.map((id) => `folder:${id}`)]);
  const left = tab.folders.filter((f) => folderIds.includes(f.id)).flatMap((f) => f.refs);
  const board = hide(show(tab.board, left), skillIds);
  return {
    ...tab,
    board: { ...board, positions: Object.fromEntries(Object.entries(board.positions).filter(([k]) => !nodes.has(k))) },
    folders: tab.folders.filter((f) => !folderIds.includes(f.id)).map((f) => ({ ...f, refs: f.refs.filter((r) => !gone.has(r.id)) })),
  };
}

/** Undoes `removeItems`, keeping what changed in the tab since. `before` is the tab as it was. */
export function restoreItems(tab: CanvasTab, before: CanvasTab, skillIds: string[], folderIds: string[]): CanvasTab {
  const back = before.folders.filter((f) => folderIds.includes(f.id) && !tab.folders.some((x) => x.id === f.id));
  const lines = (f: DraftFolder) => (before.folders.find((x) => x.id === f.id)?.refs ?? []).filter((r) => skillIds.includes(r.id) && !f.refs.some((x) => x.id === r.id));
  const board = show(tab.board, before.board.shown.filter((s) => skillIds.includes(s.id)));
  return { ...tab, board: { ...board, positions: { ...before.board.positions, ...board.positions } }, folders: [...tab.folders.map((f) => ({ ...f, refs: [...f.refs, ...lines(f)] })), ...back] };
}

/** What moves along with an object: a package's own skills, or the skills only this folder has. */
export function followers(model: BoardModel, id: string): string[] {
  const area = model.areas.find((a) => a.id === id);
  if (area) return area.members;
  const kind = model.nodes.find((n) => n.id === id)?.kind;
  if (kind === undefined || kind === 'skill') return [];
  const mine = model.edges.filter((e) => e.source === id).map((e) => e.target);
  return kind === 'package' ? mine : mine.filter((t) => model.edges.every((e) => e.target !== t || e.source === id));
}

/** The node and everything one line away, for the highlight. */
export function neighbours(model: BoardModel, id: string): Set<string> {
  const out = new Set([id]);
  for (const e of model.edges) {
    if (e.source === id) out.add(e.target);
    if (e.target === id) out.add(e.source);
  }
  return out;
}

/** The frame of an area: its members' boxes plus room for the title. */
export function areaRect(members: { kind: NodeKind; pos: Point }[]): Rect {
  const r = members.map(rectOf);
  const x0 = Math.min(...r.map((m) => m.x - m.w / 2)) - 20;
  const x1 = Math.max(...r.map((m) => m.x + m.w / 2)) + 20;
  const y0 = Math.min(...r.map((m) => m.y - m.h / 2)) - 48;
  const y1 = Math.max(...r.map((m) => m.y + m.h / 2)) + 20;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// ---------- agents using a library skill ----------

type Link = { copy: SkillCopy; owner: Skill };
const linkIndex = new WeakMap<Inventory, Map<string, Link[]>>();
/** Every copy the agents have, by the folder it resolves to. Built once per inventory: a list asks for hundreds. */
function linksOf(inv: Inventory): Map<string, Link[]> {
  let m = linkIndex.get(inv);
  if (!m) {
    m = new Map();
    for (const owner of inv.skills) {
      for (const copy of owner.copies) {
        if (copy.realPath === null) continue;
        const key = normPath(copy.realPath);
        m.set(key, [...(m.get(key) ?? []), { copy, owner }]);
      }
    }
    linkIndex.set(inv, m);
  }
  return m;
}

/** One place a skill can be turned on. `off` is the request that turns it off there; null: not from here. */
export type Use = { target: AgentId | 'shared'; state: 'off' | 'on' | 'shared' | 'disabled'; off: OpRequest | null };

export function usesOf(skill: PackageSkill, inv: Inventory): Use[] {
  const links = linksOf(inv).get(normPath(skill.copy.path)) ?? [];
  const shared = links.find((l) => l.copy.root.owner === 'shared');
  const out: Use[] = [{ target: 'shared', state: shared ? 'on' : 'off', off: shared ? { op: 'remove', copyId: shared.copy.id } : null }];
  for (const a of inv.agents) {
    if (!a.writable) continue;
    const own = links.find((l) => l.copy.root.owner === a.id);
    const seen = own ?? links.find((l) => l.owner.cells[a.id]?.copyIds.includes(l.copy.id));
    if (!seen) out.push({ target: a.id, state: 'off', off: null });
    else if (seen.owner.cells[a.id]?.states.includes('disabled')) out.push({ target: a.id, state: 'disabled', off: null });
    else if (own) out.push({ target: a.id, state: 'on', off: { op: 'remove', copyId: own.copy.id } });
    // only Codex can keep a shared skill off by itself
    else out.push({ target: a.id, state: 'shared', off: a.id === 'codex' ? { op: 'deactivate', skill: seen.owner.name, agent: a.id } : null });
  }
  return out;
}

/** Ids of the library skills at least one agent uses now. */
export function activeSkills(cat: Catalog, inv: Inventory): Set<string> {
  const used = new Set<string>();
  for (const s of inv.skills) {
    for (const c of s.copies) {
      if (c.realPath !== null && Object.values(s.cells).some((cell) => cell.copyIds.includes(c.id) && !cell.states.includes('disabled'))) used.add(normPath(c.realPath));
    }
  }
  return new Set(cat.skills.filter((s) => used.has(normPath(s.copy.path))).map((s) => s.id));
}
