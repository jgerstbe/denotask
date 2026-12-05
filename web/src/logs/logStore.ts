import { Store } from '@tanstack/react-store';
import type {
  ConsoleLevel,
  LogConsoleEvent,
  LogEvent,
  LogRequestEvent,
  LogResponseEvent,
  LogTarget,
} from '../types/wire';

/** Where a log event came from: the core `/logs` stream or the in-browser tab runtime/proxy. */
export type LogSource = 'server' | 'browser';

export interface ConsoleLine {
  ts: number;
  level: ConsoleLevel;
  args: string[];
}

export type TraceRequest = LogRequestEvent['request'] & { ts: number };
export type TraceResponse = Omit<LogResponseEvent, 'type' | 'traceId' | 'target'>;

/**
 * One request/response cycle (grouped by `traceId`), or a standalone console line group
 * (`standalone: true`) for console output outside any request.
 */
export interface TraceEntry {
  /** Unique id in the store (the traceId, or a synthetic id for standalone console output). */
  id: string;
  traceId?: string;
  source: LogSource;
  target: LogTarget;
  /** First time this trace was seen. */
  ts: number;
  standalone?: true;
  request?: TraceRequest;
  response?: TraceResponse;
  console: ConsoleLine[];
}

export interface LogState {
  /** Oldest first. */
  traces: TraceEntry[];
  /** Bumped on every change (cheap change detection). */
  version: number;
}

export const MAX_TRACES = 1000;
/** Console lines kept per trace. */
export const MAX_CONSOLE_LINES = 500;

export const logStore = new Store<LogState>({ traces: [], version: 0 });

let standaloneSeq = 0;

function findIndex(traces: TraceEntry[], id: string): number {
  // Recent traces are at the end, search backwards.
  for (let i = traces.length - 1; i >= 0; i--) if (traces[i]!.id === id) return i;
  return -1;
}

function newEntry(id: string, event: { ts: number; target: LogTarget }, source: LogSource) {
  return { id, traceId: id, source, target: event.target, ts: event.ts, console: [] } as TraceEntry;
}

function appendConsole(lines: ConsoleLine[], event: LogConsoleEvent): ConsoleLine[] {
  const next = [...lines, { ts: event.ts, level: event.level, args: event.args }];
  return next.length > MAX_CONSOLE_LINES ? next.slice(next.length - MAX_CONSOLE_LINES) : next;
}

/** Pure reducer: applies one log event to the state. Exported for tests. */
export function reduceLogEvent(
  state: LogState,
  event: LogEvent,
  source: LogSource = 'server',
  maxTraces = MAX_TRACES,
): LogState {
  if (event.type !== 'request' && event.type !== 'response' && event.type !== 'console') {
    return state;
  }
  let traces = state.traces;

  if (event.type === 'console' && !event.traceId) {
    // Group consecutive standalone console output of the same target.
    const last = traces[traces.length - 1];
    if (
      last?.standalone &&
      last.target.kind === event.target.kind &&
      last.target.name === event.target.name &&
      last.source === source
    ) {
      traces = [...traces];
      traces[traces.length - 1] = { ...last, console: appendConsole(last.console, event) };
    } else {
      const id = `console-${++standaloneSeq}`;
      traces = [
        ...traces,
        {
          id,
          source,
          target: event.target,
          ts: event.ts,
          standalone: true,
          console: appendConsole([], event),
        },
      ];
    }
  } else {
    const id = event.traceId!;
    const index = findIndex(traces, id);
    const prev = index === -1 ? newEntry(id, event, source) : traces[index]!;
    let next: TraceEntry;
    if (event.type === 'request') {
      next = {
        ...prev,
        ts: Math.min(prev.ts, event.ts),
        request: { ...event.request, ts: event.ts },
      };
    } else if (event.type === 'response') {
      next = {
        ...prev,
        response: {
          ts: event.ts,
          status: event.status,
          headers: event.headers,
          payload: event.payload,
          encoding: event.encoding,
          size: event.size,
          truncated: event.truncated,
          durationMs: event.durationMs,
        },
      };
    } else {
      next = { ...prev, console: appendConsole(prev.console, event) };
    }
    traces = index === -1 ? [...traces, next] : traces.with(index, next);
  }

  if (traces.length > maxTraces) traces = traces.slice(traces.length - maxTraces);
  return { traces, version: state.version + 1 };
}

/**
 * Feeds one event into the global log store. Used by the `/logs` connection (`server`) and,
 * in later phases, by the browser tab runtime and proxy (`browser`) with the same event shape.
 */
export function pushLogEvent(event: LogEvent, source: LogSource = 'server'): void {
  if (event.type === 'tabs') {
    setTabs(event.tabs);
    return;
  }
  if (event.type === 'hello') return;
  logStore.setState((state) => reduceLogEvent(state, event, source));
}

/** Removes all traces, or only those matching `predicate`. */
export function clearLogs(predicate?: (trace: TraceEntry) => boolean): void {
  logStore.setState((state) => ({
    traces: predicate ? state.traces.filter((t) => !predicate(t)) : [],
    version: state.version + 1,
  }));
}

export function getTrace(id: string): TraceEntry | undefined {
  const { traces } = logStore.state;
  const index = findIndex(traces, id);
  return index === -1 ? undefined : traces[index];
}

// Connected tab clients (latest `tabs` event from `/logs`).

export interface TabsState {
  tabs: string[];
  updatedAt: number | null;
}

export const tabsStore = new Store<TabsState>({ tabs: [], updatedAt: null });

export function setTabs(tabs: string[]): void {
  tabsStore.setState(() => ({ tabs: [...tabs].sort(), updatedAt: Date.now() }));
}

// Derived view helpers.

export function traceMethod(t: TraceEntry): string | undefined {
  return t.request?.method;
}

/** Path + query of the request URL (falls back to the raw URL). */
export function tracePath(t: TraceEntry): string | undefined {
  const url = t.request?.url;
  if (!url) return undefined;
  try {
    const parsed = new URL(url, 'http://x');
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}

export function traceDuration(t: TraceEntry): number | undefined {
  return t.response?.durationMs;
}
