/**
 * Pure helpers of the preview dialog: how steps are grouped and named, how paths are shown, how a suggested
 * request is labelled and how the Codex check reads. No React here, so it is tested on its own.
 */
import type { OpRequest, Plan, Step } from './types';

/** `~` for the home the server reported. An unknown home leaves the path as is (the client never guesses it). */
export function tildePath(path: string, home: string | null | undefined): string {
  if (!home) return path;
  const h = home.length > 1 ? home.replace(/\/+$/, '') : home;
  if (path === h) return '~';
  if (path.startsWith(h + '/')) return '~' + path.slice(h.length);
  return path;
}

/** posix `resolve(dir, p)` for absolute `dir` (the browser has no node:path). */
export function resolvePosix(dir: string, p: string): string {
  const parts: string[] = [];
  for (const seg of (p.startsWith('/') ? p : `${dir}/${p}`).split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return '/' + parts.join('/');
}

export type StepGroupId = 'create' | 'link' | 'unlink' | 'move' | 'copy' | 'write' | 'trash' | 'restore' | 'rmdir';

/** Fixed order of the preview. The last two only appear in undo plans. */
export const STEP_GROUPS: { id: StepGroupId; label: string; kinds: Step['kind'][] }[] = [
  { id: 'create', label: 'Criar', kinds: ['mkdir'] },
  { id: 'link', label: 'Ligar', kinds: ['symlink'] },
  { id: 'unlink', label: 'Desligar', kinds: ['unlink'] },
  { id: 'move', label: 'Mover', kinds: ['move'] },
  { id: 'copy', label: 'Copiar', kinds: ['copyDir'] },
  { id: 'write', label: 'Gravar arquivo', kinds: ['writeFile'] },
  { id: 'trash', label: 'Enviar para a Lixeira', kinds: ['trash'] },
  { id: 'restore', label: 'Restaurar da Lixeira', kinds: ['restoreTrash'] },
  { id: 'rmdir', label: 'Remover pasta vazia', kinds: ['rmdir'] },
];

export type StepGroup = { id: StepGroupId; label: string; steps: Step[] };

export function groupSteps(steps: Step[]): StepGroup[] {
  return STEP_GROUPS.map((g) => ({ id: g.id, label: g.label, steps: steps.filter((s) => g.kinds.includes(s.kind)) })).filter(
    (g) => g.steps.length > 0,
  );
}

/** The label of a button that sends `req` (a suggestion from the server). */
export function describeRequest(req: OpRequest, agentNames: Record<string, string> = {}): string {
  const name = (id: string) => agentNames[id] ?? id;
  switch (req.op) {
    case 'activate':
      return `Ativar ${req.skill} no ${name(req.agent)}`;
    case 'deactivate':
      return `Desativar ${req.skill} no ${name(req.agent)}`;
    case 'promote':
      return 'Promover para compartilhada';
    case 'makeOwn':
      return `Tornar ${req.skill} própria do ${name(req.agent)}`;
    case 'copyTo':
      return req.agent === 'shared' ? 'Copiar para a pasta compartilhada' : `Copiar para o ${name(req.agent)}`;
    case 'remove':
      return 'Remover';
    case 'create':
      return `Criar ${req.name}`;
    case 'rename':
      return `Renomear para ${req.newName}`;
    case 'editFile':
      return `Gravar ${req.relPath}`;
    case 'editInstructions':
      return 'Gravar instruções';
    case 'togglePlugin':
      return `${req.enabled ? 'Ativar' : 'Desativar'} o plugin ${req.pluginId}`;
    case 'restoreTrash':
      return 'Restaurar da Lixeira';
    case 'fix':
      return 'Corrigir';
    case 'savePlaybook':
      return `Salvar o playbook ${req.name}`;
    case 'activatePackage':
      return req.target === 'shared' ? 'Ativar nas compartilhadas' : `Ativar no ${name(req.target)}`;
  }
}

/** The same requests, each editFile confirmed to write through a link into a repository. */
export function withConfirmExternal(requests: OpRequest[]): OpRequest[] {
  return requests.map((r) => (r.op === 'editFile' ? { ...r, confirmExternal: true } : r));
}

export type VerifyResult = 'ok' | 'mismatch' | 'unavailable';
export type VerifyLine = { tone: 'ok' | 'warn' | 'muted'; text: string };

const skillOfMd = (md: string) => {
  const parts = md.split('/').filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 2]! : md;
};

/** One line per checked SKILL.md: ok, "Codex ainda vê a skill" (or still does not see it), or not verifiable. */
export function verifyLines(verify: Record<string, VerifyResult> | undefined, expected: Plan['codexVerify']): VerifyLine[] {
  if (!verify) return [];
  return Object.entries(verify).map(([md, r]) => {
    const skill = skillOfMd(md);
    if (r === 'ok') return { tone: 'ok', text: `${skill}: Codex confirmou` };
    if (r === 'unavailable') return { tone: 'muted', text: `${skill}: não foi possível verificar` };
    const visible = expected?.find((v) => v.skillMd === md)?.expectVisible ?? false;
    return { tone: 'warn', text: `${skill}: ${visible ? 'Codex ainda não vê a skill' : 'Codex ainda vê a skill'}` };
  });
}

/** Answer of POST /api/execute. */
export type ExecResult = { journalId: string; status: 'done'; verify?: Record<string, VerifyResult>; warning?: string };

export type ErrorCopy = { title: string; retry: 'Recarregar prévia' | 'Atualizar' | null };
const UNDO_DIVERGED = 'Não dá para desfazer: os arquivos mudaram depois da operação';

/**
 * What the dialog says about an error, and whether it offers to plan again (`retry` is the button label).
 * `phase` is where it happened. An execute error that is not kept in the dialog returns null: the operation ran
 * and failed (rolled back, or failed while rolling back), and the server's message goes to an error toast.
 */
export function errorCopy(err: { status: number; code: string }, phase: 'plan' | 'execute'): ErrorCopy | null {
  if (err.code === 'UNDO_DIVERGED') return { title: UNDO_DIVERGED, retry: null };
  if (err.status === 409) return { title: 'Algo mudou no disco — recarregue', retry: 'Recarregar prévia' };
  if (err.status === 0) {
    return phase === 'execute'
      ? { title: 'Não foi possível confirmar se a operação rodou; atualize para ver o estado atual', retry: 'Atualizar' }
      : { title: 'Sem conexão com o Agent Hub', retry: 'Recarregar prévia' };
  }
  if (err.status === 423) return { title: 'Outra operação está em andamento', retry: 'Recarregar prévia' };
  if (err.code === 'PLAN_NOT_FOUND') return { title: 'A prévia expirou', retry: 'Recarregar prévia' };
  if (phase === 'execute') return null;
  if (err.code === 'EXTERNAL_NEEDS_CONFIRM') return { title: 'Este arquivo fica num repositório', retry: null };
  return { title: 'Não foi possível montar a prévia', retry: null };
}
