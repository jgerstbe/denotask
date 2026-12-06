import {
  HttpStatus,
  LogRequestEvent,
  LogResponseEvent,
  SimpleDenotaskResponse,
  WireRequest,
} from '../types.ts';

/** Bodies in `/logs` events are cut to this many bytes. */
export const LOG_BODY_LIMIT = 64 * 1024;

const decoder = new TextDecoder();
const strictDecoder = new TextDecoder('utf-8', { fatal: true });

export function isJsonType(contentType: string | null) {
  const mime = contentType?.split(';')[0].trim().toLowerCase() ?? '';
  return mime === 'application/json' || mime.endsWith('+json');
}

export function isTextType(contentType: string | null) {
  const mime = contentType?.split(';')[0].trim().toLowerCase() ?? '';
  return mime.startsWith('text/') || isJsonType(mime) || mime.endsWith('+xml') ||
    [
      'application/xml',
      'application/javascript',
      'application/x-www-form-urlencoded',
      'application/graphql',
      'application/x-ndjson',
    ].includes(mime);
}

/** Default limit for request bodies of functions and tabs (`MAX_BODY_BYTES`). */
export const DEFAULT_MAX_BODY_BYTES = 10 * 1024 * 1024;

/** A request body above the limit; answered with `413`. */
export class BodyTooLargeError extends Error {
  constructor(readonly limit: number) {
    super(`Request body is larger than ${limit} bytes.`);
  }
}

/**
 * Reads an incoming HTTP request into the wire format. Never throws on odd bodies:
 * JSON content types are parsed (falling back to text), text-like ones become a string, a body
 * without content type is tried as JSON and then as UTF-8 text, everything else only has
 * `bodyBase64`. A body larger than `maxBodyBytes` throws `BodyTooLargeError`, checked against
 * `content-length` first and again while reading.
 */
export async function toWireRequest(
  request: Request,
  url: URL,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
): Promise<WireRequest> {
  const wire: WireRequest = {
    url: url.href,
    method: request.method,
    headers: Object.fromEntries(request.headers),
  };
  if (!request.body) return wire;
  const bytes = await readBody(request, maxBodyBytes);
  if (bytes.length === 0) return wire;
  wire.bodyBase64 = bytes.toBase64();

  const contentType = request.headers.get('content-type');
  if (isJsonType(contentType)) {
    const text = decoder.decode(bytes);
    const json = tryJson(text);
    wire.body = json === NOT_JSON ? text : json;
  } else if (isTextType(contentType)) {
    wire.body = decoder.decode(bytes);
  } else if (!contentType) {
    const text = tryUtf8(bytes);
    if (text !== undefined) {
      const json = tryJson(text);
      wire.body = json === NOT_JSON ? text : json;
    }
  }
  return wire;
}

async function readBody(request: Request, limit: number): Promise<Uint8Array> {
  const length = Number(request.headers.get('content-length'));
  if (length > limit) {
    await request.body?.cancel().catch(() => {});
    throw new BodyTooLargeError(limit);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body!.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw new BodyTooLargeError(limit);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/** Marks text that is no valid JSON (`null` is a valid JSON body). */
const NOT_JSON = Symbol('not json');

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return NOT_JSON;
  }
}

function tryUtf8(bytes: Uint8Array) {
  try {
    return strictDecoder.decode(bytes);
  } catch {
    return undefined;
  }
}

const NULL_BODY_STATUS = [204, 205, 304];

/**
 * Turns a task or tab response into an HTTP response. Shared by tasks and tabs; only the default
 * mime for string payloads differs. Invalid status codes, headers or base64 payloads give a `502`.
 */
export function toHttpResponse(
  response: SimpleDenotaskResponse,
  traceId: string,
  defaultMime: string,
): Response {
  try {
    return buildResponse(response, traceId, defaultMime);
  } catch (error) {
    console.error(`[${traceId}] invalid response:`, error);
    return new Response('Invalid response from handler.', {
      status: HttpStatus.BAD_GATEWAY,
      headers: { 'X-DENOTASK-TRACE-ID': traceId },
    });
  }
}

function buildResponse(
  response: SimpleDenotaskResponse,
  traceId: string,
  defaultMime: string,
): Response {
  const headers = new Headers();
  for (const [name, value] of Object.entries(response.headers ?? {})) {
    // An array sends the header once per value (e.g. several `set-cookie`).
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
  }
  let body: BodyInit | null;
  let mime = response.mime;
  if (response.encoding === 'base64') {
    body = Uint8Array.fromBase64(String(response.payload ?? ''));
    mime ??= headers.has('content-type') ? undefined : 'application/octet-stream';
  } else if (typeof response.payload === 'string') {
    body = response.payload;
    mime ??= headers.has('content-type') ? undefined : defaultMime;
  } else if (response.payload === undefined) {
    body = null;
  } else {
    body = JSON.stringify(response.payload);
    mime ??= 'application/json; charset=utf-8';
  }
  if (mime) headers.set('content-type', mime);
  headers.set('X-DENOTASK-TRACE-ID', traceId);
  const status = response.status ?? HttpStatus.OK;
  if (NULL_BODY_STATUS.includes(status)) body = null;
  return new Response(body, { status, headers });
}

