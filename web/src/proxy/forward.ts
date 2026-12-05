import { base64ToBytes, bytesToBase64 } from '../lib/body';
import type { ConsoleLevel } from '../types/wire';
import type { SimpleDenotaskResponse, WireRequest } from '../runtime/worker/denotaskShim';

/**
 * Request/response mapping of the browser tab proxy. Mirrors `client/proxy.ts` (hop-by-hop
 * headers dropped, `x-forwarded-*` added, exact body bytes, text vs. base64 answers, `502` when the
 * target fails, one console line per request), with the limits of `fetch` in a browser:
 *
 * - Forbidden request headers (`host`, `cookie`, `origin`, `referer`, `sec-*`, ...) cannot be set
 *   and are dropped (cookies of the incoming request are therefore not forwarded).
 * - Only CORS-safelisted and `Access-Control-Expose-Headers` response headers are readable;
 *   `set-cookie` never is.
 * - The target must answer CORS (and the preflight, since forwarded headers are not
 *   safelisted); otherwise `fetch` fails with a `TypeError` that hides the reason -> `502`.
 * - Redirects: browsers expose a manual redirect only as an opaque response (status `0`, no
 *   `location`). The proxy therefore follows redirects by default; with `followRedirects: false`
 *   a redirect is answered with `502` and an explanation.
 */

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

/** Request headers a browser does not let scripts set (Fetch standard), besides `proxy-`/`sec-`. */
const FORBIDDEN_REQUEST = new Set([
  'accept-charset',
  'accept-encoding',
  'access-control-request-headers',
  'access-control-request-method',
  'connection',
  'content-length',
  'cookie',
  'cookie2',
  'date',
  'dnt',
  'expect',
  'host',
  'keep-alive',
  'origin',
  'referer',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'via',
]);

/** Methods `fetch` refuses. */
const FORBIDDEN_METHODS = new Set(['CONNECT', 'TRACE', 'TRACK']);

const NO_BODY_METHODS = new Set(['GET', 'HEAD']);

function isHopByHop(name: string, connectionTokens: Set<string>) {
  return HOP_BY_HOP.has(name) || name.startsWith('proxy-') || connectionTokens.has(name);
}

export function isForbiddenRequestHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return FORBIDDEN_REQUEST.has(lower) || lower.startsWith('proxy-') || lower.startsWith('sec-');
}

function connectionTokens(value: string | null | undefined) {
  return new Set(
    (value ?? '')
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean),
  );
}

/** Same list as `isTextType` in `api/protocol.ts`. */
export function isTextType(contentType: string | null | undefined): boolean {
  const mime = contentType?.split(';')[0]!.trim().toLowerCase() ?? '';
  return (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime.endsWith('+json') ||
    mime.endsWith('+xml') ||
    [
      'application/xml',
      'application/javascript',
      'application/x-www-form-urlencoded',
      'application/graphql',
      'application/x-ndjson',
    ].includes(mime)
  );
}

/** Target base plus the path and query of the incoming request. */
export function targetUrl(target: URL | string, incoming: URL): URL {
  const base = new URL(target);
  const url = new URL(base);
  url.pathname = base.pathname.replace(/\/+$/, '') + incoming.pathname;
  url.search = incoming.search;
  return url;
}

export interface ForwardedHeaders {
  headers: Record<string, string>;
  /** Forbidden headers of the incoming request that a browser cannot forward. */
  dropped: string[];
}

/**
 * Request headers for the target: hop-by-hop and browser-forbidden ones dropped, `x-forwarded-*`
 * added, then `overrides` applied (an empty override value removes the header).
 */
export function forwardHeaders(
  wire: WireRequest,
  incoming: URL,
  overrides: Record<string, string> = {},
): ForwardedHeaders {
  const lowerWire: Record<string, string> = {};
  for (const [name, value] of Object.entries(wire.headers)) lowerWire[name.toLowerCase()] = value;
  const tokens = connectionTokens(lowerWire['connection']);
  const headers: Record<string, string> = {};
  const dropped: string[] = [];
  for (const [lower, value] of Object.entries(lowerWire)) {
    if (isHopByHop(lower, tokens)) continue;
    // fetch sets these itself (like the CLI proxy, which also drops `accept-encoding`).
    if (lower === 'host' || lower === 'content-length' || lower === 'accept-encoding') continue;
    if (isForbiddenRequestHeader(lower)) {
      dropped.push(lower);
      continue;
    }
    headers[lower] = value;
  }
  headers['x-forwarded-host'] ??= lowerWire['host'] ?? incoming.host;
  headers['x-forwarded-proto'] ??= incoming.protocol.replace(':', '');
  for (const [name, value] of Object.entries(overrides)) {
    const lower = name.toLowerCase();
    if (value === '') delete headers[lower];
    else if (!isForbiddenRequestHeader(lower)) headers[lower] = value;
  }
  return { headers, dropped: dropped.sort() };
}

const strictDecoder = new TextDecoder('utf-8', { fatal: true });

/** Turns the target's (readable) response into a tab response; the body keeps its exact bytes. */
export async function toTabResponse(response: Response): Promise<SimpleDenotaskResponse> {
  const tokens = connectionTokens(response.headers.get('connection'));
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of response.headers) {
    // fetch already decoded the body, so its length and encoding no longer apply.
    if (isHopByHop(name, tokens) || name === 'content-length' || name === 'content-encoding') {
      continue;
    }
    // Browsers never expose `set-cookie` to scripts; skipped like in the CLI proxy, which sends
    // one array entry per cookie.
    if (name === 'set-cookie') continue;
    headers[name] = value;
  }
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
  result.payload = bytesToBase64(bytes);
  result.encoding = 'base64';
  return result;
}

