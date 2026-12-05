import { assert, assertEquals, assertMatch, assertStringIncludes } from '@std/assert';
import { resolve } from '@std/path';
import {
  ADMIN_KEY,
  BEARER_TOKEN,
  connectLogsAt,
  connectTabClientAt,
  createTaskFixtures,
  FUNCTIONS_SUBDOMAIN,
  openWs,
  startAdmin,
  startServer,
  waitFor,
  type WsTarget,
} from './helpers.ts';
import type { LogRequestEvent, LogResponseEvent } from '../../types.ts';
import { WS_SUBPROTOCOL, wsAuthProtocols } from '../../api/protocol.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ROOT = resolve(import.meta.dirname!, '../..');

/** A fake frontend build with a hashed asset. */
async function createWebFixture() {
  const dir = await Deno.makeTempDir({ dir: resolve(ROOT, 'tests/e2e'), prefix: '.fixtures-web-' });
  await Deno.writeTextFile(`${dir}/index.html`, '<!doctype html><title>denotask</title>');
  await Deno.mkdir(`${dir}/assets`);
  await Deno.writeTextFile(`${dir}/assets/app-abc123.js`, 'console.log(1);');
  await Deno.writeTextFile(`${dir}/favicon.svg`, '<svg/>');
  return dir;
}

