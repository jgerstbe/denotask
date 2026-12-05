import { load as loadDotenv } from '@std/dotenv';
import { LogTarget } from '../types.ts';
import { handleLocalTask, taskExists } from './handleTask.ts';
import { handleTabTask } from './handleTab.ts';
import { WebSocketServer } from './WebSocketServer.ts';
import { LogHub } from './LogHub.ts';
import {
  bearerToken,
  BodyTooLargeError,
  DEFAULT_MAX_BODY_BYTES,
  requestForLog,
  responseForLog,
  safeEqual,
  toWireRequest,
} from './protocol.ts';

// Read .env without exporting it, so unknown keys in the file need no env permission.
// Real environment variables take precedence over values from .env.
const dotenv = await loadDotenv();
const env = (key: string) => Deno.env.get(key) ?? dotenv[key];
const list = (value: string | undefined) =>
  (value ?? '').split(',').map((t) => t.trim()).filter(Boolean);

const HOSTNAME = env('HOSTNAME') || '127.0.0.1';
const PORT = Number(env('PORT')) || 4505;
const FUNCTIONS_SUBDOMAIN = env('FUNCTIONS_SUBDOMAIN') || 'denotask';
const LOCAL_TASK_DIR = env('LOCAL_TASK_DIR') || 'examples';
// Comma separated list of bearer tokens tab clients may use on /ws.
const TAB_TOKENS = list(env('TAB_TOKENS'));
// Comma separated list of admin keys: /logs, and also accepted on /ws.
const ADMIN_API_KEYS = list(env('ADMIN_API_KEYS'));
// Unset disables tab handlers.
const WS_TOKENS = [...TAB_TOKENS, ...ADMIN_API_KEYS];
const TASK_TIMEOUT_MS = Number(env('TASK_TIMEOUT_MS')) > 0 ? Number(env('TASK_TIMEOUT_MS')) : 5000;
// Request bodies of functions and tabs above this size are answered with 413.
const MAX_BODY_BYTES = Number(env('MAX_BODY_BYTES')) > 0
  ? Number(env('MAX_BODY_BYTES'))
  : DEFAULT_MAX_BODY_BYTES;
const IPC_URL = `${HOSTNAME}:${PORT}/ws`;
const LOGS = new LogHub();
// Tabs share the task namespace, so a tab may not take the name of a local task folder.
const WSS = new WebSocketServer(IPC_URL, (name) => taskExists(LOCAL_TASK_DIR, name), LOGS);

if (WS_TOKENS.length === 0) {
  console.warn('TAB_TOKENS and ADMIN_API_KEYS are not set, tab handlers are disabled.');
}
if (ADMIN_API_KEYS.length === 0) {
  console.warn('ADMIN_API_KEYS is not set, the /logs stream is disabled.');
}

Deno.serve({
  hostname: HOSTNAME,
  port: PORT,
  onListen: () => console.log(`Denotask server is running on http://${HOSTNAME}:${PORT}/`),
}, async (request) => {
  const started = performance.now();
  const response = await route(request);
  const url = new URL(request.url);
  const ms = Math.round(performance.now() - started);
  // Internal IPC upgrades from spawned task processes are not logged.
  const isIpcUpgrade = url.host + url.pathname === IPC_URL && url.searchParams.has('clientId');
  if (!isIpcUpgrade) {
    console.log(`${request.method} ${url.host}${url.pathname} -> ${response.status} (${ms} ms)`);
  }
  return response;
});

function route(request: Request): Response | Promise<Response> {
  const url = new URL(request.url);
  const path = decodeURIComponent(url.pathname);
  const taskUrl = decodeURIComponent(url.host.split('.')[0]);
  const isRootUrl = url.host.split('.')[0] === FUNCTIONS_SUBDOMAIN; //TODO sollte ich hier die komplette baseUrl testen?
  const isWsUrl = isRootUrl && path === '/ws';
  const isLogsUrl = isRootUrl && path === '/logs';
  const isTaskUrl = url.host.split('.')[1] === FUNCTIONS_SUBDOMAIN;
  const isIpcUrl = url.host + url.pathname === IPC_URL;
  if (!isTaskUrl && !isWsUrl && !isLogsUrl && !isIpcUrl) {
    return new Response('Not a denotask subdomain.', { status: 404 });
  }

  if (isTaskUrl) return handleTaskOrTab(request, url, taskUrl);

  if (isIpcUrl) {
    const clientId = url.searchParams.get('clientId');
    const key = url.searchParams.get('key');
    if (clientId && key) return WSS.upgradeAndHandleIpc(request, clientId, key);
  }

  if (isLogsUrl) {
    if (ADMIN_API_KEYS.length === 0) {
      return new Response('The log stream is disabled, ADMIN_API_KEYS is not set.', {
        status: 503,
      });
    }
    return bearerAuth(request, ADMIN_API_KEYS) ??
      upgradeOr426(request, (r) => LOGS.subscribe(r));
  }

  if (WS_TOKENS.length === 0) {
    return new Response(
      'Tab handlers are disabled, TAB_TOKENS and ADMIN_API_KEYS are not set.',
      { status: 503 },
    );
  }
  const authResponse = bearerAuth(request, WS_TOKENS);
  if (authResponse) return authResponse;
  if (isWsUrl) return upgradeOr426(request, (r) => WSS.upgradeAndHandleWs(r));

  return new Response(null, { status: 500 });
}

async function handleTaskOrTab(request: Request, url: URL, name: string): Promise<Response> {
  const traceId = crypto.randomUUID();
  const started = performance.now();
  let wireRequest;
  try {
    wireRequest = await toWireRequest(request, url, MAX_BODY_BYTES);
  } catch (error) {
    if (!(error instanceof BodyTooLargeError)) throw error;
    return new Response(error.message, {
      status: 413,
      headers: { 'X-DENOTASK-TRACE-ID': traceId },
    });
  }
  // A local task folder always wins over a tab handler, also if it was created after the tab
  // registered.
  const isTab = WSS.getHandlingClient(name) && !(await taskExists(LOCAL_TASK_DIR, name));
  const target: LogTarget = { kind: isTab ? 'tab' : 'task', name };
  LOGS.publish({
    type: 'request',
    traceId,
    ts: Date.now(),
    target,
    request: requestForLog(wireRequest),
  });

  const options = { traceId, timeoutMs: TASK_TIMEOUT_MS };
  const response = isTab
    ? await handleTabTask(WSS, wireRequest, name, options)
    : await handleLocalTask(WSS, wireRequest, LOCAL_TASK_DIR, name, options);

  if (LOGS.active) {
    const durationMs = Math.round(performance.now() - started);
    const copy = response.clone();
    responseForLog(copy).then((details) =>
      LOGS.publish({ type: 'response', traceId, ts: Date.now(), target, ...details, durationMs })
    ).catch((error) => console.error(`[LOGS] ${traceId} could not log the response:`, error));
  }
  return response;
}

function upgradeOr426(request: Request, upgrade: (request: Request) => Response) {
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
    return new Response('Expected a WebSocket upgrade.', { status: 426 });
  }
  return upgrade(request);
}

/**
 * Accepts `Authorization: Bearer <token>` or the bearer entry of `Sec-WebSocket-Protocol` (browser
 * WebSockets). Tokens in the URL are not accepted, they would end up in proxy access logs.
 */
function bearerAuth(request: Request, tokens: string[]) {
  const authToken = bearerToken(request);
  if (!authToken) return new Response('Missing Authorization.', { status: 401 });
  if (!tokens.some((token) => safeEqual(token, authToken))) {
    return new Response(null, { status: 403 });
  }
}
