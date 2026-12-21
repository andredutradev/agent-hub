import { createHash } from 'node:crypto';
import { lstat, readFile, readlink, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { parse } from 'smol-toml';
import type { AgentConfig } from '../config.js';
import type { Ctx } from '../ctx.js';
import { codexPlugins } from '../discovery/codexConfig.js';
import type { Cell, Inventory, Skill, SkillCopy } from '../discovery/types.js';
import { addSkillDisable, removeSkillDisable, TomlInvalid } from '../edits/codexToml.js';
import { PlanError } from './errors.js';
import type { OpRequest, Plan, Step } from './types.js';

/** What one request contributes to a plan. */
export type PlanPart = Required<Pick<Plan, 'title' | 'steps' | 'warnings' | 'codexVerify'>>;

/**
 * Text of config files as the plan leaves them. Read from disk once, then each Codex edit of the batch is applied
 * to this in-memory copy in request order, so the planner emits one writeFile per file with the final text.
 */
export class PlanState {
  private readonly texts = new Map<string, string>();
  /** Fingerprint of each file as it was read (same format as the executor's), so an edit made later is STALE. */
  readonly readPrints = new Map<string, string>();
  readonly edited = new Set<string>();
  /** Files the plan read (not edited through `set`) whose state when read must still hold at execution. */
  readonly pinned = new Set<string>();
  /** Original paths of each trash entry a restoreTrash step of the plan puts back. */
  readonly restores = new Map<string, string[]>();

  /** Bytes of a regular file, pinned in the fingerprint as read; null when it is missing or not a regular file. */
  async bytes(path: string): Promise<Buffer | null> {
    const st = await lstat(path).catch(() => null);
    if (!st?.isFile()) return null;
    const bytes = await readFile(path);
    this.readPrints.set(path, `file:${createHash('sha256').update(bytes).digest('hex')}`);
    this.pinned.add(path);
    return bytes;
  }

  async text(path: string): Promise<string> {
    let t = this.texts.get(path);
    if (t === undefined) {
      let st;
      try {
        st = await lstat(path);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
      if (!st) {
        t = '';
        this.readPrints.set(path, 'absent');
      } else {
        const link = st.isSymbolicLink() ? await readlink(path) : null;
        const bytes = await readFile(path);
        t = bytes.toString('utf8');
        this.readPrints.set(path, link !== null ? `link:${link}` : `file:${createHash('sha256').update(bytes).digest('hex')}`);
      }
      this.texts.set(path, t);
    }
    return t;
  }

  set(path: string, text: string): void {
    this.texts.set(path, text);
    this.edited.add(path);
  }

  final(path: string): string | undefined {
    return this.texts.get(path);
  }
}

/** The request variant whose `op` includes K (activate and deactivate share one variant). */
export type Req<K extends OpRequest['op']> = OpRequest extends infer R ? (R extends { op: infer O } ? (K extends O ? R : never) : never) : never;

const norm = (p: string) => p.normalize('NFC').toLowerCase();
export const samePath = (a: string | null, b: string | null) => a !== null && b !== null && norm(a) === norm(b);

export async function exists(p: string): Promise<boolean> {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
}

export function part(title: string, steps: Step[] = [], warnings: string[] = [], codexVerify: PlanPart['codexVerify'] = []): PlanPart {
  return { title, steps, warnings, codexVerify };
}

// ---------- lookups ----------

export function agentOf(ctx: Ctx, id: string): AgentConfig {
  const a = ctx.config.agents.find((x) => x.id === id);
  if (!a) throw new PlanError('NOT_FOUND', `agente desconhecido: ${id}`);
  return a;
}

/** The agent's first write root ("root of an agent"); refused for agents the panel cannot change. */
export function writeRoot(agent: AgentConfig): string {
  const root = agent.skillRoots.find((r) => r.mode === 'write');
  if (!agent.writable || !root) throw new PlanError('READ_ONLY_AGENT', `${agent.name} é somente leitura no painel`);
  return root.path;
}

export function writableAgent(ctx: Ctx, id: string): AgentConfig {
  const a = agentOf(ctx, id);
  writeRoot(a);
  return a;
}

function findSkill(inv: Inventory, name: string): Skill {
  const s = inv.skills.find((x) => x.name === name);
  if (!s) throw new PlanError('NOT_FOUND', `skill não encontrada: ${name}`);
  return s;
}

export function findCopy(inv: Inventory, copyId: string): { skill: Skill; copy: SkillCopy } {
  for (const skill of inv.skills) {
    const copy = skill.copies.find((c) => c.id === copyId);
    if (copy) return { skill, copy };
  }
  throw new PlanError('NOT_FOUND', 'cópia não encontrada; recarregue');
}

function cellOf(skill: Skill, agentId: string): Cell {
  return skill.cells[agentId] ?? { states: ['off'], copyIds: [], writable: false };
}

const cellCopies = (skill: Skill, cell: Cell) => skill.copies.filter((c) => cell.copyIds.includes(c.id));

/**
 * Whether link `c` stops working when `target` goes away: for a link target, `c` must point at that link's path
 * (a link straight to the same external folder does not depend on it); for a folder, same real path.
 */
export function dependsOn(c: SkillCopy, target: SkillCopy): boolean {
  if (!c.isLink || c.id === target.id) return false;
  if (!target.isLink) return samePath(c.realPath, target.realPath);
  return c.linkTarget !== undefined && samePath(resolve(dirname(c.path), c.linkTarget), target.path);
}

const sharedCopy = (skill: Skill) => skill.copies.find((c) => c.root.owner === 'shared' && !c.root.plugin);

/** An own folder (not a link, not a plugin) in a write root of a writable agent. */
function isOwnFolder(ctx: Ctx, c: SkillCopy): boolean {
  if (c.isLink || c.root.plugin || c.root.mode !== 'write' || c.root.owner === 'shared') return false;
  return ctx.config.agents.some((a) => a.id === c.root.owner && a.writable);
}

function notShared(ctx: Ctx, skill: Skill, agentId: string): PlanError {
  const own = skill.copies.filter((c) => isOwnFolder(ctx, c));
  const pick = own.find((c) => c.root.owner === agentId) ?? own[0];
  return new PlanError(
    'NOT_SHARED',
    `${skill.name} não tem cópia compartilhada; promova uma cópia primeiro`,
    pick ? { op: 'promote', copyId: pick.id } : undefined,
  );
}

// ---------- Codex config ----------

export const isCodex = (ctx: Ctx, agentId: string) => codexPlugins(ctx)?.agent === agentId;

function parseToml(text: string): Record<string, unknown> {
  try {
    return parse(text) as Record<string, unknown>;
  } catch (e) {
    throw new TomlInvalid(`config.toml inválido: ${(e as Error).message}`);
  }
}

/** Raw `path` values of `[[skills.config]]` blocks with enabled = false that point to `<realDir>/SKILL.md`. */
export async function blocksFor(text: string, realDir: string): Promise<string[]> {
  const skills = parseToml(text).skills;
  const list = typeof skills === 'object' && skills !== null ? (skills as Record<string, unknown>).config : undefined;
  if (!Array.isArray(list)) return [];
  const want = norm(join(realDir, 'SKILL.md'));
  const out: string[] = [];
  for (const e of list) {
    if (typeof e !== 'object' || e === null) continue;
    const { path, enabled } = e as Record<string, unknown>;
    if (enabled !== false || typeof path !== 'string') continue;
    const real = await realpath(path).catch(() => path);
    if (norm(real) === want || norm(path) === want) out.push(path);
  }
  return out;
}

/** Applies `edit` to the Codex config text of the plan; one writeFile step when the text changed. */
export async function editCodex(ctx: Ctx, st: PlanState, edit: (text: string) => Promise<string>): Promise<Step[]> {
  const c = codexPlugins(ctx);
  if (!c) return [];
  const before = await st.text(c.config);
  const after = await edit(before);
  if (after === before) return [];
  st.set(c.config, after);
  return [{ kind: 'writeFile', path: c.config, content: after }];
}

const dropBlocks = (realDir: string) => async (text: string) => {
  for (const p of await blocksFor(text, realDir)) text = removeSkillDisable(text, p);
  return text;
};

// ---------- operations ----------

export async function planActivate(req: Req<'activate'>, inv: Inventory, ctx: Ctx, st = new PlanState()): Promise<PlanPart> {
  const agent = writableAgent(ctx, req.agent);
  const skill = findSkill(inv, req.skill);
  const cell = cellOf(skill, agent.id);
  const shared = sharedCopy(skill);
  const title = `Ativar ${skill.name} no ${agent.name}`;

  if (isCodex(ctx, agent.id)) {
    if (cell.states.includes('disabled')) {
      const codexVerify: PlanPart['codexVerify'] = [];
      const steps = await editCodex(ctx, st, async (text) => {
        for (const c of cellCopies(skill, cell)) {
          if (c.realPath === null) continue;
          const blocks = await blocksFor(text, c.realPath);
          if (!blocks.length) continue;
          for (const p of blocks) text = removeSkillDisable(text, p);
          codexVerify.push({ skillMd: join(c.realPath, 'SKILL.md'), expectVisible: true });
        }
        return text;
      });
      if (steps.length) return part(title, steps, [], codexVerify);
    }
    if (!shared && cell.states.includes('off')) throw notShared(ctx, skill, agent.id);
    throw new PlanError('ALREADY_ACTIVE', `${skill.name} já está ativa no ${agent.name}`);
  }

  if (!shared) throw notShared(ctx, skill, agent.id);
  if (agent.readsShared === 'direct' || !cell.states.includes('off')) {
    throw new PlanError('ALREADY_ACTIVE', `${skill.name} já está ativa no ${agent.name}`);
  }
  const link = join(writeRoot(agent), basename(shared.path));
  if (await exists(link)) throw new PlanError('NAME_TAKEN', `já existe algo em ${link}`);
  return part(title, [{ kind: 'symlink', link, target: shared.path }]);
}

export async function planDeactivate(req: Req<'deactivate'>, inv: Inventory, ctx: Ctx, st = new PlanState()): Promise<PlanPart> {
  const agent = writableAgent(ctx, req.agent);
  const skill = findSkill(inv, req.skill);
  const copies = cellCopies(skill, cellOf(skill, agent.id));
  const title = `Desativar ${skill.name} no ${agent.name}`;
  const notActive = () => new PlanError('NOT_FOUND', `${skill.name} não está ativa no ${agent.name}`);

  if (isCodex(ctx, agent.id)) {
    const codexVerify: PlanPart['codexVerify'] = [];
    const steps = await editCodex(ctx, st, async (text) => {
      for (const c of copies) {
        if (c.realPath === null || (await blocksFor(text, c.realPath)).length) continue;
        const skillMd = join(c.realPath, 'SKILL.md'); // R8
        text = addSkillDisable(text, skillMd);
        codexVerify.push({ skillMd, expectVisible: false });
      }
      return text;
    });
    if (!steps.length) throw notActive();
    return part(title, steps, [], codexVerify);
  }
  if (agent.readsShared === 'direct') {
    throw new PlanError('READ_ONLY_AGENT', `${agent.name} lê a pasta compartilhada direto; não há como desativar só nele`);
  }

  const own = copies.find((c) => isOwnFolder(ctx, c));
  if (own) {
    throw new PlanError('IS_OWN', `${skill.name} é uma pasta própria do ${agent.name}; para desativar, remova-a`, {
      op: 'remove',
      copyId: own.id,
    });
  }
  const links = copies.filter((c) => c.isLink && !c.root.plugin && c.root.mode === 'write');
  if (links.length) return part(title, links.map((c): Step => ({ kind: 'unlink', link: c.path })));
  if (copies.some((c) => c.root.plugin)) throw new PlanError('IS_PLUGIN', `${skill.name} vem de um plugin; desative o plugin`);
  if (copies.length) throw new PlanError('READ_ONLY', `${skill.name} está numa pasta somente leitura`);
  throw notActive();
}

export async function planPromote(req: Req<'promote'>, inv: Inventory, ctx: Ctx, st = new PlanState()): Promise<PlanPart> {
  const { skill, copy } = findCopy(inv, req.copyId);
  if (copy.root.plugin || copy.root.mode === 'read') throw new PlanError('READ_ONLY', `${skill.name} está numa pasta somente leitura`);
  if (copy.root.owner === 'shared') throw new PlanError('ALREADY_ACTIVE', `${skill.name} já é compartilhada`);
  if (copy.isLink) throw new PlanError('NOT_FOUND', `${skill.name} no agente é um link, não uma pasta própria`);
  const agent = writableAgent(ctx, copy.root.owner);
  const name = basename(copy.path);
  const dest = join(ctx.config.shared.skills, name);
  if (sharedCopy(skill) || (await exists(dest))) {
    throw new PlanError('NAME_TAKEN', `já existe uma skill compartilhada chamada ${name}`, {
      op: 'rename',
      copyId: copy.id,
      newName: `${name}-${agent.id}`,
    });
  }
  const steps: Step[] = [{ kind: 'move', from: copy.path, to: dest }];
  if (agent.readsShared === 'links') steps.push({ kind: 'symlink', link: copy.path, target: dest });
  if (isCodex(ctx, agent.id) && copy.realPath !== null) {
    // keep a disabled copy disabled: the block follows the folder to its new place
    const old = copy.realPath;
    steps.push(
      ...(await editCodex(ctx, st, async (text) => {
        const blocks = await blocksFor(text, old);
        if (!blocks.length) return text;
        for (const p of blocks) text = removeSkillDisable(text, p);
        return addSkillDisable(text, join(dest, 'SKILL.md'));
      })),
    );
  }
  return part(`Tornar ${skill.name} compartilhada`, steps);
}

export async function planMakeOwn(req: Req<'makeOwn'>, inv: Inventory, ctx: Ctx, st = new PlanState()): Promise<PlanPart> {
  const agent = writableAgent(ctx, req.agent);
  const skill = findSkill(inv, req.skill);
  const shared = sharedCopy(skill);
  if (!shared) throw new PlanError('NOT_SHARED', `${skill.name} não tem cópia compartilhada`);
  const dest = join(writeRoot(agent), basename(shared.path));
  const steps: Step[] = [];
  const warnings: string[] = [];

  const atDest = skill.copies.find((c) => samePath(c.path, dest));
  if (atDest && dependsOn(atDest, shared)) steps.push({ kind: 'unlink', link: atDest.path });
  else if (atDest || (await exists(dest))) throw new PlanError('NAME_TAKEN', `${agent.name} já tem algo chamado ${basename(dest)}`);
  steps.push({ kind: 'move', from: shared.path, to: dest });

  for (const other of ctx.config.agents) {
    if (other.id === agent.id) continue;
    const links = skill.copies.filter(
      (c) =>
        c.root.owner === other.id && c.root.mode === 'write' && !c.root.plugin && other.writable && dependsOn(c, shared),
    );
    for (const c of links) steps.push({ kind: 'unlink', link: c.path });
    if (links.length || other.readsShared === 'direct') warnings.push(`${other.name} perde acesso a ${skill.name}`);
  }
  if (shared.realPath !== null) steps.push(...(await editCodex(ctx, st, dropBlocks(shared.realPath))));
  return part(`Tornar ${skill.name} própria do ${agent.name}`, steps, warnings);
}

export async function planCopyTo(req: Req<'copyTo'>, inv: Inventory, ctx: Ctx): Promise<PlanPart> {
  const { skill, copy } = findCopy(inv, req.copyId);
  if (copy.realPath === null) throw new PlanError('NOT_FOUND', `${skill.name}: o link está quebrado`);
  const toShared = req.agent === 'shared';
  const agent = toShared ? null : writableAgent(ctx, req.agent);
  const root = agent ? writeRoot(agent) : ctx.config.shared.skills;
  const dest = join(root, basename(copy.path));
  if (inv.skills.some((s) => s.copies.some((c) => samePath(c.path, dest))) || (await exists(dest))) {
    throw new PlanError('NAME_TAKEN', `já existe ${basename(dest)} em ${agent ? agent.name : 'compartilhadas'}`);
  }
  return part(`Copiar ${skill.name} para ${agent ? agent.name : 'a pasta compartilhada'}`, [
    { kind: 'copyDir', from: copy.path, to: dest },
  ]);
}

export async function planRemove(req: Req<'remove'>, inv: Inventory, ctx: Ctx, st = new PlanState()): Promise<PlanPart> {
  const { skill, copy } = findCopy(inv, req.copyId);
  const ownerWritable = copy.root.owner === 'shared' || agentOf(ctx, copy.root.owner).writable;
  if (copy.root.plugin || copy.root.mode === 'read' || !ownerWritable) {
    throw new PlanError('READ_ONLY', `${skill.name} está numa pasta somente leitura`);
  }
  // a link (external included) goes to the trash itself; its target is never touched
  const steps: Step[] = [{ kind: 'trash', path: copy.path }];
  const all = inv.skills.flatMap((s) => s.copies);
  const removed = new Set([copy.id]);
  for (const c of all) {
    if (c.root.plugin || c.root.mode !== 'write' || !dependsOn(c, copy)) continue;
    if (c.root.owner !== 'shared' && !agentOf(ctx, c.root.owner).writable) continue;
    steps.push({ kind: 'unlink', link: c.path });
    removed.add(c.id);
  }
  const real = copy.realPath;
  if (real !== null && !all.some((c) => !removed.has(c.id) && samePath(c.realPath, real))) {
    steps.push(...(await editCodex(ctx, st, dropBlocks(real))));
  }
  return part(`Remover ${skill.name}`, steps);
}
