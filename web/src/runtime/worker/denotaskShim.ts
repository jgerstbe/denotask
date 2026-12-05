/**
 * The `denotask` module inside a browser tab worker.
 *
 * This file is compiled twice: as part of the web app (types and unit tests) and, as raw source,
 * by esbuild-wasm into every tab bundle where it answers the `denotask` import. It must therefore
 * stay self-contained: no imports except `import type`.
 *
 * It mirrors `api/handler.ts`: `handleRequest`, `HttpStatus`, `CWD`, request rehydration
 * (`url` -> `URL`, `headers` -> `Headers`), base64 encoding of binary payloads, `500` on errors
 * and `console.*` capture.
 *
 * Console attribution (no AsyncLocalStorage in browsers): a console call is attributed to the
 * request whose handler is running synchronously at that moment; otherwise, when exactly one
 * request is in flight, to that request; with several concurrent requests after an `await`, the
 * call is sent without `requestId` (best effort).
 */

// Wire types (copied from the root `types.ts`, kept minimal on purpose).

export type ConsoleLevel = 'log' | 'info' | 'warn' | 'error' | 'debug';

export type WireRequest = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: unknown;
  bodyBase64?: string;
};

export type DenotaskRequest = {
  url: URL;
  method: string;
  headers: Headers;
  body: unknown;
  bodyBase64?: string;
};

/**
 * `payload` may be left out for responses without a body (e.g. `204`, redirects). An array header
 * value sends the header once per entry (e.g. several `set-cookie` headers).
 */
export type SimpleDenotaskResponse = {
  status: number;
  payload?: unknown;
  mime?: string;
  headers?: Record<string, string | string[]>;
  encoding?: 'base64';
};

export type Callback = (
  request: DenotaskRequest,
) => SimpleDenotaskResponse | Promise<SimpleDenotaskResponse>;

/** Main thread -> worker. */
export type ToWorkerMessage = { type: 'request'; requestId: string; request: WireRequest };

/** Worker -> main thread. */
export type FromWorkerMessage =
  | { type: 'ready'; hasHandler: boolean }
  | { type: 'response'; requestId: string; response: SimpleDenotaskResponse }
  | { type: 'console'; requestId?: string; level: ConsoleLevel; args: string[] };

// Erasable `HttpStatus` (same values as the enum in `types.ts`).
export const HttpStatus = {
  OK: 200,
  CREATED: 201,
  ACCEPTED: 202,
  NO_CONTENT: 204,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  MISSDIRECTED_REQUEST: 421,
  INTERNAL_SERVER_ERROR: 500,
  BAD_GATEWAY: 502,
  SERVICE_UNAVAILABLE: 503,
  GATEWAY_TIMEOUT: 504,
} as const;

/** The project root of a browser tab (there is no file system). */
export const CWD = '/';

const LEVELS: ConsoleLevel[] = ['log', 'info', 'warn', 'error', 'debug'];

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Turns the wire request into what task code receives. */
export function rehydrateRequest(wire: WireRequest): DenotaskRequest {
  return {
    url: new URL(wire.url),
    method: wire.method,
    headers: new Headers(wire.headers ?? {}),
    body: wire.body,
    bodyBase64: wire.bodyBase64,
  };
}

/** Validates the handler result and encodes binary payloads as base64. */
export function encodeResponse(response: unknown): SimpleDenotaskResponse {
  if (!response || typeof response !== 'object' || !('status' in response)) {
    throw new TypeError('The handler must return an object with a status');
  }
  const r = response as SimpleDenotaskResponse;
  const { payload } = r;
  if (payload instanceof Uint8Array) {
    return { ...r, payload: bytesToBase64(payload), encoding: 'base64' };
  }
  if (payload instanceof ArrayBuffer) {
    return { ...r, payload: bytesToBase64(new Uint8Array(payload)), encoding: 'base64' };
  }
  if (ArrayBuffer.isView(payload)) {
    const view = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
    return { ...r, payload: bytesToBase64(view), encoding: 'base64' };
  }
  return r;
}

/** Stringifies one console argument (strings as is, errors with stack, objects as JSON). */
export function formatConsoleArg(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) return arg.stack || `${arg.name}: ${arg.message}`;
  if (arg === undefined) return 'undefined';
  if (typeof arg === 'function') return `[Function ${arg.name || '(anonymous)'}]`;
  if (typeof arg === 'bigint') return `${arg}n`;
  if (typeof arg === 'symbol') return arg.toString();
  if (arg instanceof URL) return arg.href;
  if (arg instanceof Headers) return JSON.stringify(Object.fromEntries(arg));
  if (arg instanceof Map) return `Map(${arg.size}) ${safeJson(Object.fromEntries(arg))}`;
  if (arg instanceof Set) return `Set(${arg.size}) ${safeJson([...arg])}`;
  return safeJson(arg);
}

