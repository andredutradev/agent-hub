/**
 * Shapes of the API, imported from the server (type-only: nothing of the server reaches the bundle).
 * Journal and trash shapes come from server/fsops/journal.ts and server/fsops/trash.ts.
 */
export type {
  AgentId,
  AgentInfo,
  Cell,
  CellState,
  HealthIssue,
  Inventory,
  InstructionsInfo,
  McpInfo,
  PluginInfo,
  Skill,
  SkillCopy,
} from '../../server/discovery/types.js';
export type { OpRequest, Plan, Step } from '../../server/ops/types.js';
export type { JournalEntry, JournalFile, JournalStatus, JournalSummary, StoredRequest, StoredStep } from '../../server/fsops/journal.js';
export type { SizedTrashItem, TrashEntry, TrashEntryView, TrashItem } from '../../server/fsops/trash.js';

/** GET /api/skills/:copyId/file and the like. */
export type FileView = { content: string; masked: boolean; hash: string };
/** GET /api/skills/:copyId/files */
export type FileListItem = { relPath: string; size: number };
/** GET /api/instructions */
export type InstructionsView = {
  content: string | null;
  hash: string | null;
  info: import('../../server/discovery/types.js').InstructionsInfo;
};
/** GET /api/diff */
export type DiffView = { a: string | null; b: string | null };
/** GET /api/config/:which */
export type ConfigView = { path: string; content: string };
export type { Catalog, PackageInfo, PackageSkill, PlaybookInfo, PlaybookRef } from '../../server/packages/types.js';
export type { Board, CanvasInput, CanvasState, CanvasTab, DraftFolder, Point } from '../../server/packages/canvas.js';
