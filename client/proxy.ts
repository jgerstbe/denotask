/**
 * Tab proxy: registers a tab on denotask `/ws` and forwards every request 1:1 to a local HTTP
 * server (method, path, query, headers, raw body; status, headers, raw body back).
 *
 *   deno task proxy --target http://localhost:3000 --tab my-app [--url ws://denotask.localhost:4505/ws]
 */
import type { ConsoleLevel, SimpleDenotaskResponse, WireRequest } from '../types.ts';
import { isTextType } from '../api/protocol.ts';
import { connectTab, DEFAULT_WS_URL, loadEnv, resolveToken } from './tabClient.ts';

/** Headers that only describe one connection and must not be forwarded. */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'te',
  'trailer',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
]);

function isHopByHop(name: string, connectionTokens: Set<string>) {
  return HOP_BY_HOP.has(name) || name.startsWith('proxy-') || connectionTokens.has(name);
}

function connectionTokens(value: string | null | undefined) {
  return new Set((value ?? '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean));
}

/** Target base plus the path and query of the incoming request. */
export function targetUrl(target: URL, incoming: URL) {
  const url = new URL(target);
  url.pathname = target.pathname.replace(/\/+$/, '') + incoming.pathname;
  url.search = incoming.search;
  return url;
}

/** Request headers for the target: hop-by-hop dropped, `host` from the target, `x-forwarded-*`. */
export function forwardHeaders(wire: WireRequest, incoming: URL) {
  const tokens = connectionTokens(wire.headers['connection']);
  const headers = new Headers();
  for (const [name, value] of Object.entries(wire.headers)) {
    const lower = name.toLowerCase();
    if (isHopByHop(lower, tokens)) continue;
    // fetch sets host and content-length itself and negotiates an encoding it can decode.
    if (lower === 'host' || lower === 'content-length' || lower === 'accept-encoding') continue;
    headers.set(name, value);
  }
  if (!headers.has('x-forwarded-host')) {
    headers.set('x-forwarded-host', wire.headers['host'] ?? incoming.host);
  }
  if (!headers.has('x-forwarded-proto')) {
    headers.set('x-forwarded-proto', incoming.protocol.replace(':', ''));
  }
  return headers;
}

const strictDecoder = new TextDecoder('utf-8', { fatal: true });

/** Turns the target's response into a tab response; the body keeps its exact bytes. */
export async function toTabResponse(response: Response): Promise<SimpleDenotaskResponse> {
  const tokens = connectionTokens(response.headers.get('connection'));
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of response.headers) {
    // fetch already decoded the body, so its length and encoding no longer apply.
    if (isHopByHop(name, tokens) || name === 'content-length' || name === 'content-encoding') {
      continue;
    }
    if (name === 'set-cookie') continue; // added below, one entry per cookie
    headers[name] = value;
  }
  const cookies = response.headers.getSetCookie();
  if (cookies.length) headers['set-cookie'] = cookies;
  const contentType = response.headers.get('content-type');
  const bytes = new Uint8Array(await response.arrayBuffer());
  // An empty body has no payload, so the server adds no content type the target did not send.
  const result: SimpleDenotaskResponse = { status: response.status, headers };
  if (contentType) result.mime = contentType;
  if (bytes.length === 0) return result;
  if (isTextType(contentType)) {
    try {
      result.payload = strictDecoder.decode(bytes);
      return result;
    } catch {
      // not valid UTF-8, sent as bytes below
    }
  }
  result.payload = bytes.toBase64();
  result.encoding = 'base64';
  return result;
}

const NO_BODY_METHODS = ['GET', 'HEAD'];

/** Forwards one wire request to `target`; an unreachable target gives a `502`. */
export async function forward(target: URL, wire: WireRequest): Promise<SimpleDenotaskResponse> {
  const incoming = new URL(wire.url);
  const method = wire.method.toUpperCase();
  try {
    const response = await fetch(targetUrl(target, incoming), {
      method,
      headers: forwardHeaders(wire, incoming),
      body: wire.bodyBase64 && !NO_BODY_METHODS.includes(method)
        ? Uint8Array.fromBase64(wire.bodyBase64)
        : undefined,
      redirect: 'manual',
    });
    return await toTabResponse(response);
  } catch (error) {
    const message = `Proxy target ${target.origin} failed: ${(error as Error).message ?? error}`;
    console.error(message);
    return { status: 502, mime: 'text/plain', payload: message };
  }
}

/** `--name value` or `--name=value` from the command line. */
export function flag(args: string[], name: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === `--${name}`) return args[i + 1];
    if (args[i].startsWith(`--${name}=`)) return args[i].slice(name.length + 3);
  }
  return undefined;
}

if (import.meta.main) {
  const env = await loadEnv();
  const args = Deno.args;
  const wsUrl = flag(args, 'url') || env('DENOTASK_WS_URL') || DEFAULT_WS_URL;
  const tab = flag(args, 'tab') || env('TAB_NAME');
  const targetRaw = flag(args, 'target') || env('PROXY_TARGET');
  const token = resolveToken(env);

  const usage =
    'Usage: deno task proxy --target http://localhost:3000 --tab my-app [--url ws://denotask.localhost:4505/ws]';
  if (!tab || !targetRaw) {
    console.error(
      `Set the tab name (--tab or TAB_NAME) and the target (--target or PROXY_TARGET).`,
    );
    console.error(usage);
    Deno.exit(1);
  }
  if (!token) {
    console.error('Set TAB_TOKEN (or TAB_TOKENS / ADMIN_API_KEYS in .env) to a server key.');
    Deno.exit(1);
  }
  let target: URL;
  try {
    target = new URL(targetRaw);
    if (target.protocol !== 'http:' && target.protocol !== 'https:') throw new Error();
  } catch {
    console.error(`Invalid target ${targetRaw}: expected an http(s) URL.`);
    Deno.exit(1);
  }

  console.log(`Proxying tab ${tab} to ${target.href}`);
  const client = connectTab({
    wsUrl,
    tab,
    token,
    reconnect: true,
    onRequest: async (request, requestId) => {
      const start = performance.now();
      const response = await forward(target, request);
      const url = new URL(request.url);
      const ms = Math.round(performance.now() - start);
      const line =
        `${request.method} ${url.pathname}${url.search} -> ${response.status} (${ms} ms)`;
      const level: ConsoleLevel = response.status >= 500
        ? 'error'
        : response.status >= 400
        ? 'warn'
        : 'info';
      console[level === 'info' ? 'log' : level](line);
      client.console(level, [line], requestId);
      return response;
    },
  });

  Deno.addSignalListener('SIGINT', () => client.close());
  Deno.exit(await client.done);
}
