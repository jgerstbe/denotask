import { resolve, toFileUrl } from '@std/path';
import type { LogEvent, WireRequest } from '../../types.ts';

export const BEARER_TOKEN = `e2e-${crypto.randomUUID()}`;
export const ADMIN_KEY = `e2e-admin-${crypto.randomUUID()}`;
export const FUNCTIONS_SUBDOMAIN = 'denotask';

/**
 * A WebSocket endpoint with its auth: `options` is either the subprotocol list a browser offers
 * (`wsAuthProtocols`) or Deno's `{ headers }` with an `Authorization` header (CLI clients).
 */
export type WsTarget = {
  url: string;
  options?: string[] | { headers: Record<string, string> };
};

/** Auth like the CLI clients: `Authorization: Bearer <token>`. */
export const bearerHeader = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });

export function openWs(target: WsTarget): WebSocket {
  return new WebSocket(target.url, target.options);
}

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
  // Relative imports between files of a multi-file task keep working.
  await Deno.writeTextFile(`${dir}/specifier/lib.ts`, `export const suffix = ' ok';\n`);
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
  payload: {
    name: request.url.searchParams.get('name'),
    method: request.method,
    body: request.body,
    bodyBase64: request.bodyBase64,
    header: request.headers.get('x-test'),
    isHeaders: request.headers instanceof Headers,
  },
}));`,
    ],
    // Sends the request body back as raw bytes with custom headers.
    mirror: [
      'index.ts',
      `import { handleRequest } from '${handler}';
handleRequest((request) => ({
  status: 201,
  mime: request.headers.get('content-type') ?? 'application/octet-stream',
  headers: { 'x-custom': 'yes', 'cache-control': 'no-store' },
  payload: request.bodyBase64 ?? '',
  encoding: 'base64',
}));`,
    ],
    bytes: [
      'index.ts',
      `import { handleRequest } from '${handler}';
handleRequest(() => ({ status: 200, payload: new Uint8Array([0, 1, 2, 255]) }));`,
    ],
    chatty: [
      'index.ts',
      `import { handleRequest } from '${handler}';
console.log('booting');
handleRequest((request) => {
  console.info('got', request.method);
  console.warn({ deep: { value: 42 } });
  console.error('bad', 1);
  console.debug('dbg');
  return { status: 200, mime: 'text/plain', payload: 'chatty' };
});`,
    ],
    // Uses the stable `denotask` specifier instead of a path to api/handler.ts.
    specifier: [
      'index.ts',
      `import { handleRequest, HttpStatus, type DenotaskRequest } from 'denotask';
import { suffix } from './lib.ts';
handleRequest((request: DenotaskRequest) => ({
  status: HttpStatus.OK,
  mime: 'text/plain',
  payload: 'specifier ' + request.method + suffix,
}));`,
    ],
    'js-only': [
      'index.js',
      `import { handleRequest } from '${handler}';
handleRequest(async (request) => ({ status: 200, mime: 'text/plain', payload: 'js ' + request.url.searchParams.get('name') }));`,
    ],
    // Answers, but keeps the process alive with an interval.
    linger: [
      'index.ts',
      `import { handleRequest } from '${handler}';
