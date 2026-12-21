import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, backoffDelay, get, hasToken, initToken, onUnauthorized, parseSse, post, resetTokenForTests, subscribe } from '../web/src/api.js';

const TOKEN = 'tok_ABC-123';

function fakeLocation(hash: string) {
  return { hash, pathname: '/', search: '' };
}

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => resetTokenForTests());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('initToken', () => {
  it('reads #token=, keeps it in memory and clears the fragment', () => {
    const replaceState = vi.fn();
    expect(initToken(fakeLocation(`#token=${TOKEN}`), { replaceState })).toBe(TOKEN);
    expect(hasToken()).toBe(true);
    expect(replaceState).toHaveBeenCalledWith(null, '', '/');
  });

  it('without a token in the fragment, has no token and does not touch history', () => {
    const replaceState = vi.fn();
    expect(initToken(fakeLocation(''), { replaceState })).toBeNull();
    expect(hasToken()).toBe(false);
    expect(replaceState).not.toHaveBeenCalled();
  });
});

describe('get / post', () => {
  beforeEach(() => initToken(fakeLocation(`#token=${TOKEN}`), { replaceState: () => {} }));

  it('GET sends the token header and returns the JSON', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, { ok: 1 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await get<{ ok: number }>('/api/inventory')).toEqual({ ok: 1 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/inventory');
    expect((init.headers as Record<string, string>)['x-agent-hub-token']).toBe(TOKEN);
    expect(init.method).toBe('GET');
  });

  it('POST sends JSON with Content-Type application/json, {} when no body is given', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, { id: 'p1' }));
    vi.stubGlobal('fetch', fetchMock);
    await post('/api/journal/x/undo-plan');
    await post('/api/plan', { requests: [1] });
    const [, a] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const [, b] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(a.method).toBe('POST');
    expect((a.headers as Record<string, string>)['content-type']).toBe('application/json');
    expect(a.body).toBe('{}');
    expect(b.body).toBe('{"requests":[1]}');
  });

  it('turns {error, message} into ApiError with status, code and extras', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(409, { error: 'STALE', message: 'mudou', paths: ['/a'] })));
    const err = await post('/api/execute', { planId: 'x' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, code: 'STALE', message: 'mudou', paths: ['/a'] });
  });

  it('a non-JSON failure still becomes an ApiError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('boom', { status: 502 })));
    const err = await get('/api/inventory').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(502);
  });

  it('401 notifies the unauthorized listeners', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(401, { error: 'UNAUTHORIZED', message: 'token ausente ou inválido' })));
    const cb = vi.fn();
    const off = onUnauthorized(cb);
    await get('/api/inventory').catch(() => {});
    off();
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('without a token, does not call fetch and notifies unauthorized', async () => {
    resetTokenForTests();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const cb = vi.fn();
    const off = onUnauthorized(cb);
    const err = await get('/api/inventory').catch((e: unknown) => e);
    off();
    expect(fetchMock).not.toHaveBeenCalled();
    expect((err as ApiError).status).toBe(401);
    expect(cb).toHaveBeenCalled();
  });
});

describe('parseSse', () => {
  it('extracts event names, ignores comments and keeps the incomplete tail', () => {
    const r = parseSse(': conectado\n\nevent: inventory-changed\ndata: {}\n\nevent: other\r\ndata: {}\r\n\r\nevent: part');
    expect(r.events).toEqual(['inventory-changed', 'other']);
    expect(r.rest).toBe('event: part');
  });
});

describe('backoffDelay', () => {
  it('doubles from 1 s up to 15 s', () => {
    expect([0, 1, 2, 3, 4, 5, 10].map(backoffDelay)).toEqual([1000, 2000, 4000, 8000, 15000, 15000, 15000]);
  });
});

describe('subscribe', () => {
  beforeEach(() => initToken(fakeLocation(`#token=${TOKEN}`), { replaceState: () => {} }));

  function streamOf(chunks: string[], keepOpen = false) {
    const enc = new TextEncoder();
    return new ReadableStream<Uint8Array>({
      start(c) {
        for (const ch of chunks) c.enqueue(enc.encode(ch));
        if (!keepOpen) c.close();
      },
    });
  }

  it('reads events from the stream with the token, then reconnects with backoff after it ends', async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(streamOf([': conectado\n\n', 'event: inventory-changed\ndata: {}\n\n'])))
      .mockResolvedValueOnce(new Response(streamOf([': conectado\n\n'], true)));
    vi.stubGlobal('fetch', fetchMock);
    const events: string[] = [];
    const statuses: string[] = [];
    const stop = subscribe(
      (e) => events.push(e),
      (s) => statuses.push(s),
    );
    await vi.advanceTimersByTimeAsync(10);
    expect(events).toEqual(['inventory-changed']);
    expect(statuses).toContain('live');
    expect(statuses.at(-1)).toBe('reconnecting');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/events');
    expect((init.headers as Record<string, string>)['x-agent-hub-token']).toBe(TOKEN);

    await vi.advanceTimersByTimeAsync(980);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(statuses.at(-1)).toBe('live');
    stop();
  });

  it('stops on 401 and notifies unauthorized', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => jsonResponse(401, { error: 'UNAUTHORIZED', message: 'x' }));
    vi.stubGlobal('fetch', fetchMock);
    const cb = vi.fn();
    const off = onUnauthorized(cb);
    const stop = subscribe(() => {});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalled();
    off();
    stop();
  });
});
