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
