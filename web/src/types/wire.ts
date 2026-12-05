// Copied from the repo root `types.ts` (wire contracts of the core runtime). Keep in sync by hand:
// the web app is a separate package and does not import across the package boundary.

export type ConsoleLevel = 'log' | 'info' | 'warn' | 'error' | 'debug';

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
