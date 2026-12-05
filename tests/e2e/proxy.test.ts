import { assert, assertEquals, assertMatch, assertStringIncludes } from '@std/assert';
import {
  connectLogs,
  createTaskFixtures,
  FUNCTIONS_SUBDOMAIN,
  startProxy,
  startServer,
  waitFor,
} from './helpers.ts';
import type { LogConsoleEvent } from '../../types.ts';

// PNG signature plus bytes that are not valid UTF-8.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 254, 255, 0xc3]);
const BINARY = new Uint8Array([0, 1, 2, 127, 128, 254, 255, 0xc3, 0x28]);

/** The local HTTP server the proxy forwards to. */
function startTarget() {
  return Deno.serve({ hostname: '127.0.0.1', port: 0, onListen: () => {} }, async (request) => {
    const url = new URL(request.url);
    switch (url.pathname) {
      case '/text':
        return new Response(`hello ${url.searchParams.get('name')} ü`, {
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        });
      case '/json':
        return Response.json({ ok: true, list: [1, 2] }, { status: 201 });
      case '/image.png':
        return new Response(PNG, {
          headers: {
            'content-type': 'image/png',
            'x-custom': 'yes',
            'cache-control': 'max-age=60',
          },
        });
      case '/redirect':
        return new Response(null, { status: 302, headers: { location: '/text?name=moved' } });
      case '/cookies': {
        const headers = new Headers({ 'content-type': 'text/plain' });
        headers.append('set-cookie', 'a=1; Path=/');
        headers.append('set-cookie', 'b=2; HttpOnly');
        return new Response('cookies', { headers });
      }
      case '/empty':
        return new Response(null, { status: 204, headers: { 'x-empty': '1' } });
      case '/missing':
        return new Response('nope', { status: 404, headers: { 'content-type': 'text/plain' } });
      case '/mirror':
        // Sends the raw request body back with its content type.
        return new Response(await request.arrayBuffer(), {
          headers: {
            'content-type': request.headers.get('content-type') ?? 'application/octet-stream',
          },
        });
      case '/slow':
        await new Promise((r) => setTimeout(r, Number(url.searchParams.get('ms'))));
        return new Response(url.searchParams.get('i'));
      default:
        return Response.json({
          method: request.method,
          path: url.pathname,
          search: url.search,
          headers: Object.fromEntries(request.headers),
          body: request.body ? await request.text() : null,
        });
    }
  });
}

