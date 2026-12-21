export type AgentId = string;

export type RootRef = { owner: 'shared' | AgentId; mode: 'write' | 'read'; path: string; plugin?: string };

export type SkillCopy = {
  id: string;
  name: string;
  path: string;
  isLink: boolean;
  linkTarget?: string;
  realPath: string | null;
  root: RootRef;
  frontmatter: { name?: string; description?: string; errors: string[] };
  hash: string | 'too-large' | null;
  external: boolean;
};

export type PluginInfo = {
  agent: AgentId;
  id: string;
  enabled: boolean;
  version?: string;
  installPath?: string;
  skillCount: number;
  togglable: boolean;
};

export type McpInfo = { agent: AgentId; name: string; command?: string };

export type CellState =
  | 'shared'
  | 'linked'
  | 'own'
  | 'variant'
  | 'plugin'
  | 'external'
  | 'broken'
  | 'duplicate'
  | 'disabled'
  | 'off';

export type Cell = { states: CellState[]; copyIds: string[]; writable: boolean };

export type Skill = { name: string; copies: SkillCopy[]; cells: Record<AgentId, Cell>; lockTracked: boolean };

export type AgentInfo = { id: AgentId; name: string; color: string; writable: boolean; present: boolean };

export type InstructionsInfo = {
  path: string;
  realPath: string | null;
  hash: string | null;
  perAgent: Record<AgentId, { path: string; isLinkToShared: boolean; exists: boolean }>;
};

export type Inventory = {
  agents: AgentInfo[];
  skills: Skill[];
  plugins: PluginInfo[];
  mcp: McpInfo[];
  instructions: InstructionsInfo;
  generatedAt: string;
  /** The home the server works on: the UI shows paths under it with `~` (it never guesses the home itself). */
  home: string;
};

export type HealthIssue = {
  id: string;
  kind:
    | 'broken-link'
    | 'duplicate'
    | 'invalid-frontmatter'
    | 'name-mismatch'
    | 'stray-backup'
    | 'secret-in-config'
    | 'instructions-unlinked';
  severity: 'error' | 'warn' | 'info';
  title: string;
  detail: string;
  paths: string[];
  fixable: boolean;
};
