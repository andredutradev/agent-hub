/** `npm run dev:fake`: runs the panel on a throwaway fake home (never the real one). Ctrl+C removes it. */
import { rmSync } from 'node:fs';
import { buildE2eHome } from './e2eHome.js';

const { home } = await buildE2eHome();
console.log(`Home falsa: ${home}`);
process.env.AGENT_HUB_HOME = home;
process.env.AGENT_HUB_NO_OPEN ??= '1';
process.env.NODE_ENV = 'development';
process.once('exit', () => rmSync(home, { recursive: true, force: true }));
const { main } = await import('../../server/index.js');
await main();
