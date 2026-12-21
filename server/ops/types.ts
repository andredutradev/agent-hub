export type AgentId = string;

export type Step =
  | { kind: 'mkdir'; path: string }
  | { kind: 'symlink'; link: string; target: string }
  | { kind: 'unlink'; link: string }
  | { kind: 'move'; from: string; to: string }
  | { kind: 'copyDir'; from: string; to: string }
  | { kind: 'trash'; path: string }
  | { kind: 'writeFile'; path: string; content: string; allowExternal?: boolean };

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
  | { op: 'fix'; issueId: string };

export type Plan = {
  id: string;
  title: string;
  requests: OpRequest[];
  steps: Step[];
  warnings: string[];
  fingerprint: Record<string, string>;
  codexVerify?: { skillMd: string; expectVisible: boolean }[];
};
