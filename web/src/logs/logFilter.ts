import { statusClass, type StatusClass } from '../lib/body';
import { tracePath, type TraceEntry } from './logStore';

export type StatusFilter = StatusClass | 'pending' | 'console';

export interface LogFilter {
  /** Exact target name. */
  name?: string;
  kind?: 'task' | 'tab';
  status?: StatusFilter[];
  /** Case-insensitive search over method, path, target, status and console output. */
  text?: string;
}

export function traceStatusFilter(trace: TraceEntry): StatusFilter {
  if (trace.standalone) return 'console';
  if (!trace.response) return 'pending';
  return statusClass(trace.response.status);
}

export function matchesFilter(trace: TraceEntry, filter: LogFilter): boolean {
  if (filter.name && trace.target.name !== filter.name) return false;
  if (filter.kind && trace.target.kind !== filter.kind) return false;
  if (filter.status?.length && !filter.status.includes(traceStatusFilter(trace))) return false;
  const text = filter.text?.trim().toLowerCase();
  if (text) {
    const haystack = [
      trace.request?.method,
      tracePath(trace),
      trace.target.name,
      trace.traceId,
      trace.response?.status?.toString(),
      ...trace.console.map((l) => l.args.join(' ')),
    ]
      .filter(Boolean)
      .join('\n')
      .toLowerCase();
    if (!haystack.includes(text)) return false;
  }
  return true;
}

/** Newest first, filtered. */
export function selectTraces(traces: TraceEntry[], filter: LogFilter): TraceEntry[] {
  const out: TraceEntry[] = [];
  for (let i = traces.length - 1; i >= 0; i--) {
    const t = traces[i]!;
    if (matchesFilter(t, filter)) out.push(t);
  }
  return out;
}