Deno.test({
  name: 'e2e: admin server',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const taskDir = await createTaskFixtures();
    const webDir = await createWebFixture();
    const outsideDir = await Deno.makeTempDir({
      dir: resolve(ROOT, 'tests/e2e'),
      prefix: '.fixtures-outside-',
    });
    await Deno.writeTextFile(`${outsideDir}/secret.txt`, 'secret');
    // The default core bind address: the admin must reach `<name>.<sub>.localhost` routes on it.
    const server = await startServer(taskDir, { hostname: '127.0.0.1' });
    const admin = await startAdmin(server, taskDir, { webDir });
    const auth = { authorization: `Bearer ${ADMIN_KEY}` };

    const call = async (path: string, init: RequestInit = {}) => {
      const response = await fetch(admin.url(path), {
        signal: AbortSignal.timeout(15000),
        ...init,
        headers: { ...auth, ...init.headers as Record<string, string> },
      });
      const text = await response.text();
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {
        // plain text
      }
      return { response, status: response.status, body, text };
    };
    const send = (input: Record<string, unknown>) =>
      call('/api/send', { method: 'POST', body: JSON.stringify(input) });
    // Like the web UI: browsers cannot set Authorization on a WebSocket, so the key goes in
    // Sec-WebSocket-Protocol.
    const adminWs = (path: string, key: string): WsTarget => ({
      url: `ws://127.0.0.1:${admin.port}${path}`,
      options: wsAuthProtocols(key),
    });
    const protocolAuth = (key: string) => ({
      headers: { 'sec-websocket-protocol': wsAuthProtocols(key).join(', ') },
    });

    try {
      await t.step('authentication', async (t) => {
        await t.step('missing key -> 401', async () => {
          const { status, body } = await call('/api/functions', { headers: { authorization: '' } });
          assertEquals(status, 401);
          assertEquals(typeof (body as { error: string }).error, 'string');
        });
        await t.step('wrong key -> 403', async () => {
          const { status } = await call('/api/config', {
            headers: { authorization: 'Bearer wrong' },
          });
          assertEquals(status, 403);
        });
        await t.step('no ADMIN_API_KEYS -> 503, no build -> 503 hint', async () => {
          const noKeys = await startAdmin(server, taskDir, {
            adminKeys: null,
            webDir: resolve(ROOT, 'tests/e2e/.fixtures-missing'),
          });
          try {
            const api = await fetch(noKeys.url('/api/functions'), { headers: auth });
            assertEquals(api.status, 503);
            assertStringIncludes((await api.json()).error, 'ADMIN_API_KEYS');
            const page = await fetch(noKeys.url('/'));
            assertEquals(page.status, 503);
            assertStringIncludes(await page.text(), 'not built');
          } finally {
            await noKeys.stop();
          }
        });
      });

      await t.step('the launcher rejects folders outside the working directory', async () => {
        const config = JSON.parse(await Deno.readTextFile(resolve(ROOT, 'deno.json')));
        const args = (config.tasks['start:admin'] as string).split(/\s+/).slice(1);
        for (
          const [env, message] of [
            [{ LOCAL_TASK_DIR: resolve(ROOT, '..') }, 'LOCAL_TASK_DIR must be a folder inside'],
            [{ ADMIN_WEB_DIR: 'web/a,b' }, 'ADMIN_WEB_DIR must not contain a comma'],
          ] as const
        ) {
          const result = await new Deno.Command(Deno.execPath(), {
            args,
            cwd: ROOT,
            env: { LOCAL_TASK_DIR: taskDir, ADMIN_WEB_DIR: webDir, ...env, NO_COLOR: '1' },
            stdin: 'null',
          }).output();
          assertEquals(result.code, 1);
          assertStringIncludes(new TextDecoder().decode(result.stderr), message);
        }
      });

      await t.step('config', async () => {
        const { status, body } = await call('/api/config');
        assertEquals(status, 200);
        assertEquals(body, {
          functionsSubdomain: FUNCTIONS_SUBDOMAIN,
          coreUrl: `http://${FUNCTIONS_SUBDOMAIN}.localhost:${server.port}`,
          functionUrlTemplate: `http://{name}.${FUNCTIONS_SUBDOMAIN}.localhost:${server.port}`,
          timeoutMs: 5000,
          functionsDir: taskDir,
        });
      });

      await t.step('types', async () => {
        const { status, text, response } = await call('/api/types');
        assertEquals(status, 200);
        assertStringIncludes(response.headers.get('content-type')!, 'text/plain');
        assertStringIncludes(text, "declare module 'denotask'");
        assertStringIncludes(text, 'export function handleRequest');
      });

      await t.step('static files (no auth)', async (t) => {
        await t.step('index and SPA fallback', async () => {
          for (const path of ['/', '/functions/echo', '/settings']) {
            const response = await fetch(admin.url(path));
            assertEquals(response.status, 200, path);
            assertStringIncludes(response.headers.get('content-type')!, 'text/html');
            assertEquals(response.headers.get('cache-control'), 'no-cache');
            assertEquals(response.headers.get('x-frame-options'), 'DENY');
            assertEquals(response.headers.get('content-security-policy'), "frame-ancestors 'none'");
            assertEquals(response.headers.get('x-content-type-options'), 'nosniff');
            assertStringIncludes(await response.text(), '<title>denotask</title>');
          }
        });
        await t.step('hashed assets are cached long', async () => {
          const response = await fetch(admin.url('/assets/app-abc123.js'));
          assertEquals(response.status, 200);
          assertStringIncludes(response.headers.get('content-type')!, 'text/javascript');
          assertStringIncludes(response.headers.get('cache-control')!, 'immutable');
          assertEquals(await response.text(), 'console.log(1);');
        });
        await t.step('other files with their content type', async () => {
          const response = await fetch(admin.url('/favicon.svg'));
          assertEquals(response.headers.get('content-type'), 'image/svg+xml');
          await response.body?.cancel();
        });
        await t.step('missing asset -> 404, traversal -> no file outside', async () => {
          const missing = await fetch(admin.url('/assets/nope.js'));
          assertEquals(missing.status, 404);
          assertEquals(missing.headers.get('x-frame-options'), 'DENY');
          await missing.body?.cancel();
          const traversal = await fetch(admin.url('/..%2F..%2Fdeno.json'));
          assertEquals(traversal.status, 404);
          await traversal.body?.cancel();
        });
      });

      await t.step('functions and files', async (t) => {
        await t.step('create', async () => {
          const created = await call('/api/functions', {
            method: 'POST',
            body: JSON.stringify({ name: 'fresh' }),
          });
          assertEquals(created.status, 201);
          assertEquals(created.body, { name: 'fresh' });
          const again = await call('/api/functions', {
            method: 'POST',
            body: JSON.stringify({ name: 'fresh' }),
          });
          assertEquals(again.status, 409);
          const invalid = await call('/api/functions', {
            method: 'POST',
            body: JSON.stringify({ name: 'Bad_Name' }),
          });
          assertEquals(invalid.status, 400);
        });

        await t.step('list functions', async () => {
          const { body } = await call('/api/functions');
          const list = body as { name: string; entry: string | null; fileCount: number }[];
          const fresh = list.find((f) => f.name === 'fresh')!;
          assertEquals(fresh.entry, 'index.ts');
          assertEquals(fresh.fileCount, 1);
          assertEquals(list.find((f) => f.name === 'js-only')?.entry, 'index.js');
          assertEquals(list.find((f) => f.name === 'specifier')?.fileCount, 2);
        });

        await t.step('template uses the denotask specifier', async () => {
          const { status, text, response } = await call('/api/functions/fresh/files/index.ts');
          assertEquals(status, 200);
          assertEquals(response.headers.get('content-type'), 'text/plain; charset=utf-8');
          assertStringIncludes(text, "from 'denotask'");
        });

        await t.step('write, list, read nested files', async () => {
          const put = await call('/api/functions/fresh/files/lib/deep/util.ts', {
            method: 'PUT',
            body: 'export const x = 1;\n',
          });
          assertEquals(put.status, 200);
          const info = put.body as { path: string; size: number; mtime: number };
          assertEquals(info.path, 'lib/deep/util.ts');
          assertEquals(info.size, 20);
          assertEquals(typeof info.mtime, 'number');

          const { body } = await call('/api/functions/fresh/files');
          assertEquals((body as { path: string }[]).map((f) => f.path), [
            'index.ts',
            'lib/deep/util.ts',
          ]);
          const read = await call('/api/functions/fresh/files/lib/deep/util.ts');
          assertEquals(read.text, 'export const x = 1;\n');
          assertEquals((await call('/api/functions/fresh/files/nope.ts')).status, 404);
        });

        await t.step('rename removes empty folders', async () => {
          const renamed = await call(
            `/api/functions/fresh/files/lib/deep/util.ts?renameTo=${
              encodeURIComponent('src/util.ts')
            }`,
            { method: 'POST' },
          );
          assertEquals(renamed.status, 200);
          assertEquals(renamed.body, { path: 'src/util.ts' });
          assertEquals((await call('/api/functions/fresh/files/src/util.ts')).status, 200);
          assertEquals(await exists(`${taskDir}/fresh/lib`), false);
          const taken = await call('/api/functions/fresh/files/src/util.ts?renameTo=index.ts', {
            method: 'POST',
          });
          assertEquals(taken.status, 409);
        });

        await t.step('delete file removes empty folders', async () => {
          const deleted = await call('/api/functions/fresh/files/src/util.ts', {
            method: 'DELETE',
          });
          assertEquals(deleted.status, 204);
          assertEquals(await exists(`${taskDir}/fresh/src`), false);
          assertEquals(await exists(`${taskDir}/fresh/index.ts`), true);
        });

        await t.step('1 MB limit', async () => {
          const tooLarge = await call('/api/functions/fresh/files/big.txt', {
            method: 'PUT',
            body: 'x'.repeat(1024 * 1024 + 1),
          });
          assertEquals(tooLarge.status, 413);
          assertEquals(await exists(`${taskDir}/fresh/big.txt`), false);
        });

        await t.step('delete function', async () => {
          assertEquals((await call('/api/functions/fresh', { method: 'DELETE' })).status, 204);
          assertEquals(await exists(`${taskDir}/fresh`), false);
          assertEquals((await call('/api/functions/fresh/files')).status, 404);
          assertEquals((await call('/api/functions/fresh', { method: 'DELETE' })).status, 404);
        });
      });

      await t.step('path traversal and symlink escapes are rejected', async () => {
        for (
          const path of [
            '..%2F..%2Fdeno.json',
            '%2Fetc%2Fpasswd',
            'a%2F..%2F..%2Fx.ts',
            '.hidden',
            'a%5C..%5Cx.ts',
          ]
        ) {
          assertEquals((await call(`/api/functions/echo/files/${path}`)).status, 400, path);
          const put = await call(`/api/functions/echo/files/${path}`, { method: 'PUT', body: 'x' });
          assertEquals(put.status, 400, `PUT ${path}`);
        }
        assertEquals((await call('/api/functions/..%2F..%2Fapi/files')).status, 400);
        assertEquals((await call('/api/functions/..%2F..', { method: 'DELETE' })).status, 400);
        const rename = await call('/api/functions/echo/files/index.ts?renameTo=..%2Fescape.ts', {
          method: 'POST',
        });
        assertEquals(rename.status, 400);

        await symlink(`${outsideDir}/secret.txt`, `${taskDir}/echo/link.txt`);
        await symlink(outsideDir, `${taskDir}/echo/out`);
        assertEquals((await call('/api/functions/echo/files/link.txt')).status, 403);
        const write = await call('/api/functions/echo/files/out/new.ts', {
          method: 'PUT',
          body: 'x',
        });
        assertEquals(write.status, 403);
        assertEquals(await exists(`${outsideDir}/new.ts`), false);
        assertEquals(await Deno.readTextFile(`${outsideDir}/secret.txt`), 'secret');
        // Symlinks are not listed.
        const { body } = await call('/api/functions/echo/files');
        assertEquals((body as { path: string }[]).map((f) => f.path), ['index.ts']);
        await Deno.remove(`${taskDir}/echo/link.txt`);
        await Deno.remove(`${taskDir}/echo/out`);
      });

      await t.step('request sender', async (t) => {
        await t.step('new function is callable, edits apply on the next request', async () => {
          assertEquals(
            (await call('/api/functions', {
              method: 'POST',
              body: JSON.stringify({ name: 'live' }),
            })).status,
            201,
          );
          const write = (version: string) =>
            call('/api/functions/live/files/index.ts', {
              method: 'PUT',
              body: `import { handleRequest } from 'denotask';
handleRequest((req) => ({
  status: 200,
  mime: 'text/plain',
  payload: '${version} ' + req.method + ' ' + req.url.pathname + req.url.search + ' ' +
    req.headers.get('x-test') + ' ' + req.body,
}));
`,
            });
          assertEquals((await write('v1')).status, 200);
          const first = await send({
            function: 'live',
            method: 'POST',
            path: '/p',
            query: '?a=1',
            headers: { 'x-test': 'hdr', 'content-type': 'text/plain' },
            body: 'hello',
          });
          assertEquals(first.status, 200);
          const result = first.body as {
            status: number;
            statusText: string;
            body: string;
            headers: Record<string, string>;
            traceId: string;
            durationMs: number;
          };
          assertEquals(result.status, 200);
          assertEquals(result.statusText, 'OK');
          assertEquals(result.body, 'v1 POST /p?a=1 hdr hello');
          assertMatch(result.traceId, UUID);
          assertEquals(result.headers['content-type'], 'text/plain');
          assertEquals(typeof result.durationMs, 'number');

          await write('v2');
          const second = await send({ function: 'live', method: 'GET' });
          assertEquals((second.body as { body: string }).body, 'v2 GET / null undefined');
        });

        await t.step('binary responses come back as base64', async () => {
          const { body } = await send({ function: 'bytes', method: 'GET' });
          const result = body as { bodyBase64?: string; body?: string };
          assertEquals(result.body, undefined);
          assertEquals(result.bodyBase64, new Uint8Array([0, 1, 2, 255]).toBase64());
        });

        await t.step('binary request bodies', async () => {
          const bytes = new Uint8Array([0, 255, 0xc3, 0x28]).toBase64();
          const { body } = await send({
            function: 'mirror',
            method: 'PUT',
            headers: { 'content-type': 'application/octet-stream' },
            bodyBase64: bytes,
          });
          const result = body as { status: number; bodyBase64: string; headers: object };
          assertEquals(result.status, 201);
          assertEquals(result.bodyBase64, bytes);
          assertEquals((result.headers as Record<string, string>)['x-custom'], 'yes');
        });

        await t.step('full URL to the core and errors', async () => {
          const { body } = await send({
            url: `http://echo.${FUNCTIONS_SUBDOMAIN}.localhost:${server.port}/?name=url`,
            method: 'GET',
          });
          assertEquals(JSON.parse((body as { body: string }).body).name, 'url');
          assertEquals((await send({ function: 'Bad!', method: 'GET' })).status, 400);
          assertEquals((await send({ method: 'GET' })).status, 400);
          const missing = await send({ function: 'nothing-here', method: 'GET' });
          assertEquals((missing.body as { status: number }).status, 404);
        });
      });

      await t.step('/logs proxy', async () => {
        const forbidden = await fetch(admin.url('/logs'), protocolAuth('wrong'));
        assertEquals(forbidden.status, 403);
        await forbidden.body?.cancel();
        // A key in the URL is not accepted any more.
        const query = await fetch(admin.url(`/logs?bearerToken=${ADMIN_KEY}`));
        assertEquals(query.status, 401);
        await query.body?.cancel();

        const logs = await connectLogsAt(adminWs('/logs', ADMIN_KEY));
        try {
          // Only the plain subprotocol is echoed back, never the key.
          assertEquals(logs.protocol, WS_SUBPROTOCOL);
          const { body } = await send({ function: 'echo', method: 'GET', query: 'name=logged' });
          const traceId = (body as { traceId: string }).traceId;
          await waitFor(() =>
            logs.events.some((e) => e.type === 'response' && e.traceId === traceId)
          );
          const request = logs.events.find((e) =>
            e.type === 'request' && e.traceId === traceId
          ) as LogRequestEvent;
          assertStringIncludes(request.request.url, 'name=logged');
          assertEquals(request.target, { kind: 'task', name: 'echo' });
          const response = logs.events.find((e) =>
            e.type === 'response' && e.traceId === traceId
          ) as LogResponseEvent;
          assertEquals(response.status, 200);
        } finally {
          await logs.close();
        }
      });

      await t.step('/ws proxy', async (t) => {
        await t.step('tab registration with an admin key', async () => {
          const tab = await connectTabClientAt(
            adminWs('/ws', ADMIN_KEY),
            'admin-tab',
            (request) => ({ status: 200, mime: 'text/plain', payload: `tab ${request.method}` }),
          );
          try {
            const { body } = await send({ function: 'admin-tab', method: 'DELETE' });
            assertEquals((body as { body: string }).body, 'tab DELETE');
            assertEquals(tab.received.length, 1);
          } finally {
            await tab.close();
          }
        });

        await t.step('tab tokens and bad keys are rejected by the admin itself', async () => {
          // Tab tokens connect to the core directly; the admin proxy takes only admin keys.
          const tabToken = await fetch(admin.url('/ws'), protocolAuth(BEARER_TOKEN));
          assertEquals(tabToken.status, 403);
          await tabToken.body?.cancel();
          const forbidden = await fetch(admin.url('/ws'), protocolAuth('wrong'));
          assertEquals(forbidden.status, 403);
          await forbidden.body?.cancel();
        });

        await t.step('a rejected registration closes with 1008 and the reason', async () => {
          const ws = openWs(adminWs('/ws', ADMIN_KEY));
          const closed = Promise.withResolvers<CloseEvent>();
          // Sent right away: the admin buffers it until the core connection is open.
          ws.onopen = () => ws.send(JSON.stringify({ type: 'registerHandler', tab: 'echo' }));
          ws.onclose = closed.resolve;
          const timer = setTimeout(() => closed.reject(new Error('no close')), 5000);
          const event = await closed.promise.finally(() => clearTimeout(timer));
          assertEquals(event.code, 1008);
          assertStringIncludes(event.reason, 'a task with this name already exists');
        });

        await t.step('closing the browser side closes the core side', async () => {
          const tab = await connectTabClientAt(adminWs('/ws', ADMIN_KEY), 'gone', () => ({
            status: 200,
            payload: 'x',
          }));
          await tab.close();
          // The name is free again once the core noticed the disconnect.
          let reused;
          for (let i = 0; i < 40 && !reused; i++) {
            reused = await connectTabClientAt(adminWs('/ws', ADMIN_KEY), 'gone', () => ({
              status: 200,
              payload: 'x',
            })).catch(() => undefined);
            if (!reused) await new Promise((r) => setTimeout(r, 50));
          }
          assert(reused, 'tab name was not released after the proxied socket closed');
          await reused.close();
        });
      });
    } finally {
      await admin.stop();
      await server.stop();
      await Deno.remove(taskDir, { recursive: true });
      await Deno.remove(webDir, { recursive: true });
      await Deno.remove(outsideDir, { recursive: true });
    }
  },
});

/** `Deno.symlink` needs unscoped write access, the e2e tests only have tests/e2e. */
async function symlink(target: string, path: string) {
  const { success } = await new Deno.Command('ln', { args: ['-s', target, path] }).output();
  assert(success, `ln -s ${target} ${path} failed`);
}

async function exists(path: string) {
  try {
    await Deno.lstat(path);
    return true;
  } catch {
    return false;
  }
}
