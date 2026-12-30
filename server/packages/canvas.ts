import { mkdir, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import type { Ctx } from '../ctx.js';
import { writeFileAtomic } from '../fsops/atomic.js';

export type Point = { x: number; y: number };
/** `positions` by node id; `shown`: skills on the board (their name too, to show one that is gone from disk). */
export type Board = { positions: Record<string, Point>; shown: { id: string; name: string }[]; viewport?: Point & { zoom: number } };
/**
 * A folder being put together in a tab. `playbook`: its name on disk once saved. `base`: the references on disk when
 * draft and disk last agreed; what differs from it is the person's unsaved change.
 */
export type DraftFolder = {
  id: string;
  name: string;
  description: string;
  refs: { id: string; name: string }[];
  playbook: string | null;
  base: string[];
};
export type CanvasTab = { id: string; name: string; board: Board; folders: DraftFolder[] };
export type CanvasInput = { rev: number; library: Board; tabs: CanvasTab[] };
/** `recovered`: the saved file could not be read; it was set aside and the canvas starts empty. */
export type CanvasState = CanvasInput & { recovered?: boolean };

export class CanvasStale extends Error {
  constructor() {
    super('o canva mudou em outra janela; recarregue');
    this.name = 'CanvasStale';
  }
}

const VERSION = 1;
const obj = (properties: Record<string, object>, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, required, properties });
const str = (maxLength: number, extra: object = {}) => ({ type: 'string', maxLength, ...extra });
const num = { type: 'number', minimum: -1e6, maximum: 1e6 };
const SKILLS = { type: 'array', maxItems: 2000, items: obj({ id: str(12, { pattern: '^[0-9a-f]{12}$' }), name: str(256) }) };
const BOARD = obj(
  {
    positions: { type: 'object', maxProperties: 4000, propertyNames: str(300), additionalProperties: obj({ x: num, y: num }) },
    shown: SKILLS,
    viewport: obj({ x: num, y: num, zoom: { type: 'number', minimum: 0.01, maximum: 10 } }),
  },
  ['positions', 'shown'],
);
const LOCAL_ID = str(64, { minLength: 1 });
export const CANVAS_SCHEMA = obj({
  rev: { type: 'integer', minimum: 0 },
  library: BOARD,
  tabs: {
    type: 'array',
    maxItems: 50,
    items: obj({
      id: LOCAL_ID,
      name: str(80),
      board: BOARD,
      folders: {
        type: 'array',
        maxItems: 200,
        items: obj({
          id: LOCAL_ID,
          name: str(64),
          description: str(1024),
          refs: SKILLS,
          playbook: { type: ['string', 'null'], maxLength: 255 },
          base: { type: 'array', maxItems: 2000, items: str(12) },
        }),
      },
    }),
  },
});

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPoint = (v: unknown) => isObj(v) && Number.isFinite(v.x) && Number.isFinite(v.y);
const isRefs = (v: unknown) => Array.isArray(v) && v.every((r) => isObj(r) && typeof r.id === 'string' && typeof r.name === 'string');
const isBoard = (v: unknown) =>
  isObj(v) && isObj(v.positions) && Object.values(v.positions).every(isPoint) && isRefs(v.shown) && (v.viewport === undefined || (isPoint(v.viewport) && Number.isFinite((v.viewport as Point & { zoom: number }).zoom)));
const isFolder = (v: unknown) =>
  isObj(v) && [v.id, v.name, v.description].every((s) => typeof s === 'string') && isRefs(v.refs) && (v.playbook === null || typeof v.playbook === 'string') && Array.isArray(v.base) && v.base.every((b) => typeof b === 'string');
const isTab = (v: unknown) => isObj(v) && typeof v.id === 'string' && typeof v.name === 'string' && isBoard(v.board) && Array.isArray(v.folders) && v.folders.every(isFolder);

const empty = (): CanvasState => ({ rev: 0, library: { positions: {}, shown: [] }, tabs: [] });

/** `~/.agent-hub/canvas.json`: where each object sits, and the drafts of the tabs. One write at a time. */
export class CanvasStore {
  private queue: Promise<unknown> = Promise.resolve();
  /** A file was set aside and no page was told yet (a save may be what found it). */
  private recovered = false;
  constructor(private readonly ctx: Ctx) {}

  private get file() {
    return join(this.ctx.hubDir, 'canvas.json');
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  load(): Promise<CanvasState> {
    return this.serial(async () => {
      const state = await this.read();
      if (!this.recovered) return state;
      this.recovered = false;
      return { ...state, recovered: true };
    });
  }

  /** Stores the canvas and returns its new revision; refused when another window saved since `input.rev`. */
  save(input: CanvasInput): Promise<number> {
    return this.serial(async () => {
      if ((await this.read()).rev !== input.rev) throw new CanvasStale();
      const rev = input.rev + 1;
      await mkdir(this.ctx.hubDir, { recursive: true, mode: 0o700 });
      await writeFileAtomic(this.file, JSON.stringify({ version: VERSION, ...input, rev }), 0o600);
      return rev;
    });
  }

  private async read(): Promise<CanvasState> {
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return empty();
      throw e;
    }
    try {
      const { version, rev, library, tabs } = JSON.parse(text) as CanvasState & { version: unknown };
      if (version !== VERSION || !Number.isInteger(rev) || !isBoard(library) || !Array.isArray(tabs) || !tabs.every(isTab)) {
        throw new Error('formato desconhecido');
      }
      return { rev, library, tabs };
    } catch {
      // never overwritten: set aside, so the person can still look at it
      const stamp = this.ctx.now().toISOString().replace(/[:.]/g, '-');
      await rename(this.file, `${this.file}.corrompido-${stamp}`);
      this.recovered = true;
      return empty();
    }
  }
}
