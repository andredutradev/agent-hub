import { Asterisk, Bot, Box, Orbit, SquareTerminal, type LucideIcon } from 'lucide-react';

/** Identity of an agent in the interface: its own color and icon. */
export type AgentIdentity = { color: string; icon: LucideIcon; known: boolean };

const KNOWN: Record<string, { color: string; icon: LucideIcon }> = {
  claude: { color: '#d97757', icon: Asterisk },
  codex: { color: '#10a37f', icon: SquareTerminal },
  antigravity: { color: '#4285f4', icon: Orbit },
  copilot: { color: '#8957e5', icon: Bot },
};

/** Neutral gray of the palette, used for agents this file does not know. */
export const FALLBACK_COLOR = '#8a8f98';

/**
 * Known agents get their own color and icon; any other id (added in agents.config.json) gets a neutral box
 * and, when given, the color the server reports for it.
 */
export function agentIdentity(id: string, serverColor?: string): AgentIdentity {
  const k = KNOWN[id];
  if (k) return { ...k, known: true };
  const color = serverColor && /^#[0-9a-f]{6}$/i.test(serverColor) ? serverColor : FALLBACK_COLOR;
  return { color, icon: Box, known: false };
}
