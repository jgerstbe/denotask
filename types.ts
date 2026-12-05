/** Any HTTP method is forwarded; the common ones are listed for autocompletion. */
export type HttpMethod =
  | 'GET'
  | 'HEAD'
  | 'POST'
  | 'PUT'
  | 'PATCH'
  | 'DELETE'
  | 'OPTIONS'
  // deno-lint-ignore ban-types
  | (string & {});

export enum HttpStatus {
  OK = 200,
  CREATED = 201,
  ACCEPTED = 202,
  NO_CONTENT = 204,
  BAD_REQUEST = 400,
  UNAUTHORIZED = 401,
  FORBIDDEN = 403,
  NOT_FOUND = 404,
  METHOD_NOT_ALLOWED = 405,
  MISSDIRECTED_REQUEST = 421,
  INTERNAL_SERVER_ERROR = 500,
  BAD_GATEWAY = 502,
  SERVICE_UNAVAILABLE = 503,
  GATEWAY_TIMEOUT = 504,
}

/**
 * The request as it travels over the wire (task IPC and tab `/ws`).
 * - `body`: parsed JSON for JSON content types, a string for text-like bodies, else `undefined`
 * - `bodyBase64`: the raw body bytes as base64, set whenever the request has a body
 */
export type WireRequest = {
  url: string;
  method: HttpMethod;
  headers: Record<string, string>;
  body?: unknown;
  bodyBase64?: string;
};

/** The request a task callback receives (`url` and `headers` rehydrated by `api/handler.ts`). */
export type DenotaskRequest = {
  url: URL;
  method: HttpMethod;
  headers: Headers;
  body: unknown;
  bodyBase64?: string;
};

/**
 * - `payload`: a string is sent as is, any other value as JSON (default mime `application/json`)
 * - `encoding: 'base64'`: `payload` is the base64 of the raw response bytes
 * - `headers`: extra response headers; `mime` wins over a `content-type` header. An array value
 *   sends the header once per entry (e.g. several `set-cookie` headers).
 * - `payload` may be left out for responses without a body (e.g. `204`, redirects)
 */
export type DenotaskResponse = {
  mime: string;
  status: HttpStatus | number;
  payload?: unknown;
  headers?: Record<string, string | string[]>;
  encoding?: 'base64';
};

export type SimpleDenotaskResponse = Omit<DenotaskResponse, 'mime'> & { mime?: string };

export type Callback = (
  request: DenotaskRequest,
) => SimpleDenotaskResponse | Promise<SimpleDenotaskResponse>;

/** Server -> task process (IPC). */
export type WsTaskRequest = {
  id: string;
  request: WireRequest;
};

/** Server -> tab client (`/ws`). */
export type WsTabRequest = {
  requestId: string;
  request: WireRequest;
};

/** Task process or tab client -> server. */
export type WsTaskResponse = {
  requestId: string;
  response: SimpleDenotaskResponse;
};

export type ConsoleLevel = 'log' | 'info' | 'warn' | 'error' | 'debug';

/** Task process or tab client -> server: one `console.*` call, forwarded to `/logs`. */
export type WsConsolePacket = {
  type: 'console';
  requestId?: string;
  level: ConsoleLevel;
  args: string[];
};

export type WsTaskResponseEvent = {
  type: string;
  detail: {
    packet: WsTaskResponse;
    id: number;
  };
};

// Live log stream (`/logs`)

export type LogTarget = { kind: 'task' | 'tab'; name: string };

/** Bodies in log events are cut to `LOG_BODY_LIMIT` bytes; `truncated` is then set. */
export type LogRequestEvent = {
  type: 'request';
  traceId: string;
  ts: number;
  target: LogTarget;
  request: {
    method: string;
    url: string;
    headers: Record<string, string>;
    /** Parsed JSON or text (text is cut when truncated). */
    body?: unknown;
    /** Raw bytes for bodies that are neither JSON nor text. */
    bodyBase64?: string;
    size: number;
    truncated?: true;
  };
};

export type LogResponseEvent = {
  type: 'response';
  traceId: string;
  ts: number;
  target: LogTarget;
  status: number;
  headers: Record<string, string>;
  payload: string;
  encoding?: 'base64';
  size: number;
  truncated?: true;
  durationMs: number;
};

export type LogConsoleEvent = {
  type: 'console';
  traceId?: string;
  ts: number;
  target: LogTarget;
  level: ConsoleLevel;
  args: string[];
};

export type LogTabsEvent = { type: 'tabs'; tabs: string[] };
export type LogHelloEvent = { type: 'hello'; ts: number };

export type LogEvent =
  | LogHelloEvent
  | LogTabsEvent
  | LogRequestEvent
  | LogResponseEvent
  | LogConsoleEvent;
