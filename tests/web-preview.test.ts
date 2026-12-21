import { describe, expect, it } from 'vitest';
import type { Step } from '../server/ops/types.js';
import { describeRequest, errorCopy, groupSteps, tildePath, verifyLines, withConfirmExternal } from '../web/src/preview.js';

const H = '/Users/ana';

describe('tildePath', () => {
  it('replaces the home with ~, only on a whole path segment', () => {
    expect(tildePath(`${H}/.claude/skills/x`, H)).toBe('~/.claude/skills/x');
    expect(tildePath(H, H)).toBe('~');
    expect(tildePath(`${H}/`, H)).toBe('~/');
    expect(tildePath('/Users/anabel/x', H)).toBe('/Users/anabel/x');
    expect(tildePath('/opt/x', H)).toBe('/opt/x');
    expect(tildePath('../../.agents/skills/x', H)).toBe('../../.agents/skills/x');
  });
  it('a home given with a trailing slash works the same', () => {
    expect(tildePath(`${H}/.codex/config.toml`, `${H}/`)).toBe('~/.codex/config.toml');
  });
  it('unknown home leaves the path as is', () => {
    expect(tildePath(`${H}/x`, null)).toBe(`${H}/x`);
    expect(tildePath(`${H}/x`, '')).toBe(`${H}/x`);
  });
});

describe('groupSteps', () => {
  it('groups in the fixed order with counts, keeping order inside a group', () => {
    const steps: Step[] = [
      { kind: 'trash', path: '/t1' },
      { kind: 'unlink', link: '/l1' },
      { kind: 'writeFile', path: '/c', content: 'x' },
      { kind: 'symlink', link: '/s', target: '/t' },
      { kind: 'unlink', link: '/l2' },
      { kind: 'mkdir', path: '/d' },
      { kind: 'move', from: '/a', to: '/b' },
      { kind: 'copyDir', from: '/a', to: '/c2' },
      { kind: 'rmdir', path: '/r' },
      { kind: 'restoreTrash', entryId: 'e1' },
    ];
    const g = groupSteps(steps);
    expect(g.map((x) => [x.label, x.steps.length])).toEqual([
      ['Criar', 1],
      ['Ligar', 1],
      ['Desligar', 2],
      ['Mover', 1],
      ['Copiar', 1],
      ['Gravar arquivo', 1],
      ['Enviar para a Lixeira', 1],
      ['Restaurar da Lixeira', 1],
      ['Remover pasta vazia', 1],
    ]);
    expect(g[2]!.steps).toEqual([steps[1], steps[4]]);
  });
  it('only groups that have steps', () => {
    expect(groupSteps([{ kind: 'unlink', link: '/l' }]).map((g) => g.label)).toEqual(['Desligar']);
    expect(groupSteps([])).toEqual([]);
  });
});

describe('describeRequest (the label of a suggestion button)', () => {
  const names = { claude: 'Claude Code' };
  it('names the action', () => {
    expect(describeRequest({ op: 'activate', skill: 'x', agent: 'claude' }, names)).toBe('Ativar x no Claude Code');
    expect(describeRequest({ op: 'deactivate', skill: 'x', agent: 'codex' }, names)).toBe('Desativar x no codex');
    expect(describeRequest({ op: 'promote', copyId: 'abc' }, names)).toBe('Promover para compartilhada');
    expect(describeRequest({ op: 'makeOwn', skill: 'x', agent: 'claude' }, names)).toBe('Tornar x própria do Claude Code');
    expect(describeRequest({ op: 'rename', copyId: 'a', newName: 'y' }, names)).toBe('Renomear para y');
  });
});

describe('withConfirmExternal', () => {
  it('marks every editFile request, leaves the rest', () => {
    const out = withConfirmExternal([
      { op: 'editFile', copyId: 'a', relPath: 'SKILL.md', content: 'c', baseHash: 'h' },
      { op: 'activate', skill: 'x', agent: 'claude' },
    ]);
    expect(out).toEqual([
      { op: 'editFile', copyId: 'a', relPath: 'SKILL.md', content: 'c', baseHash: 'h', confirmExternal: true },
      { op: 'activate', skill: 'x', agent: 'claude' },
    ]);
  });
});

describe('verifyLines', () => {
  const md = `${H}/.agents/skills/ui-review/SKILL.md`;
  it('ok, still visible, not visible and not verifiable', () => {
    expect(verifyLines({ [md]: 'ok' }, [{ skillMd: md, expectVisible: false }])).toEqual([{ tone: 'ok', text: 'ui-review: Codex confirmou' }]);
    expect(verifyLines({ [md]: 'mismatch' }, [{ skillMd: md, expectVisible: false }])).toEqual([
      { tone: 'warn', text: 'ui-review: Codex ainda vê a skill' },
    ]);
    expect(verifyLines({ [md]: 'mismatch' }, [{ skillMd: md, expectVisible: true }])).toEqual([
      { tone: 'warn', text: 'ui-review: Codex ainda não vê a skill' },
    ]);
    expect(verifyLines({ [md]: 'unavailable' }, undefined)).toEqual([{ tone: 'muted', text: 'ui-review: não foi possível verificar' }]);
  });
  it('no verify, no lines', () => {
    expect(verifyLines(undefined, undefined)).toEqual([]);
  });
});

describe('errorCopy', () => {
  const e = (status: number, code: string) => ({ status, code });
  it('stale disk: reload the preview', () => {
    expect(errorCopy(e(409, 'STALE'), 'plan')).toEqual({ title: 'Algo mudou no disco — recarregue', retry: 'Recarregar prévia' });
    expect(errorCopy(e(409, 'STALE'), 'execute')).toEqual({ title: 'Algo mudou no disco — recarregue', retry: 'Recarregar prévia' });
  });
  it('undo diverged: its own copy, no retry', () => {
    const want = { title: 'Não dá para desfazer: os arquivos mudaram depois da operação', retry: null };
    expect(errorCopy(e(409, 'UNDO_DIVERGED'), 'plan')).toEqual(want);
    expect(errorCopy(e(409, 'UNDO_DIVERGED'), 'execute')).toEqual(want);
  });
  it('network error during execute: outcome unknown, offer Atualizar', () => {
    expect(errorCopy(e(0, 'NETWORK'), 'execute')).toEqual({
      title: 'Não foi possível confirmar se a operação rodou; atualize para ver o estado atual',
      retry: 'Atualizar',
    });
    expect(errorCopy(e(0, 'NETWORK'), 'plan')).toEqual({ title: 'Sem conexão com o Agent Hub', retry: 'Recarregar prévia' });
  });
  it('busy, expired plan, external confirmation and plan refusals', () => {
    expect(errorCopy(e(423, 'BUSY'), 'execute')).toEqual({ title: 'Outra operação está em andamento', retry: 'Recarregar prévia' });
    expect(errorCopy(e(404, 'PLAN_NOT_FOUND'), 'execute')).toEqual({ title: 'A prévia expirou', retry: 'Recarregar prévia' });
    expect(errorCopy(e(422, 'EXTERNAL_NEEDS_CONFIRM'), 'plan')).toEqual({ title: 'Este arquivo fica num repositório', retry: null });
    expect(errorCopy(e(422, 'NOT_SHARED'), 'plan')).toEqual({ title: 'Não foi possível montar a prévia', retry: null });
  });
  it('an execute failure that ran and rolled back is not kept in the dialog (null: toast it)', () => {
    expect(errorCopy(e(422, 'STEP_FAILED'), 'execute')).toBeNull();
    expect(errorCopy(e(500, 'INTERNAL'), 'execute')).toBeNull();
  });
});