/** The request part of a `/logs` request event. */
export function requestForLog(wire: WireRequest): LogRequestEvent['request'] {
  const bytes = wire.bodyBase64 ? Uint8Array.fromBase64(wire.bodyBase64) : new Uint8Array();
  const size = bytes.length;
  const entry: LogRequestEvent['request'] = {
    method: wire.method,
    url: wire.url,
    headers: wire.headers,
    size,
  };
  if (size === 0) return entry;
  if (wire.body === undefined) {
    entry.bodyBase64 = bytes.subarray(0, LOG_BODY_LIMIT).toBase64();
  } else if (size <= LOG_BODY_LIMIT) {
    entry.body = wire.body;
  } else {
    entry.body = decoder.decode(bytes.subarray(0, LOG_BODY_LIMIT));
  }
  if (size > LOG_BODY_LIMIT) entry.truncated = true;
  return entry;
}

/** The status, headers and (truncated) payload of a `/logs` response event. */
export async function responseForLog(
  response: Response,
): Promise<
  Pick<LogResponseEvent, 'status' | 'headers' | 'payload' | 'encoding' | 'size' | 'truncated'>
> {
  const bytes = new Uint8Array(await response.arrayBuffer());
  const contentType = response.headers.get('content-type');
  const cut = bytes.subarray(0, LOG_BODY_LIMIT);
  const text = isTextType(contentType) || !contentType ? tryUtf8(bytes) : undefined;
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    ...(text !== undefined
      ? { payload: decoder.decode(cut) }
      : { payload: cut.toBase64(), encoding: 'base64' as const }),
    size: bytes.length,
    ...(bytes.length > LOG_BODY_LIMIT ? { truncated: true as const } : {}),
  };
}

/**
 * Subprotocol the server selects on `/ws` and `/logs` when a client offers it. Browsers cannot set
 * an `Authorization` header on a WebSocket, so they offer this one plus the bearer entry below.
 */
export const WS_SUBPROTOCOL = 'denotask.v1';
/** Prefix of the subprotocol entry carrying the base64url encoded bearer token. */
export const WS_BEARER_PREFIX = 'base64url.bearer.denotask.';

/** The `Sec-WebSocket-Protocol` entries a client offers to authenticate with `token`. */
export function wsAuthProtocols(token: string): string[] {
  let binary = '';
  for (const byte of new TextEncoder().encode(token)) binary += String.fromCharCode(byte);
  const base64url = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return [WS_SUBPROTOCOL, `${WS_BEARER_PREFIX}${base64url}`];
}

function offeredProtocols(request: Request) {
  return (request.headers.get('sec-websocket-protocol') ?? '')
    .split(',').map((p) => p.trim()).filter(Boolean);
}

/** The token of an `Authorization: Bearer <token>` header. */
export function authorizationToken(request: Request): string | undefined {
  return request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1].trim() || undefined;
}

/**
 * The bearer token of a request: `Authorization: Bearer <token>`, else the bearer entry of
 * `Sec-WebSocket-Protocol` (see `wsAuthProtocols`). Never taken from the URL, which ends up in
 * access logs of proxies.
 */
export function bearerToken(request: Request): string | undefined {
  const header = authorizationToken(request);
  if (header) return header;
  const entry = offeredProtocols(request).find((p) => p.startsWith(WS_BEARER_PREFIX));
  if (!entry) return undefined;
  try {
    const base64 = entry.slice(WS_BEARER_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes) || undefined;
  } catch {
    return undefined;
  }
}

/**
 * `Deno.upgradeWebSocket` options selecting `WS_SUBPROTOCOL` when the client offered it. The bearer
 * entry is never echoed back, and clients that offered nothing get no subprotocol. A client that
 * offers only the bearer entry passes authentication but gets no subprotocol, which browsers treat
 * as a failed handshake: always offer both (`wsAuthProtocols`).
 *
 * `Deno.upgradeWebSocket` splits the header on exactly `", "` and throws when the selected protocol
 * is not in that list, so the selection uses the same split. A client joining the entries with a
 * bare `,` (e.g. Node's `ws`) gets no subprotocol and a failed handshake instead of a `500`.
 */
export function wsUpgradeOptions(request: Request): { protocol?: string } {
  const offered = (request.headers.get('sec-websocket-protocol') ?? '').split(', ');
  return offered.includes(WS_SUBPROTOCOL) ? { protocol: WS_SUBPROTOCOL } : {};
}

/** Constant time comparison of the token bytes (the length is not hidden). */
export function safeEqual(a: string, b: string) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
