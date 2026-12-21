/**
 * The only door to the server. The token comes in the URL fragment (#token=…) at first load, lives only in
 * this module's memory and is sent as `x-agent-hub-token` on every call. It is never stored anywhere.
 */

export const TOKEN_HEADER = 'x-agent-hub-token';

let token: string | null = null;
const unauthorizedListeners = new Set<() => void>();

/** An error answered by the server ({error, message, ...}) or a network failure (status 0). */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly suggest?: unknown;
  readonly paths?: string[];

  constructor(status: number, code: string, message: string, extra: { suggest?: unknown; paths?: string[] } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    if (extra.suggest !== undefined) this.suggest = extra.suggest;
    if (extra.paths !== undefined) this.paths = extra.paths;
  }
}

type LocationLike = { hash: string; pathname: string; search: string };
type HistoryLike = { replaceState(data: unknown, unused: string, url?: string): void };

/** Reads `#token=` once, keeps it in memory and removes the fragment from the address bar. */
export function initToken(loc: LocationLike = window.location, hist: HistoryLike = window.history): string | null {
  const m = /(?:^#|&)token=([^&]+)/.exec(loc.hash);
  if (m) {
    token = decodeURIComponent(m[1]!);
    hist.replaceState(null, '', loc.pathname + loc.search);
  }
  return token;
}

export const hasToken = (): boolean => token !== null;

/** Only for tests. */
export function resetTokenForTests(): void {
  token = null;
}

/** Called when the server refuses the token (401) or there is none: the page shows the "open the link" screen. */
export function onUnauthorized(cb: () => void): () => void {
  unauthorizedListeners.add(cb);
  return () => unauthorizedListeners.delete(cb);
}

function notifyUnauthorized(): void {
  for (const cb of [...unauthorizedListeners]) cb();
}

const NO_TOKEN = 'Abra o Agent Hub pelo link impresso no terminal.';

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  if (token === null) {
    notifyUnauthorized();
    throw new ApiError(401, 'UNAUTHORIZED', NO_TOKEN);
  }
  const headers: Record<string, string> = { [TOKEN_HEADER]: token, accept: 'application/json' };
  const init: RequestInit = { method, headers, cache: 'no-store' };
  if (method === 'POST') {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body ?? {});
  }
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError(0, 'NETWORK', 'Sem conexão com o Agent Hub. Ele ainda está rodando no terminal?');
  }
  const text = await res.text();
  let data: unknown = undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  if (!res.ok) {
    if (res.status === 401) notifyUnauthorized();
    const b = (typeof data === 'object' && data !== null ? data : {}) as { error?: unknown; message?: unknown; suggest?: unknown; paths?: unknown };
    const code = typeof b.error === 'string' ? b.error : `HTTP_${res.status}`;
    const message = typeof b.message === 'string' ? b.message : `O servidor respondeu ${res.status}.`;
    const extra: { suggest?: unknown; paths?: string[] } = {};
    if (b.suggest !== undefined) extra.suggest = b.suggest;
    if (Array.isArray(b.paths)) extra.paths = b.paths as string[];
    throw new ApiError(res.status, code, message, extra);
  }
  return data as T;
}

export const get = <T>(path: string): Promise<T> => request<T>('GET', path);
/** Every POST carries a JSON body: `{}` when none is given (the server refuses a POST without JSON). */
export const post = <T>(path: string, body: unknown = {}): Promise<T> => request<T>('POST', path, body);

// ---------- live events ----------

/** Splits a text/event-stream buffer into event names; `rest` is the incomplete tail to keep. */
export function parseSse(buffer: string): { events: string[]; rest: string } {
  const normalized = buffer.replace(/\r\n?/g, '\n');
  const blocks = normalized.split('\n\n');
  const rest = blocks.pop() ?? '';
  const events: string[] = [];
  for (const block of blocks) {
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) events.push(line.slice(6).trim());
    }
  }
  return { events, rest };
}

export const BACKOFF_MIN_MS = 1000;
export const BACKOFF_MAX_MS = 15_000;

/** 1 s, 2 s, 4 s, 8 s, then 15 s. */
export function backoffDelay(attempt: number): number {
  return Math.min(BACKOFF_MIN_MS * 2 ** attempt, BACKOFF_MAX_MS);
}

export type LiveStatus = 'connecting' | 'live' | 'reconnecting' | 'stopped';

/**
 * Reads /api/events with fetch streaming (EventSource cannot send the token header).
 * Reconnects with backoff when the stream ends or fails; stops for good on 401. Returns the unsubscribe.
 */
export function subscribe(onEvent: (event: string) => void, onStatus: (s: LiveStatus) => void = () => {}): () => void {
  let stopped = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let controller: AbortController | null = null;

  const retry = () => {
    if (stopped) return;
    onStatus('reconnecting');
    timer = setTimeout(connect, backoffDelay(attempt));
    attempt += 1;
  };

  async function connect(): Promise<void> {
    timer = null;
    if (stopped) return;
    if (token === null) {
      stopped = true;
      onStatus('stopped');
      notifyUnauthorized();
      return;
    }
    controller = new AbortController();
    try {
      const res = await fetch('/api/events', {
        headers: { [TOKEN_HEADER]: token, accept: 'text/event-stream' },
        cache: 'no-store',
        signal: controller.signal,
      });
      if (res.status === 401) {
        stopped = true;
        onStatus('stopped');
        notifyUnauthorized();
        return;
      }
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      attempt = 0;
      onStatus('live');
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parsed = parseSse(buffer);
        buffer = parsed.rest;
        for (const e of parsed.events) if (!stopped) onEvent(e);
      }
    } catch {
      // network failure or abort: retry below unless stopped
    }
    retry();
  }

  onStatus('connecting');
  void connect();

  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    controller?.abort();
  };
}
