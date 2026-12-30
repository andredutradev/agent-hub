import type { SkillCopy } from '../discovery/types.js';

/** A skill of the library. `copy` has the shape of an installed copy, so the reading routes and screens take it as is. */
export type PackageSkill = {
  id: string;
  /** Frontmatter `name`, or the folder name. */
  name: string;
  description?: string;
  /** Id of its package, or null for a skill kept inside a playbook folder (then `playbook` is set). */
  package: string | null;
  playbook?: string;
  copy: SkillCopy;
};

export type PackageInfo = {
  /** `<group>/<name>`, or just `<name>` for a package directly in the library root. */
  id: string;
  group: string;
  name: string;
  skillIds: string[];
};

/** `id` comes from the path written in the file, so it survives the skill being moved. `skillId` is null when not found. */
export type PlaybookRef = { id: string; name: string; skillId: string | null };

export type PlaybookInfo = {
  name: string;
  title: string;
  description: string;
  /** False: hand-written file (or none): shown, never changed by the panel. */
  editable: boolean;
  /** sha256 of PLAYBOOK.md; null when the folder has none. */
  hash: string | null;
  refs: PlaybookRef[];
};

export type Catalog = {
  /** `packages.root` from the config; null when it is not configured. */
  root: string | null;
  /** The folder exists on disk (a link in its place does not count). */
  present: boolean;
  groups: string[];
  packages: PackageInfo[];
  skills: PackageSkill[];
  playbooks: PlaybookInfo[];
};
