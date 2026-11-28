import { resolve, toFileUrl } from '@std/path';

export const BEARER_TOKEN = `e2e-${crypto.randomUUID()}`;
export const FUNCTIONS_SUBDOMAIN = 'denotask';

const ROOT = resolve(import.meta.dirname!, '../..');

/**
 * Task fixtures are generated per run (and removed afterwards) instead of being checked in,
 * so lint/fmt/check never see the intentionally broken one. They live inside the repo because
 * the server only has `--allow-read=./`.
 */
export async function createTaskFixtures(): Promise<string> {
  const dir = await Deno.makeTempDir({ dir: resolve(ROOT, 'tests/e2e'), prefix: '.fixtures-' });
  for (const [name, [file, source]] of Object.entries(taskSources())) {
    await writeTask(dir, name, file, source);
  }
  return dir;
}

/** Adds a copy of the echo task under another name, for example while the server runs. */
export async function addEchoTask(dir: string, name: string) {
  const [file, source] = taskSources().echo;
  await writeTask(dir, name, file, source);
}

async function writeTask(dir: string, name: string, file: string, source: string) {
  await Deno.mkdir(`${dir}/${name}`);
  await Deno.writeTextFile(`${dir}/${name}/${file}`, source);
}

function taskSources(): Record<string, [string, string]> {
  const handler = toFileUrl(resolve(ROOT, 'api/handler.ts')).href;
  return {
    echo: [
      'index.ts',
      `import { handleRequest } from '${handler}';
handleRequest(async (request) => ({
  status: 200,
  payload: { name: request.url.searchParams.get('name'), method: request.method, body: request.body },
}));`,
    ],
    'js-only': [
      'index.js',
      `import { handleRequest } from '${handler}';
handleRequest(async (request) => ({ status: 200, mime: 'text/plain', payload: 'js ' + request.url.searchParams.get('name') }));`,
    ],
    hang: [
      'index.ts',
      `import { handleRequest } from '${handler}';\nhandleRequest(() => new Promise(() => {}));`,
    ],
    crash: [
      'index.ts',
      `import { handleRequest } from '${handler}';\nhandleRequest(() => { throw new Error('boom'); });`,
    ],
    broken: [
      'index.ts',
      `import { handleRequest } from '${handler}';\nhandleRequest(async () => { return {`,
    ],
  };
}

export type TestServer = {
  port: number;
  logs: string[];
  url: (host: string, path?: string) => string;
  stop: () => Promise<void>;
};

/**
 * Starts api/index.ts with exactly the permissions of the `start` task in deno.json.
 * `tabTokens: null` starts it without TAB_TOKENS, which disables tab handlers.
 */
export async function startServer(
  localTaskDir: string,
  { tabTokens = `other-token,${BEARER_TOKEN}` }: { tabTokens?: string | null } = {},
): Promise<TestServer> {
  const port = freePort();
  const config = JSON.parse(await Deno.readTextFile(resolve(ROOT, 'deno.json')));
  const args = (config.tasks.start as string).split(/\s+/).slice(1); // drop leading "deno"

  const child = new Deno.Command(Deno.execPath(), {
    args,
    cwd: ROOT,
    env: {
      HOSTNAME: 'localhost',
      PORT: String(port),
      FUNCTIONS_SUBDOMAIN,
      LOCAL_TASK_DIR: localTaskDir,
      // Empty instead of unset, so a TAB_TOKENS from a local .env does not leak in.
      TAB_TOKENS: tabTokens ?? '',
      NO_COLOR: '1',
    },
    stdin: 'null',
    stdout: 'piped',
    stderr: 'piped',
  }).spawn();

  const logs: string[] = [];
  const ready = Promise.withResolvers<void>();
  const collect = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
      for (const line of chunk.split('\n')) {
        if (!line) continue;
        logs.push(line);
        if (line.includes('Denotask server is running on')) ready.resolve();
      }
    }
  };
  const collecting = Promise.all([collect(child.stdout), collect(child.stderr)]);
  child.status.then((s) => ready.reject(new Error(`server exited early (${s.code})`)));

  const timer = setTimeout(() => ready.reject(new Error('server did not start in 15s')), 15000);
  try {
    await ready.promise;
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${logs.join('\n')}`);
  } finally {
    clearTimeout(timer);
  }

  return {
    port,
    logs,
    url: (host, path = '/') => `http://${host}.localhost:${port}${path}`,
    stop: async () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // already exited
      }
      await child.status;
      // Task processes that outlived the server (a regression) must not keep the run alive.
      await new Deno.Command('pkill', { args: ['-f', localTaskDir], stdin: 'null' }).output()
        .catch(() => {});
      await Promise.race([collecting, new Promise((r) => setTimeout(r, 2000))]);
    },
  };
}

function freePort(): number {
  const listener = Deno.listen({ hostname: '127.0.0.1', port: 0 });
  const { port } = listener.addr as Deno.NetAddr;
  listener.close();
  return port;
}

export type TabClient = {
  received: unknown[];
  close: () => Promise<void>;
};

/**
 * Connects a tab handler like client/client.ts does.
 * `respond` returns the response for a request, or `undefined` to never answer.
 */
export async function connectTabClient(
  server: TestServer,
  tab: string,
  respond: (request: { url: string; method: string; body: unknown }) => unknown,
): Promise<TabClient> {
  const ws = new WebSocket(
    `ws://${FUNCTIONS_SUBDOMAIN}.localhost:${server.port}/ws?bearerToken=${BEARER_TOKEN}`,
  );
  const received: unknown[] = [];
  const registered = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();

  ws.onopen = () => ws.send(JSON.stringify({ type: 'registerHandler', tab }));
  let rejection = '';
  ws.onclose = (event) => {
    closed.resolve();
    // A rejected registration is followed by the server closing the socket.
    registered.reject(new Error(`${rejection} (closed with ${event.code})`));
  };
  ws.onerror = () => registered.reject(new Error('tab client websocket error'));
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (typeof message === 'string') {
      // Plain text status messages from the server.
      if (message.includes('Successfully set as handler')) registered.resolve();
      if (message.includes('Could not register')) rejection = message;
      return;
    }
    received.push(message);
    const response = respond(message.request);
    if (response !== undefined) {
      ws.send(JSON.stringify({ requestId: message.requestId, response }));
    }
  };

  const timer = setTimeout(() => registered.reject(new Error('registration timed out')), 5000);
  try {
    await registered.promise;
  } finally {
    clearTimeout(timer);
  }

  return {
    received,
    close: async () => {
      ws.close();
      await closed.promise;
    },
  };
}

/** Polls until `check` passes or the timeout is reached. */
export async function waitFor(check: () => boolean, timeoutMs = 3000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}
