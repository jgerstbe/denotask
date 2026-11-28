import { load as loadDotenv } from '@std/dotenv';
import { DenotaskRequest, HttpMethod } from '../types.ts';
import { handleLocalTask, taskExists } from './handleTask.ts';
import { handleTabTask } from './handleTab.ts';
import { WebSocketServer } from './WebSocketServer.ts';

// Read .env without exporting it, so unknown keys in the file need no env permission.
// Real environment variables take precedence over values from .env.
const dotenv = await loadDotenv();
const env = (key: string) => Deno.env.get(key) ?? dotenv[key];

const HOSTNAME = env('HOSTNAME') || '127.0.0.1';
const PORT = Number(env('PORT')) || 4505;
const FUNCTIONS_SUBDOMAIN = env('FUNCTIONS_SUBDOMAIN') || 'denotask';
const LOCAL_TASK_DIR = env('LOCAL_TASK_DIR') || 'examples';
// Comma separated list of bearer tokens tab clients may use on /ws. Unset disables tab handlers.
const TAB_TOKENS = (env('TAB_TOKENS') ?? '').split(',').map((t) => t.trim()).filter(Boolean);
const IPC_URL = `${HOSTNAME}:${PORT}/ws`;
// Tabs share the task namespace, so a tab may not take the name of a local task folder.
const WSS = new WebSocketServer(IPC_URL, (name) => taskExists(LOCAL_TASK_DIR, name));

if (TAB_TOKENS.length === 0) {
  console.warn('TAB_TOKENS is not set, tab handlers are disabled.');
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

async function route(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = decodeURIComponent(url.pathname);
  const taskUrl = decodeURIComponent(url.host.split('.')[0]);
  const isRootUrl = url.host.split('.')[0] === FUNCTIONS_SUBDOMAIN; //TODO sollte ich hier die komplette baseUrl testen?
  const isWsUrl = isRootUrl && path === '/ws';
  const isTaskUrl = url.host.split('.')[1] === FUNCTIONS_SUBDOMAIN;
  const isIpcUrl = url.host + url.pathname === IPC_URL;
  if (!isTaskUrl && !isWsUrl && !isIpcUrl) {
    return new Response('Not a denotask subdomain.', { status: 404 });
  }

  const denotaskRequest: DenotaskRequest = {
    body: request.body ? await request.json() : undefined,
    url,
    headers: request.headers,
    method: request.method as HttpMethod,
  };

  if (isTaskUrl) {
    // A local task folder always wins over a tab handler, also if it was created after the tab
    // registered.
    const isTab = WSS.getHandlingClient(taskUrl) && !(await taskExists(LOCAL_TASK_DIR, taskUrl));
    if (isTab) return handleTabTask(WSS, denotaskRequest, taskUrl);
    return handleLocalTask(WSS, denotaskRequest, LOCAL_TASK_DIR, taskUrl);
  }

  if (isIpcUrl) {
    const clientId = url.searchParams.get('clientId');
    const key = url.searchParams.get('key');
    if (clientId && key) return WSS.upgradeAndHandleIpc(request, clientId, key);
  }
  if (TAB_TOKENS.length === 0) {
    return new Response('Tab handlers are disabled, TAB_TOKENS is not set.', { status: 503 });
  }
  const authResponse = bearerAuth(denotaskRequest, TAB_TOKENS);
  if (authResponse) return authResponse;
  if (isWsUrl) return WSS.upgradeAndHandleWs(request);

  return new Response(null, { status: 500 });
}

function bearerAuth(denotaskRequest: DenotaskRequest, tokens: string[]) {
  let authToken;
  try {
    authToken = denotaskRequest.headers.get('Authorization')!.split(' ')[1];
  } catch {
    authToken = denotaskRequest.url.searchParams.get('bearerToken');
  }
  if (!authToken) return new Response('Missing Authorization.', { status: 401 });
  if (!tokens.includes(authToken)) return new Response(null, { status: 403 });
}
