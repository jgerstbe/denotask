import { assert, assertEquals, assertMatch, assertStringIncludes } from '@std/assert';
import {
  addEchoTask,
  ADMIN_KEY,
  BEARER_TOKEN,
  connectLogs,
  connectTabClient,
  createTaskFixtures,
  FUNCTIONS_SUBDOMAIN,
  startServer,
  waitFor,
} from './helpers.ts';
import type { LogConsoleEvent, LogRequestEvent, LogResponseEvent } from '../../types.ts';
import { wsAuthProtocols } from '../../api/protocol.ts';

const TRACE_HEADER = 'x-denotask-trace-id';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function timed(url: string, init?: RequestInit) {
  const start = performance.now();
  // A regression that hangs a request must fail the step, not block the whole run.
  const response = await fetch(url, { signal: AbortSignal.timeout(15000), ...init });
  const body = await response.text();
  return { response, body, ms: performance.now() - start };
}

async function timedBytes(url: string, init?: RequestInit) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000), ...init });
  return { response, bytes: new Uint8Array(await response.arrayBuffer()) };
}

const BINARY = new Uint8Array([0, 1, 2, 127, 128, 254, 255, 0xc3, 0x28]);

Deno.test({
  name: 'e2e: denotask server',
  // The server and the task processes outlive single steps by design.
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const taskDir = await createTaskFixtures();
    const server = await startServer(taskDir);
    // Tasks and tabs share the <name>.<FUNCTIONS_SUBDOMAIN> namespace.
    const task = (name: string, path = '/') => server.url(`${name}.${FUNCTIONS_SUBDOMAIN}`, path);
    const tab = task;

    try {
      await t.step('*.localhost resolves to the local server', async () => {
        try {
          const conn = await Deno.connect({
            hostname: `x.${FUNCTIONS_SUBDOMAIN}.localhost`,
            port: server.port,
          });
          conn.close();
        } catch (error) {
          throw new Error(
            `*.localhost does not resolve on this machine (macOS and systemd-resolved do this ` +
              `out of the box): ${error}`,
          );
        }
      });

      await t.step('routing', async (t) => {
        await t.step('unknown subdomain -> 404', async () => {
          const { response, body } = await timed(server.url('nope.other'));
          assertEquals(response.status, 404);
          assertEquals(body, 'Not a denotask subdomain.');
        });

        await t.step('/ws without token -> 401', async () => {
          const { response } = await timed(server.url(FUNCTIONS_SUBDOMAIN, '/ws'));
          assertEquals(response.status, 401);
        });

        await t.step('/ws with wrong token -> 403', async () => {
          const { response } = await timed(server.url(FUNCTIONS_SUBDOMAIN, '/ws'), {
            headers: { Authorization: 'Bearer wrong' },
          });
          assertEquals(response.status, 403);
        });

        await t.step('/ws with the token in the URL -> 401', async () => {
          const { response } = await timed(
            server.url(FUNCTIONS_SUBDOMAIN, `/ws?bearerToken=${BEARER_TOKEN}`),
          );
          assertEquals(response.status, 401);
        });

        await t.step(
          '/ws with the token in Sec-WebSocket-Protocol -> auth passes (426)',
          async () => {
            const { response } = await timed(server.url(FUNCTIONS_SUBDOMAIN, '/ws'), {
              headers: { 'Sec-WebSocket-Protocol': wsAuthProtocols(BEARER_TOKEN).join(', ') },
            });
            assertEquals(response.status, 426);
          },
        );
      });

      await t.step('local tasks', async (t) => {
        await t.step('index.ts task answers with JSON and a trace id', async () => {
          const { response, body } = await timed(task('echo', '/?name=claude'));
          assertEquals(response.status, 200);
          assertEquals(response.headers.get('content-type'), 'application/json; charset=utf-8');
          assertMatch(response.headers.get(TRACE_HEADER) ?? '', UUID);
          // GET has no body; undefined is dropped by JSON.
          assertEquals(JSON.parse(body), {
            name: 'claude',
            method: 'GET',
            header: null,
            isHeaders: true,
          });
        });

        await t.step('request headers reach the task as Headers', async () => {
          const { body } = await timed(task('echo'), { headers: { 'X-Test': 'hi' } });
          assertEquals(JSON.parse(body).header, 'hi');
        });

        await t.step('any method is forwarded', async () => {
          const { response, body } = await timed(task('echo'), { method: 'OPTIONS' });
          assertEquals(response.status, 200);
          assertEquals(JSON.parse(body).method, 'OPTIONS');
          const head = await timed(task('echo'), { method: 'HEAD' });
          assertEquals(head.response.status, 200);
          assertEquals(head.body, '');
        });

        await t.step('text bodies arrive as string and base64', async () => {
          const { response, body } = await timed(task('echo'), {
            method: 'POST',
            headers: { 'content-type': 'text/plain' },
            body: 'hello world',
          });
          assertEquals(response.status, 200);
          const echoed = JSON.parse(body);
          assertEquals(echoed.body, 'hello world');
          assertEquals(echoed.bodyBase64, btoa('hello world'));
        });

        await t.step('invalid JSON does not crash the server', async () => {
          const { response, body } = await timed(task('echo'), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{nope',
          });
          assertEquals(response.status, 200);
          assertEquals(JSON.parse(body).body, '{nope');
        });

        await t.step('binary bodies arrive only as base64', async () => {
          const { body } = await timed(task('echo'), {
            method: 'PUT',
            headers: { 'content-type': 'application/octet-stream' },
            body: BINARY,
          });
          const echoed = JSON.parse(body);
          assertEquals(echoed.body, undefined);
          assertEquals(Uint8Array.fromBase64(echoed.bodyBase64), BINARY);
        });

        await t.step('base64 responses are sent as raw bytes with custom headers', async () => {
          const { response, bytes } = await timedBytes(task('mirror'), {
            method: 'POST',
            headers: { 'content-type': 'image/png' },
            body: BINARY,
          });
          assertEquals(response.status, 201);
          assertEquals(response.headers.get('content-type'), 'image/png');
          assertEquals(response.headers.get('x-custom'), 'yes');
          assertEquals(response.headers.get('cache-control'), 'no-store');
          assertMatch(response.headers.get(TRACE_HEADER) ?? '', UUID);
          assertEquals(bytes, BINARY);
        });

        await t.step('Uint8Array payloads are sent as raw bytes', async () => {
          const { response, bytes } = await timedBytes(task('bytes'));
          assertEquals(response.status, 200);
          assertEquals(response.headers.get('content-type'), 'application/octet-stream');
          assertEquals(bytes, new Uint8Array([0, 1, 2, 255]));
        });

        await t.step('the denotask import specifier works in task code', async () => {
          const { response, body } = await timed(task('specifier'), { method: 'POST' });
          assertEquals(response.status, 200);
          assertEquals(body, 'specifier POST ok');
        });

        await t.step('POST body is forwarded to the task', async () => {
          const { response, body } = await timed(task('echo', '/?name=post'), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ x: 1 }),
          });
          assertEquals(response.status, 200);
          assertEquals(JSON.parse(body).body, { x: 1 });
        });

        await t.step('index.js is used when there is no index.ts', async () => {
          const { response, body } = await timed(task('js-only', '/?name=a'));
          assertEquals(response.status, 200);
          assertEquals(body, 'js a');
        });

        await t.step('missing task -> 404 with trace id', async () => {
          const { response } = await timed(task('does-not-exist'));
          assertEquals(response.status, 404);
          assertMatch(response.headers.get(TRACE_HEADER) ?? '', UUID);
        });

        await t.step('task that throws -> 500 without waiting for the timeout', async () => {
          const { response, body, ms } = await timed(task('crash'));
          assertEquals(response.status, 500);
          assertEquals(body, 'Task failed.');
          assert(ms < 4000, `took ${ms} ms`);
        });

        await t.step('task with syntax error -> 502 without waiting for the timeout', async () => {
          const { response, ms } = await timed(task('broken'));
          assertEquals(response.status, 502);
          assert(ms < 4000, `took ${ms} ms`);
        });

        await t.step('task that never answers -> 504 and the process is killed', async () => {
          const { response, ms } = await timed(task('hang'));
          assertEquals(response.status, 504);
          assertMatch(response.headers.get(TRACE_HEADER) ?? '', UUID);
          assert(ms >= 4900 && ms < 8000, `took ${ms} ms`);
          const pgrep = await new Deno.Command('pgrep', { args: ['-f', `${taskDir}/hang/`] })
            .output();
          assertEquals(pgrep.code, 1, 'hang task process is still running');
        });

        await t.step('a task that keeps running after its response is killed', async () => {
          const { response, body, ms } = await timed(task('linger'));
          assertEquals(response.status, 200);
          assertEquals(body, 'answered');
          // The response does not wait for the process (the default timeout is 5 s).
          assert(ms < 4000, `took ${ms} ms`);
          await waitFor(
            () => server.logs.some((l) => l.includes('[TASK linger] was still running')),
            5000,
          );
          assert(server.logs.some((l) => l.includes('still here')), 'output is still logged');
          const pgrep = await new Deno.Command('pgrep', { args: ['-f', `${taskDir}/linger/`] })
            .output();
          assertEquals(pgrep.code, 1, 'linger task process is still running');
        });

        await t.step('a JSON null body arrives as null', async () => {
          const { body } = await timed(task('echo'), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: 'null',
          });
          assertEquals(JSON.parse(body).body, null);
        });

        await t.step('20 parallel task requests all get their own response', async () => {
          const results = await Promise.all(
            Array.from({ length: 20 }, (_, i) => timed(task('echo', `/?name=p${i}`))),
          );
          results.forEach(({ response, body }, i) => {
            assertEquals(response.status, 200);
            assertEquals(JSON.parse(body).name, `p${i}`);
          });
          const traceIds = new Set(
            results.map(({ response }) => response.headers.get(TRACE_HEADER)),
          );
          assertEquals(traceIds.size, 20);
        });
      });

      await t.step('tab handlers', async (t) => {
        await t.step('neither a task nor a tab handler -> 404 with trace id', async () => {
          const { response } = await timed(tab('hello'));
          assertEquals(response.status, 404);
          assertMatch(response.headers.get(TRACE_HEADER) ?? '', UUID);
        });

        await t.step('a tab named like a task folder is rejected', async () => {
          const error = await registrationError('echo');
          assertStringIncludes(error, 'a task with this name already exists');
          assertStringIncludes(error, 'closed with 1008');
          const { response, body } = await timed(task('echo', '/?name=still'));
          assertEquals(response.status, 200);
          assertEquals(JSON.parse(body).name, 'still');
        });

        await t.step('a tab name that is not a lowercase DNS label is rejected', async () => {
          for (const name of ['Hello', 'a.b', '../echo', '-x', '']) {
            const error = await registrationError(name);
            assertStringIncludes(error, 'lowercase DNS label', name);
          }
        });

        const hello = await connectTabClient(server, 'hello', (request) => ({
          status: 200,
          mime: 'text/plain',
          payload: `hello ${new URL(request.url).searchParams.get('name')}`,
        }));

        await t.step('registered handler answers', async () => {
          const { response, body } = await timed(tab('hello', '/?name=tab'));
          assertEquals(response.status, 200);
          assertEquals(body, 'hello tab');
          assertMatch(response.headers.get(TRACE_HEADER) ?? '', UUID);
        });

        await t.step('non-string payloads are sent as JSON', async () => {
          const json = await connectTabClient(server, 'json', (request) => ({
            status: 201,
            payload: { method: request.method, body: request.body },
          }));
          const { response, body } = await timed(tab('json'), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ x: 1 }),
          });
          assertEquals(response.status, 201);
          assertEquals(response.headers.get('content-type'), 'application/json; charset=utf-8');
          assertEquals(JSON.parse(body), { method: 'POST', body: { x: 1 } });
          await json.close();
        });

        await t.step('tabs get headers and binary bodies and may answer with bytes', async () => {
          const bin = await connectTabClient(server, 'bin', (request) => ({
            status: 200,
            mime: 'application/octet-stream',
            headers: { 'x-seen': request.headers['x-test'] ?? 'none' },
            payload: request.bodyBase64,
            encoding: 'base64',
          }));
          const { response, bytes } = await timedBytes(tab('bin'), {
            method: 'PATCH',
            headers: { 'x-test': 'tab', 'content-type': 'application/octet-stream' },
            body: BINARY,
          });
          assertEquals(response.status, 200);
          assertEquals(response.headers.get('x-seen'), 'tab');
          assertEquals(bytes, BINARY);
          await bin.close();
        });

        await t.step('responses without payload keep status and headers', async () => {
          const bare = await connectTabClient(
            server,
            'bare',
            (request) =>
              new URL(request.url).pathname === '/moved'
                ? { status: 302, headers: { location: '/target' } }
                : { status: 204, headers: { 'x-empty': '1' } },
          );
          const moved = await timed(tab('bare', '/moved'), { redirect: 'manual' });
          assertEquals(moved.response.status, 302);
          assertEquals(moved.response.headers.get('location'), '/target');
          assertEquals(moved.response.headers.get('content-type'), null);
          assertEquals(moved.body, '');
          const empty = await timed(tab('bare', '/empty'));
          assertEquals(empty.response.status, 204);
          assertEquals(empty.response.headers.get('x-empty'), '1');
          assertMatch(empty.response.headers.get(TRACE_HEADER) ?? '', UUID);
          assertEquals(empty.body, '');
          await bare.close();
        });

        await t.step('array header values are sent once per entry', async () => {
          const cookies = await connectTabClient(server, 'cookies', () => ({
            status: 200,
            headers: { 'set-cookie': ['a=1', 'b=2'], 'x-single': 'yes' },
            payload: 'ok',
          }));
          const { response, body } = await timed(tab('cookies'));
          assertEquals(response.status, 200);
          assertEquals(response.headers.getSetCookie(), ['a=1', 'b=2']);
          assertEquals(response.headers.get('x-single'), 'yes');
          assertEquals(body, 'ok');
          await cookies.close();
        });

        await t.step('a second handler for the same tab is rejected', async () => {
          assertStringIncludes(await registrationError('hello'), 'a handler already exists');
        });

        await t.step('50 parallel tab requests all get their own response', async () => {
          const before = hello.received.length;
          const results = await Promise.all(
            Array.from({ length: 50 }, (_, i) => timed(tab('hello', `/?name=n${i}`))),
          );
          results.forEach(({ response, body }, i) => {
            assertEquals(response.status, 200);
            assertEquals(body, `hello n${i}`);
          });
          assertEquals(hello.received.length - before, 50);
        });

        await t.step('handler that never answers -> 504', async () => {
          const silent = await connectTabClient(server, 'slow', () => undefined);
          const { response, body, ms } = await timed(tab('slow'));
          assertEquals(response.status, 504);
          assertEquals(body, 'No response received from upstream handler.');
          assert(ms >= 4900 && ms < 8000, `took ${ms} ms`);
          await silent.close();
        });

        await t.step('a task folder created after the tab registered takes over', async () => {
          const later = await connectTabClient(server, 'later', () => ({
            status: 200,
            payload: 'from tab',
          }));
          assertEquals((await timed(tab('later'))).body, 'from tab');
          await addEchoTask(taskDir, 'later');
          const { response, body } = await timed(task('later', '/?name=task'));
          assertEquals(response.status, 200);
          assertEquals(JSON.parse(body).name, 'task');
          await later.close();
        });

        await t.step('handler is removed when its client disconnects', async () => {
          await hello.close();
          await waitFor(() =>
            server.logs.some((line) =>
              line.includes('Removed client') && line.endsWith('as handler for tab hello')
            )
          );
          const { response } = await timed(tab('hello'));
          assertEquals(response.status, 404);
        });
      });

      await t.step('logging', async (t) => {
        await t.step('one access log line per request', () => {
          assert(
            server.logs.some((line) =>
              /^GET echo\.denotask\.localhost:\d+\/ -> 200 \(\d+ ms\)$/.test(line)
            ),
            'missing access log line for the echo task',
          );
        });

        await t.step('internal IPC upgrades are not logged', () => {
          const ipcLines = server.logs.filter((line) => line.includes('/ws -> 101'));
          // Only the tab clients connect through /ws from outside.
          assert(
            ipcLines.every((line) => line.startsWith(`GET ${FUNCTIONS_SUBDOMAIN}.localhost:`)),
            ipcLines.join('\n'),
          );
        });

        await t.step('the bearer token never shows up in the logs', () => {
          assert(!server.logs.some((line) => line.includes(BEARER_TOKEN)));
          assert(!server.logs.some((line) => line.includes(ADMIN_KEY)));
        });
      });

      await t.step('live log stream /logs', async (t) => {
        await t.step('/logs without key -> 401', async () => {
          const { response } = await timed(server.url(FUNCTIONS_SUBDOMAIN, '/logs'));
          assertEquals(response.status, 401);
        });

        await t.step('/logs with a tab token -> 403', async () => {
          const { response } = await timed(server.url(FUNCTIONS_SUBDOMAIN, '/logs'), {
            headers: { Authorization: `Bearer ${BEARER_TOKEN}` },
          });
          assertEquals(response.status, 403);
        });

        await t.step('/logs without WebSocket upgrade -> 426', async () => {
          const { response } = await timed(server.url(FUNCTIONS_SUBDOMAIN, '/logs'), {
            headers: { Authorization: `Bearer ${ADMIN_KEY}` },
          });
          assertEquals(response.status, 426);
        });

        await t.step('request, console and response events of a task', async () => {
          const logs = await connectLogs(server);
          try {
            assertEquals(logs.events[1], { type: 'tabs', tabs: [] });
            const { response } = await timed(task('chatty', '/?x=1'), {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-test': 'logs' },
              body: JSON.stringify({ a: 1 }),
            });
            const traceId = response.headers.get(TRACE_HEADER);
            await waitFor(() => logs.events.some((e) => e.type === 'response'));

            const request = logs.events.find((e) => e.type === 'request') as LogRequestEvent;
            assertEquals(request.traceId, traceId);
            assertEquals(request.target, { kind: 'task', name: 'chatty' });
            assertEquals(request.request.method, 'POST');
            assertStringIncludes(request.request.url, '/?x=1');
            assertEquals(request.request.headers['x-test'], 'logs');
            assertEquals(request.request.body, { a: 1 });

            const consoles = logs.events.filter((e) => e.type === 'console') as LogConsoleEvent[];
            assertEquals(consoles.map((e) => [e.level, e.args]), [
              ['log', ['booting']],
              ['info', ['got', 'POST']],
              ['warn', ['{ deep: { value: 42 } }']],
              ['error', ['bad', '1']],
              ['debug', ['dbg']],
            ]);
            assert(consoles.every((e) => e.target.kind === 'task' && e.target.name === 'chatty'));
            // Output before the request arrived has no trace id.
            assertEquals(consoles[0].traceId, undefined);
            assert(consoles.slice(1).every((e) => e.traceId === traceId));

            const done = logs.events.find((e) => e.type === 'response') as LogResponseEvent;
            assertEquals(done.traceId, traceId);
            assertEquals(done.status, 200);
            assertEquals(done.payload, 'chatty');
            assertEquals(done.headers['content-type'], 'text/plain');
            assert(done.durationMs >= 0);
          } finally {
            await logs.close();
          }
        });

        await t.step('binary responses are logged as base64', async () => {
          const logs = await connectLogs(server);
          try {
            await timed(task('bytes'));
            await waitFor(() => logs.events.some((e) => e.type === 'response'));
            const done = logs.events.find((e) => e.type === 'response') as LogResponseEvent;
            assertEquals(done.encoding, 'base64');
            assertEquals(Uint8Array.fromBase64(done.payload), new Uint8Array([0, 1, 2, 255]));
          } finally {
            await logs.close();
          }
        });

        await t.step('tab registrations and tab console output', async () => {
          const logs = await connectLogs(server);
          try {
            const talk = await connectTabClient(server, 'talk', (_request, requestId) => {
              talk.send({ type: 'console', requestId, level: 'warn', args: ['from tab'] });
              return { status: 200, payload: 'ok' };
            });
            await waitFor(() =>
              logs.events.some((e) => e.type === 'tabs' && e.tabs.includes('talk'))
            );
            const { response } = await timed(tab('talk'));
            await waitFor(() => logs.events.some((e) => e.type === 'response'));
            const request = logs.events.find((e) => e.type === 'request') as LogRequestEvent;
            assertEquals(request.target, { kind: 'tab', name: 'talk' });
            const line = logs.events.find((e) => e.type === 'console') as LogConsoleEvent;
            assertEquals(line.traceId, response.headers.get(TRACE_HEADER));
            assertEquals(line.target, { kind: 'tab', name: 'talk' });
            assertEquals(line.args, ['from tab']);

            // A client may not write into traces of requests it does not handle.
            const other = await timed(task('echo'));
            const foreign = other.response.headers.get(TRACE_HEADER)!;
            talk.send({ type: 'console', requestId: foreign, level: 'log', args: ['spoof'] });
            await waitFor(() =>
              logs.events.some((e) => e.type === 'console' && e.args[0] === 'spoof')
            );
            const spoof = logs.events.find((e) =>
              e.type === 'console' && e.args[0] === 'spoof'
            ) as LogConsoleEvent;
            assertEquals(spoof.traceId, undefined);
            assertEquals(spoof.target, { kind: 'tab', name: 'talk' });
            await talk.close();
            await waitFor(() =>
              logs.events.at(-1)?.type === 'tabs' && !JSON.stringify(logs.events.at(-1))
                .includes('talk')
            );
          } finally {
            await logs.close();
          }
        });
      });

      await t.step('ADMIN_API_KEYS alone enables /ws, TASK_TIMEOUT_MS applies', async (t) => {
        const admin = await startServer(taskDir, {
          tabTokens: null,
          timeoutMs: 1000,
          maxBodyBytes: 16,
        });
        const adminTab = (name: string) => admin.url(`${name}.${FUNCTIONS_SUBDOMAIN}`);
        try {
          await t.step('a tab client may use an admin key', async () => {
            const client = await connectTabClient(
              admin,
              'admintab',
              () => ({ status: 200, payload: 'admin' }),
              ADMIN_KEY,
            );
            assertEquals((await timed(adminTab('admintab'))).body, 'admin');
            await client.close();
          });

          await t.step('a hanging task times out after TASK_TIMEOUT_MS', async () => {
            const { response, ms } = await timed(adminTab('hang'));
            assertEquals(response.status, 504);
            assert(ms >= 900 && ms < 3000, `took ${ms} ms`);
          });

          await t.step('bodies above MAX_BODY_BYTES -> 413', async () => {
            const fits = await timed(adminTab('echo'), { method: 'POST', body: 'x'.repeat(16) });
            assertEquals(fits.response.status, 200);
            const tooLarge = await timed(adminTab('echo'), {
              method: 'POST',
              body: 'x'.repeat(17),
            });
            assertEquals(tooLarge.response.status, 413);
            assertMatch(tooLarge.response.headers.get(TRACE_HEADER) ?? '', UUID);
            // Streamed without content-length.
            const stream = ReadableStream.from([new Uint8Array(10), new Uint8Array(10)]);
            const streamed = await timed(adminTab('echo'), {
              method: 'POST',
              body: stream,
              // @ts-ignore: fetch option for streamed bodies
              duplex: 'half',
            });
            assertEquals(streamed.response.status, 413);
          });

          await t.step('a silent tab times out after TASK_TIMEOUT_MS', async () => {
            const silent = await connectTabClient(admin, 'quiet', () => undefined, ADMIN_KEY);
            const { response, ms } = await timed(adminTab('quiet'));
            assertEquals(response.status, 504);
            assert(ms >= 900 && ms < 3000, `took ${ms} ms`);
            await silent.close();
          });
        } finally {
          await admin.stop();
        }
      });

      await t.step('without TAB_TOKENS and ADMIN_API_KEYS /ws and /logs -> 503', async () => {
        const noTabs = await startServer(taskDir, { tabTokens: null, adminKeys: null });
        try {
          const { response, body } = await timed(noTabs.url(FUNCTIONS_SUBDOMAIN, '/ws'), {
            headers: { Authorization: `Bearer ${BEARER_TOKEN}` },
          });
          assertEquals(response.status, 503);
          assertStringIncludes(body, 'TAB_TOKENS and ADMIN_API_KEYS are not set');
          assert(noTabs.logs.some((line) => line.includes('tab handlers are disabled')));
          const logs = await timed(noTabs.url(FUNCTIONS_SUBDOMAIN, '/logs'), {
            headers: { Authorization: `Bearer ${ADMIN_KEY}` },
          });
          assertEquals(logs.response.status, 503);
          assertStringIncludes(logs.body, 'ADMIN_API_KEYS is not set');
        } finally {
          await noTabs.stop();
        }
      });
    } finally {
      await server.stop();
      await Deno.remove(taskDir, { recursive: true });
    }

    async function registrationError(name: string): Promise<string> {
      try {
        const client = await connectTabClient(server, name, () => undefined);
        await client.close();
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error(`registering tab "${name}" was accepted`);
    }
  },
});
