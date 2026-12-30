import { randomUUID } from 'node:crypto';
import { basename, dirname, resolve, sep } from 'node:path';
import type { Ctx } from '../ctx.js';
import { buildInventory } from '../discovery/inventory.js';
import type { Inventory } from '../discovery/types.js';
import { PlanError } from './errors.js';
import { fingerprint } from './executor.js';
import {
  planCreate,
  planEditFile,
  planEditInstructions,
  planFix,
  planRename,
  planRestoreTrash,
  planTogglePlugin,
} from './planFiles.js';
import {
  planActivate,
  planCopyTo,
  planDeactivate,
  planMakeOwn,
  planPromote,
  planRemove,
  PlanState,
  type PlanPart,
} from './planLinks.js';
import { planActivatePackage, planSavePlaybook } from './planPackages.js';
import type { OpRequest, Plan, Step } from './types.js';

/** How a step uses a path: frees it, puts something there, changes a file, or depends on what is there. */
type Role = 'vacate' | 'create' | 'modify' | 'read';
type Touch = { path: string; role: Role; req: number };

function touchesOf(step: Step, st: PlanState): { path: string; role: Role }[] {
  switch (step.kind) {
    case 'symlink':
      return [
        { path: step.link, role: 'create' },
        { path: resolve(dirname(step.link), step.target), role: 'read' },
      ];
    case 'unlink':
      return [{ path: step.link, role: 'vacate' }];
    case 'move':
      return [
        { path: step.from, role: 'vacate' },
        { path: step.to, role: 'create' },
      ];
    case 'copyDir':
      return [
        { path: step.from, role: 'read' },
        { path: step.to, role: 'create' },
      ];
    case 'trash':
    case 'rmdir':
      return [{ path: step.path, role: 'vacate' }];
    case 'mkdir':
      return [{ path: step.path, role: 'create' }];
    case 'writeFile':
      return [{ path: step.path, role: 'modify' }];
    case 'restoreTrash':
      return (st.restores.get(step.entryId) ?? []).map((path) => ({ path, role: 'create' as const }));
  }
}

const key = (p: string) => resolve(p).normalize('NFC').toLowerCase();
const overlaps = (a: string, b: string) => a === b || a.startsWith(b + sep) || b.startsWith(a + sep);

const insideOrSame = (k: string, dir: string) => k === dir || k.startsWith(dir + sep);

/**
 * Two steps may not touch the same path (or one inside the other). Allowed: two reads; and, inside one request,
 * a step that frees a path followed by one that puts something there (unlink/move away then symlink/move in),
 * one that creates a path followed by one that depends on it (move into shared then link to it), and work
 * inside a folder the same request created earlier (mkdir X then write X/SKILL.md).
 */
function assertNoConflict(touches: Touch[]): void {
  for (let j = 0; j < touches.length; j++) {
    for (let i = 0; i < j; i++) {
      const a = touches[i]!;
      const b = touches[j]!;
      const ka = key(a.path);
      const kb = key(b.path);
      if (!overlaps(ka, kb)) continue;
      if (a.role === 'read' && b.role === 'read') continue;
      if (a.req === b.req && ka === kb) {
        if (a.role === 'vacate' && b.role === 'create') continue;
        if (a.role === 'create' && b.role === 'read') continue;
      }
      if (
        a.req === b.req &&
        ka !== kb &&
        touches.slice(0, i + 1).some((c) => {
          if (c.req !== a.req || c.role !== 'create') return false;
          const kc = key(c.path);
          return insideOrSame(ka, kc) && insideOrSame(kb, kc);
        })
      ) {
        continue;
      }
      throw new PlanError('CONFLICT', `duas operações mexem no mesmo caminho: ${b.path}`);
    }
  }
}

function planOne(req: OpRequest, inv: Inventory, ctx: Ctx, st: PlanState): Promise<PlanPart> {
  switch (req.op) {
    case 'activate':
      return planActivate(req, inv, ctx, st);
    case 'deactivate':
      return planDeactivate(req, inv, ctx, st);
    case 'promote':
      return planPromote(req, inv, ctx, st);
    case 'makeOwn':
      return planMakeOwn(req, inv, ctx, st);
    case 'copyTo':
      return planCopyTo(req, inv, ctx);
    case 'remove':
      return planRemove(req, inv, ctx, st);
    case 'create':
      return planCreate(req, inv, ctx);
    case 'rename':
      return planRename(req, inv, ctx, st);
    case 'editFile':
      return planEditFile(req, inv, ctx, st);
    case 'editInstructions':
      return planEditInstructions(req, inv, st);
    case 'togglePlugin':
      return planTogglePlugin(req, inv, ctx, st);
    case 'restoreTrash':
      return planRestoreTrash(req, ctx, st);
    case 'fix':
      return planFix(req, inv, ctx);
    case 'savePlaybook':
      return planSavePlaybook(req, ctx, st);
    case 'activatePackage':
      return planActivatePackage(req, inv, ctx, st);
    default:
      throw new PlanError('NOT_FOUND', `operação desconhecida: ${(req as { op: unknown }).op}`);
  }
}

/** Plans a batch of requests as one Plan: merged steps, conflict check, fingerprint of every touched path. */
export async function planOps(reqs: OpRequest[], ctx: Ctx, opts: { state?: PlanState } = {}): Promise<Plan> {
  if (!reqs.length) throw new PlanError('NOT_FOUND', 'nenhuma operação pedida');
  const inv = await buildInventory(ctx);
  const st = opts.state ?? new PlanState();
  const parts: PlanPart[] = [];
  for (const req of reqs) parts.push(await planOne(req, inv, ctx, st));

  // one writeFile per edited config file, with the text after all edits of the batch, at its first position
  const steps: Step[] = [];
  const touches: Touch[] = [];
  const written = new Set<string>();
  parts.forEach((p, req) => {
    for (const s of p.steps) {
      let step = s;
      if (s.kind === 'writeFile' && st.edited.has(s.path)) {
        if (written.has(s.path)) continue;
        written.add(s.path);
        step = { ...s, content: st.final(s.path)! };
      }
      steps.push(step);
      for (const t of touchesOf(step, st)) touches.push({ ...t, req });
    }
    for (const v of p.codexVerify) touches.push({ path: dirname(v.skillMd), role: 'read', req });
  });
  assertNoConflict(touches);

  const warnings = parts.flatMap((p) => p.warnings);
  const shared = key(ctx.config.shared.skills);
  for (const t of touches) {
    if (t.role === 'read' || t.role === 'modify' || key(dirname(t.path)) !== shared) continue;
    const skill = inv.skills.find((s) => s.name === basename(t.path));
    if (skill?.lockTracked) warnings.push(`${skill.name} está registrada no npx skills; o registro ficará desatualizado`);
  }

  const acted = touches.filter((t) => t.role !== 'read' || steps.some((s) => s.kind === 'copyDir' && s.from === t.path));
  const codexVerify = parts.flatMap((p) => p.codexVerify);
  const plan: Plan = {
    id: randomUUID(),
    title: parts.length === 1 ? parts[0]!.title : `${parts.length} operações`,
    requests: reqs,
    steps,
    warnings: [...new Set(warnings)],
    fingerprint: await fingerprint([...new Set(acted.map((t) => t.path))]),
  };
  // files whose text the plan was built from: their state when read, not now (a later edit must make it STALE)
  for (const path of [...st.edited, ...st.pinned]) plan.fingerprint[path] = st.readPrints.get(path)!;
  if (codexVerify.length) plan.codexVerify = codexVerify;
  return plan;
}
