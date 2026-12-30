export type AgentId = string;

export type Step =
  | { kind: 'mkdir'; path: string }
  /** Undo of mkdir: removes the folder only if it is empty. */
  | { kind: 'rmdir'; path: string }
  | { kind: 'symlink'; link: string; target: string }
  | { kind: 'unlink'; link: string }
  | { kind: 'move'; from: string; to: string }
  | { kind: 'copyDir'; from: string; to: string }
  | { kind: 'trash'; path: string }
  /** `backupPath` (undo only): written byte for byte from there; `content` is then just what the preview shows. */
  | { kind: 'writeFile'; path: string; content: string; allowExternal?: boolean; backupPath?: string }
  /** Undo of trash (R9): puts a trash entry's items back where they were. */
  | { kind: 'restoreTrash'; entryId: string };

export type OpRequest =
  | { op: 'activate' | 'deactivate'; skill: string; agent: AgentId }
  | { op: 'promote'; copyId: string }
  | { op: 'makeOwn'; skill: string; agent: AgentId }
  | { op: 'copyTo'; copyId: string; agent: AgentId | 'shared' }
  | { op: 'remove'; copyId: string }
  | { op: 'create'; name: string; owner: AgentId | 'shared'; description: string }
  | { op: 'rename'; copyId: string; newName: string }
  | { op: 'editFile'; copyId: string; relPath: string; content: string; baseHash: string; confirmExternal?: boolean }
  | { op: 'editInstructions'; content: string; baseHash: string }
  | { op: 'togglePlugin'; agent: AgentId; pluginId: string; enabled: boolean }
  | { op: 'restoreTrash'; entryId: string }
  | { op: 'fix'; issueId: string }
  /** `refs`: ids of library skills or of references the playbook already has. `baseHash` null creates it. */
  | { op: 'savePlaybook'; name: string; description: string; refs: string[]; baseHash: string | null }
  | { op: 'activatePackage'; skillId: string; target: AgentId | 'shared' };

export type Plan = {
  id: string;
  title: string;
  requests: OpRequest[];
  steps: Step[];
  warnings: string[];
  fingerprint: Record<string, string>;
  codexVerify?: { skillMd: string; expectVisible: boolean }[];
};
