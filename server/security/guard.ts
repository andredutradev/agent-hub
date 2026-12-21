import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

export const TOKEN_HEADER = 'x-agent-hub-token';

export const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/** Routes reachable without the token (R6). Host/Origin checks still apply to them. */
const PUBLIC_API = new Set(['/api/ping']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Headers of every response (the event stream writes them itself: it bypasses onSend). */
export function securityHeaders(api: boolean): Record<string, string> {
  const h: Record<string, string> = {
    'content-security-policy': CSP,
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  };
  if (api) h['cache-control'] = 'no-store';
  return h;
}

/** Constant-time compare; a different length is refused before comparing. */
export function tokenMatches(expected: Buffer, got: unknown): boolean {
  if (typeof got !== 'string') return false;
  const b = Buffer.from(got, 'utf8');
  return b.length === expected.length && timingSafeEqual(b, expected);
}

const pathOf = (url: string) => url.split('?')[0]!;

export function isApi(req: FastifyRequest): boolean {
  return pathOf(req.url).toLowerCase().startsWith('/api') || (req.routeOptions.url ?? '').startsWith('/api');
}

function deny(reply: FastifyReply, status: number, error: string, message: string): FastifyReply {
  return reply.code(status).send({ error, message });
}

/**
 * The only network surface of the app: answers only to its own Host (no DNS rebinding), only to its own page
 * (Origin / Sec-Fetch-Site: no other site in the browser can drive it), only with the token on /api, never CORS.
 */
export function registerGuard(app: FastifyInstance, o: { token: string; port: number }): void {
  const expected = Buffer.from(o.token, 'utf8');
  const hosts = new Set([`127.0.0.1:${o.port}`, `localhost:${o.port}`]);
  const origins = new Set([...hosts].map((h) => `http://${h}`));

  app.addHook('onRequest', async (req, reply) => {
    const host = (req.headers.host ?? '').toLowerCase();
    if (!hosts.has(host)) return deny(reply, 403, 'FORBIDDEN_HOST', 'endereço não permitido');

    const origin = req.headers.origin;
    if (origin !== undefined && !origins.has(origin.toLowerCase())) {
      return deny(reply, 403, 'FORBIDDEN_ORIGIN', 'origem não permitida');
    }
    const site = req.headers['sec-fetch-site'];
    const api = isApi(req);
    if (api && (site === 'cross-site' || site === 'same-site')) {
      return deny(reply, 403, 'FORBIDDEN_ORIGIN', 'origem não permitida');
    }
    // a state change without Origin only from a non-browser client (no Sec-Fetch-Site) or the page itself
    if (!SAFE_METHODS.has(req.method) && origin === undefined && site !== undefined && site !== 'same-origin') {
      return deny(reply, 403, 'FORBIDDEN_ORIGIN', 'origem não permitida');
    }
    if (!api) return;

    if (!PUBLIC_API.has(pathOf(req.url)) && !tokenMatches(expected, req.headers[TOKEN_HEADER])) {
      return deny(reply, 401, 'UNAUTHORIZED', 'token ausente ou inválido');
    }
    if (!SAFE_METHODS.has(req.method)) {
      const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      if (type !== 'application/json') {
        return deny(reply, 415, 'UNSUPPORTED_MEDIA_TYPE', 'envie Content-Type: application/json');
      }
    }
  });

  app.addHook('onSend', async (req, reply, payload) => {
    reply.removeHeader('access-control-allow-origin');
    reply.removeHeader('access-control-allow-credentials');
    reply.headers(securityHeaders(isApi(req)));
    return payload;
  });
}
