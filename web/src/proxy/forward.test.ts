import { describe, expect, it } from 'vite-plus/test';
import { base64ToBytes, bytesToBase64 } from '../lib/body';
import type { WireRequest } from '../runtime/worker/denotaskShim';
import {
  consoleLine,
  corsHeaderExample,
  forward,
  forwardHeaders,
  isTextType,
  targetUrl,
  toTabResponse,
} from './forward';

const wire = (patch: Partial<WireRequest> = {}): WireRequest => ({
  url: 'http://app.denotask.localhost:4505/api/items?x=1',
  method: 'GET',
  headers: { host: 'app.denotask.localhost:4505', accept: '*/*' },
  ...patch,
});

describe('targetUrl', () => {
  it('appends path and query to the target base', () => {
    const incoming = new URL('http://a.example/api/items?x=1');
    expect(targetUrl('http://localhost:3000', incoming).href).toBe(
      'http://localhost:3000/api/items?x=1',
    );
    expect(targetUrl('http://localhost:3000/base/', incoming).href).toBe(
      'http://localhost:3000/base/api/items?x=1',
    );
  });
});

describe('forwardHeaders', () => {
  it('drops hop-by-hop and browser-forbidden headers and adds x-forwarded-*', () => {
    const request = wire({
      headers: {
        Host: 'app.denotask.localhost:4505',
        Connection: 'keep-alive, x-private',
        'x-private': 'secret',
        'keep-alive': 'timeout=5',
        'content-length': '3',
        'accept-encoding': 'gzip',
        'proxy-authorization': 'x',
        cookie: 'a=1',
        origin: 'http://elsewhere',
        referer: 'http://elsewhere/',
        'sec-fetch-mode': 'cors',
        'Content-Type': 'application/json',
        authorization: 'Bearer t',
      },
    });
    const { headers, dropped } = forwardHeaders(request, new URL(request.url));
    expect(headers).toEqual({
      'content-type': 'application/json',
      authorization: 'Bearer t',
      'x-forwarded-host': 'app.denotask.localhost:4505',
      'x-forwarded-proto': 'http',
    });
    expect(dropped).toEqual(['cookie', 'origin', 'referer', 'sec-fetch-mode']);
  });

  it('keeps existing x-forwarded-* and applies overrides', () => {
    const request = wire({
      headers: { 'x-forwarded-host': 'public.example', 'x-forwarded-proto': 'https', a: '1' },
    });
    const { headers } = forwardHeaders(request, new URL(request.url), {
      A: '',
      'X-Api-Key': 'k',
      host: 'ignored',
    });
    expect(headers).toEqual({
      'x-forwarded-host': 'public.example',
      'x-forwarded-proto': 'https',
      'x-api-key': 'k',
    });
  });
});

describe('toTabResponse', () => {
  it('returns text bodies as text and keeps headers', async () => {
    const response = new Response('{"ok":true}', {
      status: 201,
      headers: {
        'content-type': 'application/json',
        'x-custom': 'yes',
        'content-length': '11',
        'content-encoding': 'gzip',
      },
    });
    expect(await toTabResponse(response)).toEqual({
      status: 201,
      mime: 'application/json',
      headers: { 'content-type': 'application/json', 'x-custom': 'yes' },
      payload: '{"ok":true}',
    });
  });

  it('returns binary and invalid UTF-8 bodies as base64', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 255]);
    const binary = await toTabResponse(
      new Response(png, { headers: { 'content-type': 'image/png' } }),
    );
    expect(binary).toMatchObject({ encoding: 'base64', mime: 'image/png' });
    expect(base64ToBytes(binary.payload as string)).toEqual(png);

    const broken = await toTabResponse(
      new Response(new Uint8Array([0xff, 0xfe]), { headers: { 'content-type': 'text/plain' } }),
    );
    expect(broken).toMatchObject({
      encoding: 'base64',
      payload: bytesToBase64(new Uint8Array([0xff, 0xfe])),
    });
  });

  it('answers an empty body without payload', async () => {
    const result = await toTabResponse(new Response(null, { status: 204 }));
    expect(result).toEqual({ status: 204, headers: {} });
  });
});

describe('isTextType', () => {
  it('matches the server list', () => {
    expect(isTextType('text/html; charset=utf-8')).toBe(true);
    expect(isTextType('application/problem+json')).toBe(true);
    expect(isTextType('application/x-ndjson')).toBe(true);
    expect(isTextType('image/svg+xml')).toBe(true);
    expect(isTextType('image/png')).toBe(false);
    expect(isTextType(null)).toBe(false);
  });
});

