import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildApp, startServer } from './app.js';
import { createCtx } from './ctx.js';

export const DEFAULT_PORT = 4317;

/** Fails with a short pt-BR message and exit code 1, never a stack trace. */
function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** Is an Agent Hub answering on this port? Asks the token-free ping (R6), on this machine only. */
async function isAgentHub(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(2000) });
    const body: unknown = await res.json();
    return typeof body === 'object' && body !== null && (body as { app?: unknown }).app === 'agent-hub';
  } catch {
    return false;
  }
}

export async function main(): Promise<void> {
  const env = process.env;
  const home = env.NODE_ENV !== 'production' && env.AGENT_HUB_HOME ? resolve(env.AGENT_HUB_HOME) : homedir();
  const port = env.AGENT_HUB_PORT ? Number(env.AGENT_HUB_PORT) : DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`AGENT_HUB_PORT inválida: ${env.AGENT_HUB_PORT}`);

  let ctx;
  try {
    ctx = createCtx(home);
  } catch (e) {
    fail(`Agent Hub: configuração inválida: ${(e as Error).message}`);
  }
  const token = randomBytes(32).toString('base64url');
  const app = await buildApp({ ctx, token, port });

  try {
    await startServer(app, port);
  } catch (e) {
    await app.close().catch(() => {});
    if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      if (await isAgentHub(port)) fail(`Agent Hub já está rodando em http://127.0.0.1:${port}/`);
      fail(`porta ${port} ocupada, use AGENT_HUB_PORT`);
    }
    fail(`Agent Hub não conseguiu abrir a porta ${port}: ${(e as Error).message}`);
  }

  const url = `http://127.0.0.1:${port}/#token=${token}`;
  console.log(`Agent Hub: ${url}`);
  // R7: the only other process the app starts; fixed command, argument generated here
  if (env.AGENT_HUB_NO_OPEN !== '1') execFile('open', [url], () => {});

  const stop = () => {
    app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((e) => fail(`Agent Hub: erro ao iniciar: ${(e as Error)?.message ?? String(e)}`));
}