handleRequest(() => {
  setInterval(() => console.log('still here'), 100);
  return { status: 200, mime: 'text/plain', payload: 'answered' };
});`,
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
 * `tabTokens: null` starts it without TAB_TOKENS, `adminKeys: null` without ADMIN_API_KEYS.
 */
export async function startServer(
  localTaskDir: string,
  {
    tabTokens = `other-token,${BEARER_TOKEN}`,
    adminKeys = ADMIN_KEY,
    timeoutMs,
    hostname,
    port,
    maxBodyBytes,
  }: {
    /** Fixed port, for example to restart a server; default a free one. */
    port?: number;
    tabTokens?: string | null;
    adminKeys?: string | null;
    timeoutMs?: number;
    /** MAX_BODY_BYTES, default the server's default. */
    maxBodyBytes?: number;
    /** Bind address, default `localhost`. */
    hostname?: string;
  } = {},
): Promise<TestServer> {
  port ??= freePort();
  const config = JSON.parse(await Deno.readTextFile(resolve(ROOT, 'deno.json')));
  const args = (config.tasks.start as string).split(/\s+/).slice(1); // drop leading "deno"

  const child = new Deno.Command(Deno.execPath(), {
    args,
    cwd: ROOT,
    env: {
      HOSTNAME: hostname ?? 'localhost',
      PORT: String(port),
      FUNCTIONS_SUBDOMAIN,
      LOCAL_TASK_DIR: localTaskDir,
      // Empty instead of unset, so a TAB_TOKENS from a local .env does not leak in.
      TAB_TOKENS: tabTokens ?? '',
      ADMIN_API_KEYS: adminKeys ?? '',
      TASK_TIMEOUT_MS: timeoutMs ? String(timeoutMs) : '',
      MAX_BODY_BYTES: maxBodyBytes ? String(maxBodyBytes) : '',
      NO_COLOR: '1',
    },
    stdin: 'null',
    stdout: 'piped',
    stderr: 'piped',
  }).spawn();

  const { logs, collecting } = await collectUntilReady(child, 'Denotask server is running on');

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

export type TestAdmin = {
  port: number;
  logs: string[];
  /** `http://127.0.0.1:<port><path>` */
  url: (path?: string) => string;
  stop: () => Promise<void>;
};

/**
 * Starts the admin server through `deno task start:admin` (admin/launch.ts, which spawns
 * admin/index.ts with write access to `localTaskDir` only) against the core `server`.
 * `adminKeys: null` starts it without ADMIN_API_KEYS.
 */
export async function startAdmin(
  server: TestServer,
  localTaskDir: string,
  { adminKeys = ADMIN_KEY, webDir, coreHostname = '127.0.0.1' }: {
    adminKeys?: string | null;
    webDir: string;
    coreHostname?: string;
  },
): Promise<TestAdmin> {
  const port = freePort();
  const config = JSON.parse(await Deno.readTextFile(resolve(ROOT, 'deno.json')));
  const args = (config.tasks['start:admin'] as string).split(/\s+/).slice(1);
  const child = new Deno.Command(Deno.execPath(), {
    args,
    cwd: ROOT,
    env: {
      ADMIN_HOSTNAME: '127.0.0.1',
      ADMIN_PORT: String(port),
      ADMIN_API_KEYS: adminKeys ?? '',
      ADMIN_WEB_DIR: webDir,
      HOSTNAME: coreHostname,
      PORT: String(server.port),
      FUNCTIONS_SUBDOMAIN,
      LOCAL_TASK_DIR: localTaskDir,
      TASK_TIMEOUT_MS: '',
      NO_COLOR: '1',
    },
    stdin: 'null',
    stdout: 'piped',
    stderr: 'piped',
  }).spawn();
  const { logs, collecting } = await collectUntilReady(child, 'Denotask admin is running on');
  return {
    port,
    logs,
    url: (path = '/') => `http://127.0.0.1:${port}${path}`,
    stop: async () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // already exited
      }
      await child.status;
      await Promise.race([collecting, new Promise((r) => setTimeout(r, 2000))]);
    },
  };
}

function collectLines(child: Deno.ChildProcess, onLine: (line: string) => void = () => {}) {
  const logs: string[] = [];
  const collect = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
      for (const line of chunk.split('\n')) {
        if (!line) continue;
        logs.push(line);
        onLine(line);
      }
    }
  };
  const collecting = Promise.all([collect(child.stdout), collect(child.stderr)]);
  return { logs, collecting };
}

async function collectUntilReady(child: Deno.ChildProcess, readyLine: string) {
  const ready = Promise.withResolvers<void>();
  const { logs, collecting } = collectLines(child, (line) => {
    if (line.includes(readyLine)) ready.resolve();
  });
  child.status.then((s) => ready.reject(new Error(`process exited early (${s.code})`)));
  const timer = setTimeout(() => ready.reject(new Error('process did not start in 15s')), 15000);
  try {
    await ready.promise;
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${logs.join('\n')}`);
  } finally {
    clearTimeout(timer);
  }
  return { logs, collecting };
}

function freePort(): number {
  const listener = Deno.listen({ hostname: '127.0.0.1', port: 0 });
  const { port } = listener.addr as Deno.NetAddr;
  listener.close();
  return port;
}

export type TabClient = {
  received: unknown[];
  send: (packet: unknown) => void;
  close: () => Promise<void>;
};

/**
 * Connects a tab handler like client/client.ts does.
 * `respond` returns the response for a request, or `undefined` to never answer.
 */
export function connectTabClient(
  server: TestServer,
  tab: string,
  respond: (request: WireRequest, requestId: string) => unknown,
  token = BEARER_TOKEN,
): Promise<TabClient> {
  return connectTabClientAt(
    {
      url: `ws://${FUNCTIONS_SUBDOMAIN}.localhost:${server.port}/ws`,
      options: bearerHeader(token),
    },
    tab,
    respond,
  );
}

