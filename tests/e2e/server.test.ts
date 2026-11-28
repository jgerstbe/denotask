import { assert, assertEquals, assertMatch, assertStringIncludes } from '@std/assert';
import {
  addEchoTask,
  BEARER_TOKEN,
  connectTabClient,
  createTaskFixtures,
  FUNCTIONS_SUBDOMAIN,
  startServer,
  waitFor,
} from './helpers.ts';

const TRACE_HEADER = 'x-denotask-trace-id';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function timed(url: string, init?: RequestInit) {
  const start = performance.now();
  // A regression that hangs a request must fail the step, not block the whole run.
  const response = await fetch(url, { signal: AbortSignal.timeout(15000), ...init });
  const body = await response.text();
  return { response, body, ms: performance.now() - start };
}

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
          const { response } = await timed(
            server.url(FUNCTIONS_SUBDOMAIN, '/ws?bearerToken=wrong'),
          );
          assertEquals(response.status, 403);
        });
      });

      await t.step('local tasks', async (t) => {
        await t.step('index.ts task answers with JSON and a trace id', async () => {
          const { response, body } = await timed(task('echo', '/?name=claude'));
          assertEquals(response.status, 200);
          assertEquals(response.headers.get('content-type'), 'application/json');
          assertMatch(response.headers.get(TRACE_HEADER) ?? '', UUID);
          // GET has no body; undefined is dropped by JSON.
          assertEquals(JSON.parse(body), { name: 'claude', method: 'GET' });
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
          assertEquals(response.headers.get('content-type'), 'application/json');
          assertEquals(JSON.parse(body), { method: 'POST', body: { x: 1 } });
          await json.close();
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
        });
      });
      await t.step('without TAB_TOKENS /ws is disabled -> 503', async () => {
        const noTabs = await startServer(taskDir, { tabTokens: null });
        try {
          const { response, body } = await timed(
            noTabs.url(FUNCTIONS_SUBDOMAIN, `/ws?bearerToken=${BEARER_TOKEN}`),
          );
          assertEquals(response.status, 503);
          assertStringIncludes(body, 'TAB_TOKENS is not set');
          assert(noTabs.logs.some((line) => line.includes('tab handlers are disabled')));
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
