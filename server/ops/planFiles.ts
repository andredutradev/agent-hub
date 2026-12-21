import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, sep } from 'node:path';
import type { Ctx } from '../ctx.js';
import { parseFrontmatter } from '../discovery/frontmatter.js';
import { findHealthIssues } from '../discovery/health.js';
import type { Inventory, SkillCopy } from '../discovery/types.js';
import { addSkillDisable, removeSkillDisable, setCodexPluginEnabled } from '../edits/codexToml.js';
import { setClaudePluginEnabled } from '../edits/settingsJson.js';
import { TrashStore } from '../fsops/trash.js';
import { PathPolicy, validateSkillName } from '../security/paths.js';
import { maskedFileView } from '../security/redact.js';
import { PlanError } from './errors.js';
import {
  agentOf,
  blocksFor,
  dependsOn,
  editCodex,
  exists,
  findCopy,
  part,
  samePath,
  writeRoot,
  type PlanPart,
  type PlanState,
  type Req,
} from './planLinks.js';
import type { Step } from './types.js';

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const fold = (p: string) => p.normalize('NFC').toLowerCase();
const insideDir = (dir: string, p: string) => fold(p).startsWith(fold(dir) + sep);

/** The skill folder template of spec §8 (fixed text). */
export function skillTemplate(name: string, description: string): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nDescreva aqui quando e como usar esta skill.\n`;
}

/** Plugin copies, read-only roots and copies of read-only agents are never changed. */
function assertWritableCopy(ctx: Ctx, copy: SkillCopy, skillName: string): void {
  const ownerWritable = copy.root.owner === 'shared' || agentOf(ctx, copy.root.owner).writable;
  if (copy.root.plugin || copy.root.mode === 'read' || !ownerWritable) {
    throw new PlanError('READ_ONLY', `${skillName} está numa pasta somente leitura`);
  }
}

const allCopies = (inv: Inventory) => inv.skills.flatMap((s) => s.copies);
const takenIn = async (inv: Inventory, path: string) =>
  allCopies(inv).some((c) => samePath(c.path, path)) || (await exists(path));

// ---------- create ----------

export async function planCreate(req: Req<'create'>, inv: Inventory, ctx: Ctx): Promise<PlanPart> {
  validateSkillName(req.name);
  const description = typeof req.description === 'string' ? req.description.trim() : '';
  if (!description || /[\r\n]/.test(description)) {
    throw new PlanError('INVALID_INPUT', 'a descrição precisa de uma linha de texto');
  }
  const content = skillTemplate(req.name, description);
  if (parseFrontmatter(content).description !== description) {
    throw new PlanError('INVALID_INPUT', 'a descrição tem caracteres que quebram o frontmatter (por exemplo ": " ou "#"); reescreva');
  }
  const agent = req.owner === 'shared' ? null : agentOf(ctx, req.owner);
  const root = agent ? writeRoot(agent) : ctx.config.shared.skills;
  const dir = join(root, req.name);
  if (await takenIn(inv, dir)) {
    throw new PlanError('NAME_TAKEN', `já existe ${req.name} em ${agent ? agent.name : 'compartilhadas'}`);
  }
  return part(`Criar ${req.name}${agent ? ` no ${agent.name}` : ''}`, [
    { kind: 'mkdir', path: dir },
    { kind: 'writeFile', path: join(dir, 'SKILL.md'), content },
  ]);
}

// ---------- rename ----------

/** Replaces only the value of the frontmatter `name:` line; null when there is no such line. */
export function renameInFrontmatter(text: string, newName: string): string | null {
  const lines = text.split('\n');
  if (lines[0]?.replace(/^\uFEFF/, '').trimEnd() !== '---') return null;
  const end = lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---');
  for (let i = 1; i < end; i++) {
    const m = /^(name[ \t]*:[ \t]*)[^\r]*(\r?)$/.exec(lines[i]!);
    if (!m) continue;
    lines[i] = `${m[1]}${newName}${m[2]}`;
    return lines.join('\n');
  }
  return null;
}

export async function planRename(req: Req<'rename'>, inv: Inventory, ctx: Ctx, st: PlanState): Promise<PlanPart> {
  validateSkillName(req.newName);
  const { skill, copy } = findCopy(inv, req.copyId);
  assertWritableCopy(ctx, copy, skill.name);
  if (copy.isLink || copy.realPath === null) {
    throw new PlanError('NOT_FOUND', `${skill.name} aqui é um link; renomeie a pasta original`);
  }
  const to = join(copy.root.path, req.newName);
  if (await takenIn(inv, to)) throw new PlanError('NAME_TAKEN', `já existe ${req.newName} em ${copy.root.path}`);

  const steps: Step[] = [{ kind: 'move', from: copy.path, to }];
  const warnings: string[] = [];
  const codexVerify: PlanPart['codexVerify'] = [];

  const bytes = await st.bytes(join(copy.path, 'SKILL.md'));
  const text = bytes?.toString('utf8');
  const renamed = text === undefined ? null : renameInFrontmatter(text, req.newName);
  if (renamed === null) {
    warnings.push(`o SKILL.md não tem linha name: no frontmatter; o nome dentro dele não foi trocado`);
  } else if (parseFrontmatter(renamed).name !== req.newName) {
    warnings.push(`o name: do SKILL.md não pôde ser trocado com segurança; edite o arquivo depois`);
  } else if (renamed !== text) {
    steps.push({ kind: 'writeFile', path: join(to, 'SKILL.md'), content: renamed });
  }

  for (const c of allCopies(inv)) {
    if (!dependsOn(c, copy)) continue;
    const writable =
      !c.root.plugin && c.root.mode === 'write' && (c.root.owner === 'shared' || agentOf(ctx, c.root.owner).writable);
    if (!writable) {
      warnings.push(`o link ${c.path} fica numa pasta somente leitura e ficará quebrado`);
      continue;
    }
    const link = join(c.root.path, req.newName);
    if (!samePath(link, c.path) && (await takenIn(inv, link))) {
      throw new PlanError('NAME_TAKEN', `já existe ${req.newName} em ${c.root.path}`);
    }
    steps.push({ kind: 'unlink', link: c.path }, { kind: 'symlink', link, target: to });
  }

  // a disabled folder stays disabled: its Codex block follows it to the new path (R8)
  const oldReal = copy.realPath;
  const newMd = join(dirname(oldReal), req.newName, 'SKILL.md');
  steps.push(
    ...(await editCodex(ctx, st, async (t) => {
      const blocks = await blocksFor(t, oldReal);
      if (!blocks.length) return t;
      for (const p of blocks) t = removeSkillDisable(t, p);
      codexVerify.push({ skillMd: newMd, expectVisible: false });
      return addSkillDisable(t, newMd);
    })),
  );
  return part(`Renomear ${skill.name} para ${req.newName}`, steps, warnings, codexVerify);
}

// ---------- editFile / editInstructions ----------

/** A path relative to the skill folder: not absolute, no '..' segment, no NUL. */
function cleanRel(relPath: unknown): string {
  if (typeof relPath !== 'string' || !relPath || relPath.includes('\0') || isAbsolute(relPath)) {
    throw new PlanError('INVALID_INPUT', 'caminho de arquivo inválido');
  }
  if (relPath.split(/[\\/]/).includes('..')) throw new PlanError('INVALID_INPUT', `'..' não é permitido: ${relPath}`);
  return normalize(relPath);
}

function assertBase(bytes: Buffer, baseHash: string, what: string): void {
  if (sha256(bytes) !== baseHash) throw new PlanError('STALE', `${what} mudou desde que foi aberto; recarregue`);
}

/**
 * Resolves `relPath` inside a skill copy (shared by editFile and the read routes): a clean relative path whose
 * real location stays inside the copy's real folder — a link inside the skill never leads out of it.
 */
export async function resolveSkillFile(copy: SkillCopy, relPath: unknown): Promise<{ rel: string; real: string; realDir: string }> {
  if (copy.realPath === null) throw new PlanError('NOT_FOUND', `${copy.name}: o link está quebrado`);
  const rel = cleanRel(relPath);
  const realDir = await realpath(copy.realPath);
  const real = await realpath(join(copy.realPath, rel)).catch(() => null);
  if (real === null) throw new PlanError('NOT_FOUND', `arquivo não encontrado: ${rel}`);
  if (!insideDir(realDir, real)) throw new PlanError('INVALID_INPUT', `o arquivo fica fora da skill: ${rel}`);
  return { rel, real, realDir };
}

export async function planEditFile(req: Req<'editFile'>, inv: Inventory, ctx: Ctx, st: PlanState): Promise<PlanPart> {
  const { skill, copy } = findCopy(inv, req.copyId);
  assertWritableCopy(ctx, copy, skill.name);
  if (copy.realPath === null) throw new PlanError('NOT_FOUND', `${skill.name}: o link está quebrado`);
  if (typeof req.content !== 'string') throw new PlanError('INVALID_INPUT', 'conteúdo inválido');

  // the file must really be inside the skill folder (a link inside it may lead elsewhere)
  const { rel, real } = await resolveSkillFile(copy, req.relPath);
  if (new PathPolicy(ctx).isReadOnly(real)) throw new PlanError('READ_ONLY', `${skill.name} está numa pasta somente leitura`);
  if (copy.external && !req.confirmExternal) {
    throw new PlanError('EXTERNAL_NEEDS_CONFIRM', `${skill.name} fica fora das pastas conhecidas (${copy.realPath}); confirme para editar`);
  }

  // an external copy is written through its link (the only way the policy lets it out of the roots)
  const path = copy.external ? join(copy.path, rel) : join(copy.realPath, rel);
  const bytes = await st.bytes(path);
  if (!bytes) throw new PlanError('NOT_FOUND', `não é um arquivo comum: ${rel}`);
  assertBase(bytes, req.baseHash, rel);
  // the panel shows this file masked: saving that text would replace the real secrets with the mask
  if (maskedFileView(real, bytes.toString('utf8')).masked) {
    throw new PlanError('READ_ONLY', 'Arquivo com segredos mascarados; edite fora do painel');
  }

  const step: Step = { kind: 'writeFile', path, content: req.content };
  if (copy.external) step.allowExternal = true;
  const warnings =
    rel === 'SKILL.md' ? parseFrontmatter(req.content).errors.map((e) => `SKILL.md com problema no frontmatter: ${e}`) : [];
  return part(`Editar ${rel} de ${skill.name}`, [step], warnings);
}

export async function planEditInstructions(req: Req<'editInstructions'>, inv: Inventory, st: PlanState): Promise<PlanPart> {
  const real = inv.instructions.realPath;
  const bytes = real === null ? null : await st.bytes(real);
  if (real === null || !bytes) throw new PlanError('NOT_FOUND', 'o arquivo de instruções compartilhado não existe');
  if (typeof req.content !== 'string') throw new PlanError('INVALID_INPUT', 'conteúdo inválido');
  assertBase(bytes, req.baseHash, 'o arquivo de instruções');
  return part('Editar instruções compartilhadas', [{ kind: 'writeFile', path: real, content: req.content }]);
}

// ---------- togglePlugin ----------

export async function planTogglePlugin(req: Req<'togglePlugin'>, inv: Inventory, ctx: Ctx, st: PlanState): Promise<PlanPart> {
  const agent = agentOf(ctx, req.agent);
  const cfg = agent.plugins;
  if (!cfg || !agent.writable) throw new PlanError('READ_ONLY_AGENT', `${agent.name} não tem plugins que o painel possa alterar`);
  const plugin = inv.plugins.find((p) => p.agent === agent.id && p.id === req.pluginId);
  if (!plugin) throw new PlanError('NOT_FOUND', `plugin não encontrado: ${req.pluginId}`);
  if (!plugin.togglable) throw new PlanError('READ_ONLY_AGENT', `${agent.name} é somente leitura no painel`);
  if (plugin.enabled === req.enabled) {
    if (req.enabled) throw new PlanError('ALREADY_ACTIVE', `${plugin.id} já está ativo no ${agent.name}`);
    throw new PlanError('NOT_FOUND', `${plugin.id} não está ativo no ${agent.name}`);
  }

  // edited in the plan's copy of the file: several toggles of one batch become one write
  const file = cfg.kind === 'claude' ? cfg.settings : cfg.config;
  const before = await st.text(file);
  const after =
    cfg.kind === 'claude'
      ? setClaudePluginEnabled(before.trim() === '' ? '{}' : before, plugin.id, req.enabled)
      : setCodexPluginEnabled(before, plugin.id, req.enabled);
  st.set(file, after);
  return part(`${req.enabled ? 'Ativar' : 'Desativar'} o plugin ${plugin.id} no ${agent.name}`, [
    { kind: 'writeFile', path: file, content: after },
  ]);
}

// ---------- restoreTrash ----------

export async function planRestoreTrash(req: Req<'restoreTrash'>, ctx: Ctx, st: PlanState): Promise<PlanPart> {
  const entry = (await new TrashStore(ctx).list()).find((e) => e.entryId === req.entryId);
  if (!entry) throw new PlanError('NOT_FOUND', 'entrada da lixeira não encontrada; recarregue');
  for (const it of entry.items) {
    if (await exists(it.from)) throw new PlanError('NAME_TAKEN', `já existe algo em ${it.from}`);
  }
  st.restores.set(entry.entryId, entry.items.map((it) => it.from));
  return part(`Restaurar da lixeira: ${entry.op}`, [{ kind: 'restoreTrash', entryId: entry.entryId }]);
}

// ---------- fix ----------

export async function planFix(req: Req<'fix'>, inv: Inventory, ctx: Ctx): Promise<PlanPart> {
  const issue = (await findHealthIssues(inv, ctx)).find((i) => i.id === req.issueId);
  if (!issue) throw new PlanError('NOT_FOUND', 'problema não encontrado; recarregue');
  const notFixable = () => new PlanError('NOT_FIXABLE', `não há correção automática para: ${issue.title}`);
  if (!issue.fixable) throw notFixable();
  const title = `Corrigir: ${issue.title}`;
  switch (issue.kind) {
    case 'broken-link':
    case 'stray-backup':
      return part(title, issue.paths.map((path): Step => ({ kind: 'trash', path })));
    case 'instructions-unlinked': {
      if (inv.instructions.realPath === null) throw notFixable();
      const target = ctx.config.shared.instructions;
      const steps = issue.paths.flatMap((path): Step[] => [
        { kind: 'trash', path },
        { kind: 'symlink', link: path, target },
      ]);
      return part(title, steps);
    }
    default:
      throw notFixable();
  }
}
