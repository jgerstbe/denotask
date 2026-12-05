import { isTextType } from '../api/protocol.ts';
import { CoreLocation, functionUrl } from './config.ts';
import { HttpError, validateName } from './files.ts';

export type SendRequest = {
  function?: string;
  url?: string;
  method: string;
  path?: string;
  query?: string;
  headers?: Record<string, string>;
  body?: string;
  bodyBase64?: string;
};

export type SendResponse = {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body?: string;
  bodyBase64?: string;
  durationMs: number;
  traceId?: string;
};

/** Headers the admin sets itself (or that only make sense per connection). */
const DROPPED_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
]);

const strictDecoder = new TextDecoder('utf-8', { fatal: true });

/**
 * Builds the target URL: `function` addresses `http://<name>.<sub>.<host>:<port>` on the core,
 * `url` is taken as is; `path` (default `/`) and `query` are appended to a function URL, `query`
 * also to `url`.
 */
export function targetUrl(input: SendRequest, core: CoreLocation): URL {
  let url: URL;
  if (input.function !== undefined) {
    const path = input.path || '/';
    if (!path.startsWith('/')) throw new HttpError(400, '"path" must start with "/".');
    url = new URL(path, functionUrl(core, validateName(input.function)));
  } else if (input.url) {
    try {
      url = new URL(input.url);
    } catch {
      throw new HttpError(400, 'Invalid "url".');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new HttpError(400, '"url" must be an http(s) URL.');
    }
  } else {
    throw new HttpError(400, 'Either "function" or "url" is required.');
  }
  if (input.query) url.search = input.query.replace(/^\?/, '');
  return url;
}

/** True for URLs the core answers (port and base host match), they go through the core client. */
function isCoreUrl(url: URL, core: CoreLocation) {
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return url.protocol === 'http:' && port === String(core.port) &&
    (url.hostname === core.baseHost || url.hostname.endsWith(`.${core.baseHost}`));
}

export function parseSendRequest(value: unknown): SendRequest {
  if (!value || typeof value !== 'object') throw new HttpError(400, 'Expected a JSON object.');
  const input = value as Record<string, unknown>;
  const optionalString = (key: string) => {
    if (input[key] !== undefined && typeof input[key] !== 'string') {
      throw new HttpError(400, `"${key}" must be a string.`);
    }
  };
  for (const key of ['function', 'url', 'path', 'query', 'body', 'bodyBase64']) {
    optionalString(key);
  }
  if (typeof input.method !== 'string' || !/^[A-Za-z!#$%&'*+.^_`|~0-9-]+$/.test(input.method)) {
    throw new HttpError(400, '"method" must be an HTTP method.');
  }
  if (input.headers !== undefined) {
    if (!input.headers || typeof input.headers !== 'object' || Array.isArray(input.headers)) {
      throw new HttpError(400, '"headers" must be an object of strings.');
    }
    for (const header of Object.values(input.headers)) {
      if (typeof header !== 'string') throw new HttpError(400, '"headers" must contain strings.');
    }
  }
  return input as SendRequest;
}

export async function send(
  input: SendRequest,
  core: CoreLocation,
  coreClient: Deno.HttpClient,
  timeoutMs: number,
): Promise<SendResponse> {
  const url = targetUrl(input, core);
  const method = input.method.toUpperCase();
  const headers = new Headers();
  for (const [key, value] of Object.entries(input.headers ?? {})) {
    if (DROPPED_HEADERS.has(key.toLowerCase())) continue;
    try {
      headers.append(key, value);
    } catch {
      throw new HttpError(400, `Invalid header "${key}".`);
    }
  }
  let body: BodyInit | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    if (input.bodyBase64 !== undefined) {
      try {
        body = Uint8Array.fromBase64(input.bodyBase64);
      } catch {
        throw new HttpError(400, '"bodyBase64" is not valid base64.');
      }
    } else if (input.body !== undefined) {
      body = input.body;
    }
  }

  const started = performance.now();
  let response: Response;
  let bytes: Uint8Array;
  try {
    response = await fetch(url, {
      method,
      headers,
      body,
      redirect: 'manual',
      // A bit more than the core's own timeout, which answers 504 itself.
      signal: AbortSignal.timeout(timeoutMs + 5000),
      ...(isCoreUrl(url, core) ? { client: coreClient } : {}),
    });
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
    throw new HttpError(
      timedOut ? 504 : 502,
      timedOut ? 'The request timed out.' : `The request failed: ${(error as Error).message}`,
    );
  }
  const durationMs = Math.round(performance.now() - started);

  const contentType = response.headers.get('content-type');
  const text = !contentType || isTextType(contentType) ? tryUtf8(bytes) : undefined;
  const result: SendResponse = {
    status: response.status,
    statusText: response.statusText,
    headers: Object.fromEntries(response.headers),
    durationMs,
  };
  if (bytes.length > 0) {
    if (text !== undefined) result.body = text;
    else result.bodyBase64 = bytes.toBase64();
  }
  const traceId = response.headers.get('x-denotask-trace-id');
  if (traceId) result.traceId = traceId;
  return result;
}

function tryUtf8(bytes: Uint8Array) {
  try {
    return strictDecoder.decode(bytes);
  } catch {
    return undefined;
  }
}