function safeJson(value: unknown): string {
  try {
    const seen = new WeakSet<object>();
    const text = JSON.stringify(value, (_key, v: unknown) => {
      if (typeof v === 'bigint') return `${v}n`;
      if (v && typeof v === 'object') {
        if (seen.has(v)) return '[Circular]';
        seen.add(v);
      }
      return v;
    });
    return text ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * The runtime state of one worker. Exported (with an injectable `post`) for unit tests; in a
 * worker the module installs one runtime on `self` when it is evaluated.
 */
export function createShimRuntime(post: (message: FromWorkerMessage) => void) {
  let handler: Callback | undefined;
  /** Request whose handler runs synchronously right now. */
  let current: string | undefined;
  const inFlight = new Set<string>();

  const consoleRequestId = () =>
    current ?? (inFlight.size === 1 ? inFlight.values().next().value : undefined);

  const emitConsole = (level: ConsoleLevel, args: unknown[], requestId = consoleRequestId()) => {
    try {
      post({ type: 'console', requestId, level, args: args.map(formatConsoleArg) });
    } catch {
      // never let logging break the task
    }
  };

  async function handle(requestId: string, wire: WireRequest): Promise<SimpleDenotaskResponse> {
    inFlight.add(requestId);
    const previous = current;
    current = requestId;
    let response: SimpleDenotaskResponse;
    try {
      if (!handler) throw new Error('No request handler was registered (call handleRequest)!');
      // The handler's synchronous part runs while `current` is set.
      const pending = handler(rehydrateRequest(wire));
      current = previous;
      response = encodeResponse(await pending);
    } catch (error) {
      current = previous;
      emitConsole('error', ['Task failed:', error], requestId);
      response = { status: HttpStatus.INTERNAL_SERVER_ERROR, payload: 'Task failed.' };
    } finally {
      inFlight.delete(requestId);
    }
    post({ type: 'response', requestId, response });
    return response;
  }

  return {
    setHandler(callback: Callback) {
      if (typeof callback !== 'function') throw new TypeError('handleRequest needs a function');
      handler = callback;
    },
    hasHandler: () => !!handler,
    handle,
    emitConsole,
    /** Wraps `console.*` so each call is also posted (the original output stays). */
    patchConsole(target: Console) {
      for (const level of LEVELS) {
        const original = target[level].bind(target);
        target[level] = (...args: unknown[]) => {
          original(...args);
          emitConsole(level, args);
        };
      }
    },
  };
}

export type ShimRuntime = ReturnType<typeof createShimRuntime>;

interface WorkerScope {
  postMessage(message: unknown): void;
  addEventListener(type: string, listener: (event: never) => void): void;
}

function workerScope(): WorkerScope | undefined {
  const g = globalThis as unknown as { WorkerGlobalScope?: new () => unknown };
  return typeof g.WorkerGlobalScope === 'function' && globalThis instanceof g.WorkerGlobalScope
    ? (globalThis as unknown as WorkerScope)
    : undefined;
}

let runtime: ShimRuntime | undefined;

const scope = workerScope();
if (scope) {
  const rt = createShimRuntime((message) => scope.postMessage(message));
  runtime = rt;
  rt.patchConsole(console);
  scope.addEventListener('message', (event: MessageEvent<ToWorkerMessage>) => {
    const data = event.data;
    if (data?.type === 'request') void rt.handle(data.requestId, data.request);
  });
  scope.addEventListener('error', (event: ErrorEvent) => {
    rt.emitConsole('error', ['Uncaught', event.error ?? event.message]);
  });
  scope.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    rt.emitConsole('error', ['Unhandled rejection:', event.reason]);
  });
}

/** Registers the function that answers the requests of this tab. */
export function handleRequest(handler: Callback): void {
  if (!runtime) throw new Error('denotask: handleRequest only works inside a tab worker');
  runtime.setHandler(handler);
}

/** Internal: called by the bundle entry after the project's entry module was evaluated. */
export function __denotaskReady(): void {
  workerScope()?.postMessage({
    type: 'ready',
    hasHandler: runtime?.hasHandler() ?? false,
  } satisfies FromWorkerMessage);
}