/** Like `connectTabClient`, with any WebSocket endpoint and auth. */
export async function connectTabClientAt(
  target: WsTarget,
  tab: string,
  respond: (request: WireRequest, requestId: string) => unknown,
): Promise<TabClient> {
  const ws = openWs(target);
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
    const response = respond(message.request, message.requestId);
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
    send: (packet) => ws.send(JSON.stringify(packet)),
    close: async () => {
      ws.close();
      await closed.promise;
    },
  };
}

export type LogClient = {
  events: LogEvent[];
  /** The subprotocol the server selected. */
  protocol: string;
  close: () => Promise<void>;
};

/** Subscribes to the `/logs` stream and resolves once the `hello` event arrived. */
export function connectLogs(server: TestServer, key = ADMIN_KEY): Promise<LogClient> {
  return connectLogsAt({
    url: `ws://${FUNCTIONS_SUBDOMAIN}.localhost:${server.port}/logs`,
    options: bearerHeader(key),
  });
}

/** Like `connectLogs`, with any WebSocket endpoint and auth. */
export async function connectLogsAt(target: WsTarget): Promise<LogClient> {
  const ws = openWs(target);
  const events: LogEvent[] = [];
  const hello = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data) as LogEvent;
    events.push(message);
    if (message.type === 'hello') hello.resolve();
  };
  ws.onerror = () => hello.reject(new Error('log stream websocket error'));
  ws.onclose = () => {
    closed.resolve();
    hello.reject(new Error('log stream closed'));
  };
  const timer = setTimeout(() => hello.reject(new Error('no hello on /logs')), 5000);
  try {
    await hello.promise;
  } finally {
    clearTimeout(timer);
  }
  return {
    events,
    protocol: ws.protocol,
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

export type TestProxy = {
  logs: string[];
  status: Promise<Deno.CommandStatus>;
  /** Sends `signal` (default `SIGINT`, like Ctrl+C) and waits for the exit. */
  stop: (signal?: Deno.Signal) => Promise<Deno.CommandStatus>;
};

/**
 * Starts the tab proxy (client/proxy.ts) with exactly the permissions of the `proxy` task in
 * deno.json and waits for the registration, or for the exit when `expectExit` is set.
 */
export async function startProxy(
  server: TestServer,
  { tab, target, token = BEARER_TOKEN, expectExit = false }: {
    tab: string;
    target: string;
    token?: string;
    expectExit?: boolean;
  },
): Promise<TestProxy> {
  const config = JSON.parse(await Deno.readTextFile(resolve(ROOT, 'deno.json')));
  const args = (config.tasks.proxy as string).split(/\s+/).slice(1);
  const child = new Deno.Command(Deno.execPath(), {
    args: [...args, '--tab', tab, '--target', target],
    cwd: ROOT,
    env: {
      DENOTASK_WS_URL: `ws://${FUNCTIONS_SUBDOMAIN}.localhost:${server.port}/ws`,
      TAB_TOKEN: token,
      NO_COLOR: '1',
    },
    stdin: 'null',
    stdout: 'piped',
    stderr: 'piped',
  }).spawn();
  const status = child.status;
  if (expectExit) {
    const { logs, collecting } = collectLines(child);
    await Promise.all([status, collecting]);
    return { logs, status, stop: () => status };
  }
  const { logs, collecting } = await collectUntilReady(child, 'Registered as tab');
  return {
    logs,
    status,
    stop: async (signal = 'SIGINT') => {
      try {
        child.kill(signal);
      } catch {
        // already exited
      }
      const result = await status;
      await Promise.race([collecting, new Promise((r) => setTimeout(r, 2000))]);
      return result;
    },
  };
}
