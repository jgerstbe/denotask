import { describe, expect, it } from 'vite-plus/test';
import type { AdminConfig } from '../../types/admin';
import { cliCommand, coreWsUrl, testTarget } from './proxyTools';

const config = (functionUrlTemplate: string) => ({ functionUrlTemplate }) as AdminConfig;

describe('coreWsUrl / cliCommand', () => {
  it('derives the core /ws URL from the function URL template', () => {
    expect(coreWsUrl(config('http://{name}.denotask.localhost:4505'))).toBe(
      'ws://denotask.localhost:4505/ws',
    );
    expect(coreWsUrl(config('https://{name}.fn.example.com'))).toBe('wss://fn.example.com/ws');
    expect(coreWsUrl(undefined)).toBeUndefined();
  });

  it('builds the CLI command and omits the default URL', () => {
    expect(cliCommand('app', 'http://localhost:3000', 'ws://denotask.localhost:4505/ws')).toBe(
      'pkgx deno task proxy --target http://localhost:3000 --tab app',
    );
    expect(cliCommand('app', 'http://localhost:3000', 'wss://fn.example.com/ws')).toBe(
      'pkgx deno task proxy --target http://localhost:3000 --tab app --url wss://fn.example.com/ws',
    );
    expect(cliCommand('app', "http://x/a'b")).toBe(
      "pkgx deno task proxy --target 'http://x/a'\\''b' --tab app",
    );
  });
});

describe('testTarget', () => {
  it('reports ok with the readable non-safelisted headers', async () => {
    const calls: RequestInit[] = [];
    const fetch = (async (_: URL, init: RequestInit) => {
      calls.push(init);
      return new Response('x', { headers: { 'content-type': 'text/plain', 'x-a': '1' } });
    }) as unknown as typeof globalThis.fetch;
    expect(await testTarget('http://localhost:3000', { fetch })).toEqual({
      kind: 'ok',
      status: 200,
      headers: ['x-a'],
    });
    expect(calls[1]?.headers).toEqual({ 'x-forwarded-host': 'denotask-proxy-test' });
  });

  it('detects failed requests, failed preflights and redirects', async () => {
    const failing = (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof globalThis.fetch;
    expect(await testTarget('http://x', { fetch: failing })).toEqual({
      kind: 'failed',
      detail: 'Failed to fetch',
    });

    const preflight = (async (_: URL, init: RequestInit) => {
      if (init.headers) throw new TypeError('Failed to fetch');
      return new Response('');
    }) as unknown as typeof globalThis.fetch;
    expect(await testTarget('http://x', { fetch: preflight })).toMatchObject({ kind: 'preflight' });

    const redirect = (async () =>
      ({
        type: 'opaqueredirect',
        status: 0,
        headers: new Headers(),
      }) as Response) as unknown as typeof globalThis.fetch;
    expect(await testTarget('http://x', { fetch: redirect, followRedirects: false })).toEqual({
      kind: 'redirect',
    });
  });
});