export type ForwardFailure = 'network' | 'timeout' | 'redirect' | 'method';

export interface ForwardResult {
  response: SimpleDenotaskResponse;
  /** Set when the target was not reached (or its answer is unusable). */
  failure?: ForwardFailure;
  /** Final URL when the target redirected (`followRedirects`). */
  redirectedTo?: string;
  dropped: string[];
}

export interface ForwardOptions {
  overrides?: Record<string, string>;
  followRedirects?: boolean;
  /** Abort the target request after this many ms (`504`). */
  timeoutMs?: number;
  /** Stops the request (tab stopped); the result is then irrelevant. */
  signal?: AbortSignal;
  /** Origin of this page, quoted in the CORS hint. */
  origin?: string;
  fetch?: typeof fetch;
}

function textResponse(status: number, message: string): SimpleDenotaskResponse {
  return { status, mime: 'text/plain; charset=utf-8', payload: message };
}

/** The message of a failed `fetch` (`TypeError`: CORS, network, mixed content, PNA). */
export function networkErrorMessage(target: string, detail: string, origin?: string): string {
  return [
    `Proxy target ${target} failed: ${detail}`,
    'The browser blocked the request or the target is unreachable. Check that the target is ' +
      `running and answers CORS requests from ${origin ?? 'this page'}, including the preflight ` +
      '(Access-Control-Allow-Origin, -Methods and -Headers; Access-Control-Allow-Private-Network ' +
      'when the page is served over https). The browser console shows the exact reason.',
  ].join('\n');
}

function combineSignals(signals: (AbortSignal | undefined)[]): AbortSignal | undefined {
  const list = signals.filter((s): s is AbortSignal => !!s);
  if (list.length <= 1) return list[0];
  return AbortSignal.any(list);
}

/** Forwards one wire request to `target` (never throws). */
export async function forward(
  target: string,
  wire: WireRequest,
  options: ForwardOptions = {},
): Promise<ForwardResult> {
  const { overrides, followRedirects = true, timeoutMs, signal, origin } = options;
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const incoming = new URL(wire.url);
  const method = wire.method.toUpperCase();
  const { headers, dropped } = forwardHeaders(wire, incoming, overrides);
  const targetOrigin = new URL(target).origin;
  if (FORBIDDEN_METHODS.has(method)) {
    return {
      response: textResponse(501, `The browser proxy cannot send ${method} requests.`),
      failure: 'method',
      dropped,
    };
  }
  const timeout = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined;
  let response: Response;
  try {
    response = await doFetch(targetUrl(target, incoming), {
      method,
      headers,
      body:
        wire.bodyBase64 && !NO_BODY_METHODS.has(method)
          ? base64ToBytes(wire.bodyBase64)
          : undefined,
      redirect: followRedirects ? 'follow' : 'manual',
      credentials: 'omit',
      mode: 'cors',
      cache: 'no-store',
      signal: combineSignals([signal, timeout]),
    });
  } catch (error) {
    const err = error as Error;
    if (timeout?.aborted && !signal?.aborted) {
      return {
        response: textResponse(504, `Proxy target ${targetOrigin} did not answer in time.`),
        failure: 'timeout',
        dropped,
      };
    }
    return {
      response: textResponse(
        502,
        networkErrorMessage(targetOrigin, err?.message ?? String(err), origin),
      ),
      failure: 'network',
      dropped,
    };
  }
  if (response.type === 'opaqueredirect' || response.status === 0) {
    return {
      response: textResponse(
        502,
        `Proxy target ${targetOrigin} answered with a redirect. Browsers hide redirect responses ` +
          '(status and Location) from scripts; enable "follow redirects" for this proxy or use ' +
          'the CLI proxy (deno task proxy) to pass redirects through.',
      ),
      failure: 'redirect',
      dropped,
    };
  }
  try {
    const result: ForwardResult = { response: await toTabResponse(response), dropped };
    if (response.redirected && response.url) result.redirectedTo = response.url;
    return result;
  } catch (error) {
    return {
      response: textResponse(
        502,
        `Proxy target ${targetOrigin} failed while sending the body: ${(error as Error)?.message ?? error}`,
      ),
      failure: 'network',
      dropped,
    };
  }
}

/** The console line of one proxied request (same format and levels as the CLI proxy). */
export function consoleLine(
  wire: WireRequest,
  status: number,
  ms: number,
  redirectedTo?: string,
): { level: ConsoleLevel; line: string } {
  const url = new URL(wire.url);
  const extra = redirectedTo ? `, redirected to ${redirectedTo}` : '';
  const line = `${wire.method} ${url.pathname}${url.search} -> ${status} (${ms} ms${extra})`;
  const level: ConsoleLevel = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
  return { level, line };
}

/** Response headers a target needs so this page can proxy to it. */
export function corsHeaderExample(origin: string): string {
  return [
    `Access-Control-Allow-Origin: ${origin}`,
    'Access-Control-Allow-Methods: *',
    'Access-Control-Allow-Headers: *',
    'Access-Control-Expose-Headers: *',
    'Access-Control-Allow-Private-Network: true',
  ].join('\n');
}
