import { fileURLToPath } from 'node:url';
import { loadAgentsConfig, type AgentsConfig } from './config.js';

export type Ctx = {
  home: string;
  hubDir: string;
  config: AgentsConfig;
  now: () => Date;
};

const DEFAULT_CONFIG = fileURLToPath(new URL('../agents.config.json', import.meta.url));

export function createCtx(
  home: string,
  opts: { configPath?: string; now?: () => Date } = {},
): Ctx {
  const config = loadAgentsConfig(home, opts.configPath ?? DEFAULT_CONFIG);
  return { home, hubDir: config.hubDir, config, now: opts.now ?? (() => new Date()) };
}
