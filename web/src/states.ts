import { Ban, CircleDashed, Copy, ExternalLink, Folder, GitFork, Link2, Puzzle, Share2, Unlink, type LucideIcon } from 'lucide-react';
import type { CellState } from './types';

/** Does the agent use the skill in this state? `attention` states deserve a look whoever uses them. */
export type StateGroup = 'uses' | 'idle' | 'attention';
export type StateMeta = { label: string; icon: LucideIcon; hint: string; detail: string; group: StateGroup };

/** Label, icon, one-line meaning and full explanation of each state. The color lives in styles.css (`--st-<state>`). */
export const STATE_META: Record<CellState, StateMeta> = {
  shared: {
    label: 'Compartilhada',
    icon: Share2,
    hint: 'Pasta real em ~/.agents/skills',
    detail: 'A pasta fica em ~/.agents/skills e o agente lê direto dali. Editar muda a skill para todos os agentes que a usam.',
    group: 'uses',
  },
  linked: {
    label: 'Ligada',
    icon: Link2,
    hint: 'Link na pasta do agente apontando para a fonte',
    detail: 'A pasta do agente tem só um link para a skill compartilhada. Desligar remove o link; a skill continua no lugar.',
    group: 'uses',
  },
  own: {
    label: 'Própria',
    icon: Folder,
    hint: 'Pasta real só na pasta do agente',
    detail: 'A pasta da skill fica dentro da pasta do agente. Editar não afeta os outros agentes.',
    group: 'uses',
  },
  plugin: {
    label: 'De plugin',
    icon: Puzzle,
    hint: 'Vem de um plugin ativo; não se mexe',
    detail: 'Veio com um plugin ativo. O painel não a altera, porque atualizar o plugin desfaria a mudança.',
    group: 'uses',
  },
  external: {
    label: 'Externa',
    icon: ExternalLink,
    hint: 'Link para fora das pastas de agentes',
    detail: 'É um link para uma pasta fora das pastas de agentes, como um projeto seu. Editar muda o projeto original.',
    group: 'uses',
  },
  variant: {
    label: 'Variante',
    icon: GitFork,
    hint: 'Mesmo nome de outra cópia, conteúdo diferente',
    detail: 'Existe outra cópia com o mesmo nome e conteúdo diferente. Mudar uma não muda a outra. Compare as duas no detalhe da skill.',
    group: 'attention',
  },
  broken: {
    label: 'Quebrada',
    icon: Unlink,
    hint: 'Link cujo destino não existe',
    detail: 'O link aponta para uma pasta que não existe mais, então a skill não funciona. A tela Saúde ajuda a remover o link.',
    group: 'attention',
  },
  duplicate: {
    label: 'Duplicada',
    icon: Copy,
    hint: 'O agente enxerga duas cópias com o mesmo nome',
    detail: 'O mesmo agente enxerga duas cópias com este nome, e não fica claro qual delas ele usa. Mantenha só uma.',
    group: 'attention',
  },
  disabled: {
    label: 'Desativada',
    icon: Ban,
    hint: 'Desligada na configuração do agente',
    detail: 'A skill está no lugar, mas foi desligada na configuração do agente. Só o Codex tem este estado.',
    group: 'idle',
  },
  off: {
    label: 'Inativa',
    icon: CircleDashed,
    hint: 'O agente não enxerga esta skill',
    detail: 'O agente não tem cópia nem link desta skill. Se ela for compartilhada, você pode ligá-la pela tabela.',
    group: 'idle',
  },
};

/** Display order: healthy first, problems last, absence at the end. */
export const STATE_ORDER: CellState[] = ['shared', 'linked', 'own', 'variant', 'plugin', 'external', 'duplicate', 'broken', 'disabled', 'off'];

export const STATE_GROUPS: { id: StateGroup; title: string }[] = [
  { id: 'uses', title: 'O agente usa a skill' },
  { id: 'attention', title: 'Pede atenção' },
  { id: 'idle', title: 'O agente não usa a skill' },
];
