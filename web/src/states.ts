import { Ban, CircleDashed, Copy, ExternalLink, Folder, GitFork, Link2, Puzzle, Share2, Unlink, type LucideIcon } from 'lucide-react';
import type { CellState } from './types';

export type StateMeta = { label: string; icon: LucideIcon; hint: string };

/** Label, icon and one-line meaning of each state. The color lives in styles.css (`--st-<state>`). */
export const STATE_META: Record<CellState, StateMeta> = {
  shared: { label: 'Compartilhada', icon: Share2, hint: 'Pasta real em ~/.agents/skills' },
  linked: { label: 'Ligada', icon: Link2, hint: 'Link na pasta do agente apontando para a fonte' },
  own: { label: 'Própria', icon: Folder, hint: 'Pasta real só na pasta do agente' },
  variant: { label: 'Variante', icon: GitFork, hint: 'Mesmo nome de outra cópia, conteúdo diferente' },
  plugin: { label: 'De plugin', icon: Puzzle, hint: 'Vem de um plugin ativo; não se mexe' },
  external: { label: 'Externa', icon: ExternalLink, hint: 'Link para fora das pastas de agentes' },
  broken: { label: 'Quebrada', icon: Unlink, hint: 'Link cujo destino não existe' },
  duplicate: { label: 'Duplicada', icon: Copy, hint: 'O agente enxerga duas cópias com o mesmo nome' },
  disabled: { label: 'Desativada', icon: Ban, hint: 'Desligada na configuração do agente' },
  off: { label: 'Inativa', icon: CircleDashed, hint: 'O agente não enxerga esta skill' },
};

/** Display order: healthy first, problems last, absence at the end. */
export const STATE_ORDER: CellState[] = ['shared', 'linked', 'own', 'variant', 'plugin', 'external', 'duplicate', 'broken', 'disabled', 'off'];
