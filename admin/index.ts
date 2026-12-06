import { type AdminConfig, buildConfig, coreRootUrl, loadEnv, publicUrls } from './config.ts';
import { FunctionStore, HttpError, MAX_FILE_SIZE } from './files.ts';
import { createCoreClient, proxyWebSocket } from './proxy.ts';
import { parseSendRequest, send } from './send.ts';
import { DENOTASK_DTS } from './dts.ts';
import { serveStatic } from './static.ts';
import { authorizationToken, bearerToken, safeEqual } from '../api/protocol.ts';

// The admin server is a separate process from the core runtime (api/index.ts): it serves the web
// UI, edits function folders in LOCAL_TASK_DIR and talks to the core only over HTTP/WebSocket.
let config: AdminConfig;
try {
  config = buildConfig(await loadEnv());
} catch (error) {
  console.error(`Invalid configuration: ${(error as Error).message}`);
  Deno.exit(1);
}
const store = new FunctionStore(config.functionsDir);
const coreClient = createCoreClient(config.core);

if (config.apiKeys.length === 0) {
  console.warn('ADMIN_API_KEYS is not set, the admin API answers 503.');
}

Deno.serve({
  hostname: config.hostname,
  port: config.port,
  onListen: () =>
    console.log(
      `Denotask admin is running on http://${config.hostname}:${config.port}/ ` +
        `(core ${coreRootUrl(config.core)} via ${config.core.connect}, ` +
        (config.publicBaseUrl ? `public ${publicUrls(config).coreUrl}, ` : '') +
        `functions in ${config.functionsDir})`,
    ),
}, async (request) => {
  const started = performance.now();
  const url = new URL(request.url);
  let response: Response;
  try {
    response = await route(request, url);
  } catch (error) {
    if (error instanceof HttpError) {
      response = json({ error: error.message }, error.status);
    } else {
      console.error(`[ADMIN] ${request.method} ${url.pathname} failed:`, error);
      response = json({ error: 'Internal Server Error' }, 500);
    }
  }
  if (url.pathname.startsWith('/api/') || response.status >= 400) {
    const ms = Math.round(performance.now() - started);
    console.log(`[ADMIN] ${request.method} ${url.pathname} -> ${response.status} (${ms} ms)`);
  }
  return response;
});

function route(request: Request, url: URL): Promise<Response> | Response {
  // The admin is the admin surface: its WebSocket proxies take only ADMIN_API_KEYS (browsers send
  // the key in Sec-WebSocket-Protocol), tab tokens connect to the core directly.
  if (url.pathname === '/ws' || url.pathname === '/logs') {
    return authenticate(bearerToken(request)) ??
      proxyWebSocket(request, url, config.core, coreClient);
  }
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    return authenticate(authorizationToken(request)) ?? api(request, url);
  }
  return serveStatic(request, url, config.webDir);
}

function authenticate(token: string | undefined): Response | undefined {
  if (config.apiKeys.length === 0) {
    return json({ error: 'The admin API is disabled, ADMIN_API_KEYS is not set.' }, 503);
  }
  if (!token) return json({ error: 'Missing Authorization.' }, 401);
  if (!config.apiKeys.some((key) => safeEqual(key, token))) {
    return json({ error: 'Invalid API key.' }, 403);
  }
}

async function api(request: Request, url: URL): Promise<Response> {
  const { method } = request;
  // Raw segments, so an encoded "/" inside a file path is decoded only after splitting off the
  // function name.
  const [, , resource, rawName, sub, ...rest] = url.pathname.split('/');
  const name = rawName === undefined ? undefined : decode(rawName);

  if (resource === 'config' && rawName === undefined) {
    if (method !== 'GET') throw methodNotAllowed();
    return json({
      functionsSubdomain: config.core.functionsSubdomain,
      ...publicUrls(config),
      timeoutMs: config.timeoutMs,
      functionsDir: config.functionsDir,
    });
  }

  if (resource === 'types' && rawName === undefined) {
    if (method !== 'GET') throw methodNotAllowed();
    return new Response(DENOTASK_DTS, {
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }

  if (resource === 'send' && rawName === undefined) {
    if (method !== 'POST') throw methodNotAllowed();
    const input = parseSendRequest(await readJson(request));
    return json(await send(input, config.core, coreClient, config.timeoutMs));
  }

  if (resource === 'functions') {
    if (name === undefined || (name === '' && sub === undefined)) {
      if (method === 'GET') return json(await store.listFunctions());
      if (method === 'POST') {
        const body = await readJson(request) as { name?: unknown };
        if (typeof body?.name !== 'string') throw new HttpError(400, '"name" is required.');
        await store.createFunction(body.name);
        return json({ name: body.name }, 201);
      }
      throw methodNotAllowed();
    }
    if (sub === undefined) {
      if (method !== 'DELETE') throw methodNotAllowed();
      await store.deleteFunction(name);
      return new Response(null, { status: 204 });
    }
    if (sub === 'files') {
      if (rest.length === 0 || (rest.length === 1 && rest[0] === '')) {
        if (method !== 'GET') throw methodNotAllowed();
        return json(await store.listFiles(name));
      }
      return fileRoute(request, url, name, decode(rest.join('/')));
    }
  }

  throw new HttpError(404, 'Unknown API route.');
}

async function fileRoute(request: Request, url: URL, name: string, path: string) {
  switch (request.method) {
    case 'GET':
      return new Response(await store.readFile(name, path), {
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    case 'PUT':
      return json(await store.writeFile(name, path, await readLimited(request, MAX_FILE_SIZE)));
    case 'DELETE':
      await store.deleteFile(name, path);
      return new Response(null, { status: 204 });
    case 'POST': {
      const renameTo = url.searchParams.get('renameTo');
      if (!renameTo) throw new HttpError(400, '"renameTo" is required.');
      await store.renameFile(name, path, renameTo);
      return json({ path: renameTo });
    }
    default:
      throw methodNotAllowed();
  }
}

/** Reads the body, failing with `413` as soon as it is larger than `limit` bytes. */
async function readLimited(request: Request, limit: number): Promise<Uint8Array> {
  const tooLarge = () => new HttpError(413, 'File is larger than 1 MB.');
  if (Number(request.headers.get('content-length')) > limit) throw tooLarge();
  if (!request.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.length;
    if (size > limit) throw tooLarge();
    chunks.push(chunk);
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

async function readJson(request: Request): Promise<unknown> {
  const bytes = await readLimited(request, 16 * MAX_FILE_SIZE);
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new HttpError(400, 'Invalid JSON body.');
  }
}

function decode(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new HttpError(400, 'Invalid URL encoding.');
  }
}

function methodNotAllowed() {
  return new HttpError(405, 'Method Not Allowed');
}

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}
