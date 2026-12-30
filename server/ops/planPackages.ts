import { createHash } from 'node:crypto';
import { basename, dirname, join, relative, resolve } from 'node:path';
import type { Ctx } from '../ctx.js';
import type { Inventory } from '../discovery/types.js';
import { buildCatalog, rowTarget, skillIdOf } from '../packages/catalog.js';
import { newPlaybook, parseBlock, PLAYBOOK_FILE, replaceBlock, row, type Row } from '../packages/playbook.js';
import type { Catalog } from '../packages/types.js';
import { InvalidName, validateSkillName } from '../security/paths.js';
import { PlanError } from './errors.js';
import { agentOf, exists, part, samePath, writeRoot, type PlanPart, type PlanState, type Req } from './planLinks.js';
import type { Step } from './types.js';

function rowFor(id: string, cat: Catalog, dir: string): Row {
  const s = cat.skills.find((x) => x.id === id);
  if (!s) throw new PlanError('NOT_FOUND', 'uma das skills não existe mais; recarregue');
  return row(s.name, s.package ?? `playbooks/${s.playbook}`, relative(dir, s.copy.path));
}

/** Creates `playbooks/<name>/PLAYBOOK.md`, or replaces only the generated block of an existing one. */
export async function planSavePlaybook(req: Req<'savePlaybook'>, ctx: Ctx, st: PlanState): Promise<PlanPart> {
  const cfg = ctx.config.packages;
  if (!cfg) throw new PlanError('NOT_FOUND', 'a pasta de pacotes não está configurada');
  const cat = await buildCatalog(ctx);
  if (!cat.present) throw new PlanError('NOT_FOUND', `a pasta de pacotes não existe: ${cfg.root}`);
  const refs = [...new Set(req.refs)];
  const playbooks = resolve(cfg.playbooks);

  if (req.baseHash === null) {
    validateName(req.name);
    const description = req.description.trim();
    if (/[\r\n]/.test(description) || /<!--|-->/.test(description)) {
      throw new PlanError('INVALID_INPUT', 'a descrição precisa caber em uma linha de texto simples');
    }
    const dir = join(playbooks, req.name);
    if (await exists(dir)) throw new PlanError('NAME_TAKEN', `já existe um playbook chamado ${req.name}`);
    const steps: Step[] = [];
    if (!(await exists(playbooks))) steps.push({ kind: 'mkdir', path: playbooks });
    steps.push(
      { kind: 'mkdir', path: dir },
      { kind: 'writeFile', path: join(dir, PLAYBOOK_FILE), content: newPlaybook(req.name, description, refs.map((id) => rowFor(id, cat, dir))) },
    );
    return part(`Criar o playbook ${req.name}`, steps);
  }

  const info = cat.playbooks.find((p) => p.name === req.name);
  if (!info) throw new PlanError('NOT_FOUND', `o playbook ${req.name} não existe mais; recarregue`);
  const dir = join(playbooks, info.name);
  const file = join(dir, PLAYBOOK_FILE);
  const bytes = await st.bytes(file);
  const text = bytes?.toString('utf8') ?? '';
  const block = parseBlock(text);
  if (!bytes || !block) throw new PlanError('READ_ONLY', `${info.name} foi escrito à mão; edite o arquivo no VS Code`);
  if (createHash('sha256').update(bytes).digest('hex') !== req.baseHash) {
    throw new PlanError('STALE', `o playbook ${info.name} mudou desde que foi aberto; recarregue`);
  }
  // a kept row stays as written, even when its skill moved or is gone: its path is what identifies it on the canvas
  const kept = new Map<string, Row>();
  let outside = 0;
  for (const r of block.rows) {
    const path = rowTarget(resolve(cfg.root), dir, r.rel);
    if (path === null) outside++;
    else kept.set(skillIdOf(path), r);
  }
  const next = replaceBlock(text, refs.map((id) => kept.get(id) ?? rowFor(id, cat, dir)))!;
  const lost = block.unknown + outside;
  return part(
    `Atualizar o playbook ${info.name}`,
    [{ kind: 'writeFile', path: file, content: next }],
    lost ? [`${lost === 1 ? '1 linha escrita' : `${lost} linhas escritas`} à mão no trecho de skills será perdida; mova para fora do trecho se quiser manter`] : [],
  );
}

function validateName(name: string): void {
  try {
    validateSkillName(name);
  } catch (e) {
    if (e instanceof InvalidName) throw new PlanError('INVALID_INPUT', 'o nome da pasta aceita letras minúsculas sem acento, números e hífen');
    throw e;
  }
}

/** Links a library skill into ~/.agents/skills or an agent's folder, under the skill's own name. Nothing is copied. */
export async function planActivatePackage(req: Req<'activatePackage'>, inv: Inventory, ctx: Ctx): Promise<PlanPart> {
  const skill = (await buildCatalog(ctx)).skills.find((s) => s.id === req.skillId);
  if (!skill) throw new PlanError('NOT_FOUND', 'a skill não existe mais na pasta de pacotes; recarregue');
  const agent = req.target === 'shared' ? null : agentOf(ctx, req.target);
  const root = agent ? writeRoot(agent) : ctx.config.shared.skills;
  const where = agent ? `no ${agent.name}` : 'nas compartilhadas';
  // the agents expect folder and frontmatter to have the same name; a name that cannot be a folder keeps the folder's
  let name = skill.name;
  try {
    validateSkillName(name);
  } catch {
    name = basename(skill.copy.path);
    validateSkillName(name);
  }
  const link = join(root, name);
  const there = inv.skills.flatMap((s) => s.copies).find((c) => samePath(c.path, link));
  if (there && samePath(there.realPath, skill.copy.path)) throw new PlanError('ALREADY_ACTIVE', `${name} já está ativa ${where}`);
  if (there || (await exists(link))) throw new PlanError('NAME_TAKEN', `já existe uma skill chamada ${name} ${where}`);
  const warnings: string[] = [];
  for (const a of ctx.config.agents) {
    const sees = agent ? a.id === agent.id : a.readsShared === 'direct';
    const states = inv.skills.find((s) => s.name === name)?.cells[a.id]?.states ?? ['off'];
    if (sees && !states.includes('off')) warnings.push(`${a.name} já usa outra skill chamada ${name}; ficará com as duas`);
  }
  const steps: Step[] = (await exists(root)) || !(await exists(dirname(root))) ? [] : [{ kind: 'mkdir', path: root }];
  return part(`Ativar ${name} ${where}`, [...steps, { kind: 'symlink', link, target: skill.copy.path }], warnings);
}