Deno.test({
  name: 'e2e: tab proxy (client/proxy.ts)',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const taskDir = await createTaskFixtures();
    const server = await startServer(taskDir);
    const target = startTarget();
    const targetUrl = `http://127.0.0.1:${target.addr.port}`;
    const logs = await connectLogs(server);
    const proxy = await startProxy(server, { tab: 'app', target: targetUrl });
    const app = (path: string, init?: RequestInit) =>
      fetch(server.url(`app.${FUNCTIONS_SUBDOMAIN}`, path), {
        redirect: 'manual',
        signal: AbortSignal.timeout(15000),
        ...init,
      });

    try {
      await t.step('forwards method, path, query and headers', async () => {
        const response = await app('/some/path?a=1&b=two', {
          method: 'PATCH',
          headers: { 'x-test': 'yes', 'content-type': 'text/plain' },
          body: 'patched',
        });
        assertEquals(response.status, 200);
        const echo = await response.json();
        assertEquals(echo.method, 'PATCH');
        assertEquals(echo.path, '/some/path');
        assertEquals(echo.search, '?a=1&b=two');
        assertEquals(echo.body, 'patched');
        assertEquals(echo.headers['x-test'], 'yes');
        // host is the target's; the original one is kept in x-forwarded-host.
        assertEquals(echo.headers['host'], `127.0.0.1:${target.addr.port}`);
        assertEquals(
          echo.headers['x-forwarded-host'],
          `app.${FUNCTIONS_SUBDOMAIN}.localhost:${server.port}`,
        );
        assertEquals(echo.headers['x-forwarded-proto'], 'http');
      });

      await t.step('text responses keep status, content type and UTF-8', async () => {
        const response = await app('/text?name=deno');
        assertEquals(response.status, 200);
        assertEquals(response.headers.get('content-type'), 'text/plain; charset=utf-8');
        assertEquals(await response.text(), 'hello deno ü');
      });

      await t.step('JSON responses keep their status', async () => {
        const response = await app('/json');
        assertEquals(response.status, 201);
        assertEquals(response.headers.get('content-type'), 'application/json');
        assertEquals(await response.json(), { ok: true, list: [1, 2] });
      });

      await t.step('binary responses keep their bytes and headers', async () => {
        const response = await app('/image.png');
        assertEquals(response.status, 200);
        assertEquals(response.headers.get('content-type'), 'image/png');
        assertEquals(response.headers.get('x-custom'), 'yes');
        assertEquals(response.headers.get('cache-control'), 'max-age=60');
        assertEquals(new Uint8Array(await response.arrayBuffer()), PNG);
      });

      await t.step('redirects pass through', async () => {
        const response = await app('/redirect');
        assertEquals(response.status, 302);
        assertEquals(response.headers.get('location'), '/text?name=moved');
        // No body and no content type from the target, so none is added.
        assertEquals(response.headers.get('content-type'), null);
        assertEquals(await response.text(), '');
      });

      await t.step('multiple set-cookie headers are all kept', async () => {
        const response = await app('/cookies');
        assertEquals(response.status, 200);
        assertEquals(response.headers.getSetCookie(), ['a=1; Path=/', 'b=2; HttpOnly']);
        assertEquals(await response.text(), 'cookies');
      });

      await t.step('empty and error responses pass through', async () => {
        const empty = await app('/empty');
        assertEquals(empty.status, 204);
        assertEquals(empty.headers.get('x-empty'), '1');
        assertEquals(empty.headers.get('content-type'), null);
        assertEquals(await empty.text(), '');
        const missing = await app('/missing');
        assertEquals(missing.status, 404);
        assertEquals(await missing.text(), 'nope');
      });

      await t.step('binary request bodies round trip', async () => {
        const response = await app('/mirror', {
          method: 'POST',
          headers: { 'content-type': 'application/octet-stream' },
          body: BINARY,
        });
        assertEquals(response.status, 200);
        assertEquals(response.headers.get('content-type'), 'application/octet-stream');
        assertEquals(new Uint8Array(await response.arrayBuffer()), BINARY);
      });

      await t.step('concurrent requests are answered independently', async () => {
        // Later requests finish first, so answers must be matched by request id.
        const results = await Promise.all(
          Array.from({ length: 20 }, async (_, i) => {
            const response = await app(`/slow?i=${i}&ms=${(20 - i) * 10}`);
            return await response.text();
          }),
        );
        assertEquals(results, Array.from({ length: 20 }, (_, i) => String(i)));
      });

      await t.step('each request is logged locally and in /logs', async () => {
        assert(proxy.logs.some((l) => /^GET \/text\?name=deno -> 200 \(\d+ ms\)$/.test(l)));
        await waitFor(() =>
          logs.events.some((e) =>
            e.type === 'console' && e.target.kind === 'tab' && e.target.name === 'app' &&
            e.args[0]?.startsWith('GET /image.png -> 200')
          )
        );
        const event = logs.events.find((e) =>
          e.type === 'console' && e.args[0]?.startsWith('GET /missing -> 404')
        ) as LogConsoleEvent;
        assertEquals(event.level, 'warn');
        assert(event.traceId, 'console line carries the request id');
        assert(logs.events.some((e) => e.type === 'request' && e.traceId === event.traceId));
      });

      await t.step('an unreachable target answers 502', async () => {
        const listener = Deno.listen({ hostname: '127.0.0.1', port: 0 });
        const deadPort = (listener.addr as Deno.NetAddr).port;
        listener.close();
        const dead = await startProxy(server, {
          tab: 'dead',
          target: `http://127.0.0.1:${deadPort}`,
        });
        try {
          const response = await fetch(server.url(`dead.${FUNCTIONS_SUBDOMAIN}`, '/x'));
          assertEquals(response.status, 502);
          assertStringIncludes(await response.text(), 'Proxy target');
        } finally {
          assertEquals((await dead.stop()).code, 0);
        }
      });

      await t.step('a rejected registration exits with 1 and the reason', async () => {
        // `echo` is a task folder, so the name is taken.
        const rejected = await startProxy(server, {
          tab: 'echo',
          target: targetUrl,
          expectExit: true,
        });
        assertEquals((await rejected.status).code, 1);
        assertMatch(rejected.logs.join('\n'), /Registration rejected: .*task with this name/);
      });

      await t.step('Ctrl+C closes cleanly and frees the tab', async () => {
        assertEquals((await proxy.stop('SIGINT')).code, 0);
        await waitFor(() =>
          server.logs.some((l) =>
            l.includes('as handler for tab app') &&
            l.includes('Removed client')
          )
        );
        const response = await app('/text');
        assertEquals(response.status, 404);
        await response.body?.cancel();
      });
    } finally {
      await proxy.stop();
      await logs.close();
      await target.shutdown();
      await server.stop();
      await Deno.remove(taskDir, { recursive: true });
    }
  },
});

Deno.test({
  name: 'e2e: tab proxy reconnects after a server restart',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const taskDir = await createTaskFixtures();
    let server = await startServer(taskDir);
    const target = startTarget();
    const proxy = await startProxy(server, {
      tab: 'app',
      target: `http://127.0.0.1:${target.addr.port}`,
    });
    try {
      await server.stop();
      await waitFor(() => proxy.logs.some((l) => l.startsWith('Reconnecting in')));
      server = await startServer(taskDir, { port: server.port });
      await waitFor(
        () => proxy.logs.filter((l) => l.startsWith('Registered as tab app')).length === 2,
        10000,
      );
      const response = await fetch(server.url(`app.${FUNCTIONS_SUBDOMAIN}`, '/text?name=again'));
      assertEquals(await response.text(), 'hello again ü');
    } finally {
      await proxy.stop();
      await target.shutdown();
      await server.stop();
      await Deno.remove(taskDir, { recursive: true });
    }
  },
});