describe('forward', () => {
  it('sends method, headers and exact body bytes in cors mode without credentials', async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const fetch = (async (url: URL, init: RequestInit) => {
      seen = { url: String(url), init };
      return new Response('done', { headers: { 'content-type': 'text/plain' } });
    }) as unknown as typeof globalThis.fetch;
    const body = new Uint8Array([1, 2, 3, 250]);
    const result = await forward(
      'http://localhost:3000',
      wire({ method: 'post', bodyBase64: bytesToBase64(body) }),
      { fetch },
    );
    expect(seen?.url).toBe('http://localhost:3000/api/items?x=1');
    expect(seen?.init).toMatchObject({
      method: 'POST',
      redirect: 'follow',
      credentials: 'omit',
      mode: 'cors',
    });
    expect(seen?.init.body).toEqual(body);
    expect(result.failure).toBeUndefined();
    expect(result.response).toMatchObject({ status: 200, payload: 'done' });
  });

  it('never sends a body with GET', async () => {
    let init: RequestInit | undefined;
    const fetch = (async (_: URL, i: RequestInit) => {
      init = i;
      return new Response('');
    }) as unknown as typeof globalThis.fetch;
    await forward('http://localhost:3000', wire({ bodyBase64: 'AQI=' }), { fetch });
    expect(init?.body).toBeUndefined();
  });

  it('answers a network/CORS error with 502 and a CORS hint', async () => {
    const fetch = (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof globalThis.fetch;
    const result = await forward('http://localhost:3000/', wire(), {
      fetch,
      origin: 'http://127.0.0.1:4506',
    });
    expect(result.failure).toBe('network');
    expect(result.response.status).toBe(502);
    expect(result.response.payload).toContain(
      'Proxy target http://localhost:3000 failed: Failed to fetch',
    );
    expect(result.response.payload).toContain('http://127.0.0.1:4506');
  });

  it('maps an opaque redirect to 502 and uses manual redirects when asked', async () => {
    let init: RequestInit | undefined;
    const fetch = (async (_: URL, i: RequestInit) => {
      init = i;
      return { type: 'opaqueredirect', status: 0, headers: new Headers() } as Response;
    }) as unknown as typeof globalThis.fetch;
    const result = await forward('http://localhost:3000', wire(), {
      fetch,
      followRedirects: false,
    });
    expect(init?.redirect).toBe('manual');
    expect(result.failure).toBe('redirect');
    expect(result.response.status).toBe(502);
  });

  it('reports the final URL of a followed redirect', async () => {
    const fetch = (async () => {
      const response = new Response('login');
      Object.defineProperty(response, 'redirected', { value: true });
      Object.defineProperty(response, 'url', { value: 'http://localhost:3000/login' });
      return response;
    }) as unknown as typeof globalThis.fetch;
    const result = await forward('http://localhost:3000', wire(), { fetch });
    expect(result.redirectedTo).toBe('http://localhost:3000/login');
  });

  it('answers a timeout with 504', async () => {
    const fetch = ((_: URL, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      })) as unknown as typeof globalThis.fetch;
    const result = await forward('http://localhost:3000', wire(), { fetch, timeoutMs: 10 });
    expect(result.failure).toBe('timeout');
    expect(result.response.status).toBe(504);
  });

  it('refuses methods fetch cannot send', async () => {
    const result = await forward('http://localhost:3000', wire({ method: 'TRACE' }));
    expect(result.response.status).toBe(501);
  });
});

describe('consoleLine', () => {
  it('uses the CLI format and levels', () => {
    expect(consoleLine(wire(), 200, 12)).toEqual({
      level: 'info',
      line: 'GET /api/items?x=1 -> 200 (12 ms)',
    });
    expect(consoleLine(wire(), 404, 1).level).toBe('warn');
    expect(consoleLine(wire(), 502, 1).level).toBe('error');
    expect(consoleLine(wire(), 200, 3, 'http://t/login').line).toBe(
      'GET /api/items?x=1 -> 200 (3 ms, redirected to http://t/login)',
    );
  });

  it('builds the CORS header example for an origin', () => {
    expect(corsHeaderExample('http://127.0.0.1:4506')).toContain(
      'Access-Control-Allow-Origin: http://127.0.0.1:4506',
    );
    expect(corsHeaderExample('x')).toContain('Access-Control-Allow-Private-Network: true');
  });
});
