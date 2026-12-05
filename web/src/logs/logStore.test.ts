import { beforeEach, describe, expect, it } from 'vite-plus/test';
import type { LogEvent, LogTarget } from '../types/wire';
import { selectTraces, traceStatusFilter } from './logFilter';
import {
  clearLogs,
  getTrace,
  logStore,
  pushLogEvent,
  reduceLogEvent,
  tabsStore,
  tracePath,
  type LogState,
} from './logStore';

const target: LogTarget = { kind: 'task', name: 'hello' };
const empty = (): LogState => ({ traces: [], version: 0 });

const request = (traceId: string, ts = 1, url = 'http://hello.fn.localhost/a?x=1'): LogEvent => ({
  type: 'request',
  traceId,
  ts,
  target,
  request: {
    method: 'POST',
    url,
    headers: { 'content-type': 'application/json' },
    body: { a: 1 },
    size: 7,
  },
});
const response = (traceId: string, status = 200): LogEvent => ({
  type: 'response',
  traceId,
  ts: 5,
  target,
  status,
  headers: {},
  payload: '{"ok":true}',
  size: 11,
  durationMs: 4,
});
const consoleEvent = (traceId?: string, args = ['hi'], name = 'hello'): LogEvent => ({
  type: 'console',
  traceId,
  ts: 3,
  target: { kind: 'task', name },
  level: 'log',
  args,
});

function apply(events: LogEvent[], max?: number): LogState {
  return events.reduce((s, e) => reduceLogEvent(s, e, 'server', max), empty());
}

describe('log store reducer', () => {
  it('groups request, console and response by traceId', () => {
    const state = apply([request('t1'), consoleEvent('t1'), response('t1')]);
    expect(state.traces).toHaveLength(1);
    const [trace] = state.traces;
    expect(trace!.request?.method).toBe('POST');
    expect(trace!.console).toEqual([{ ts: 3, level: 'log', args: ['hi'] }]);
    expect(trace!.response?.status).toBe(200);
    expect(trace!.response?.durationMs).toBe(4);
    expect(tracePath(trace!)).toBe('/a?x=1');
    expect(traceStatusFilter(trace!)).toBe('2xx');
  });

  it('handles events arriving out of order', () => {
    const state = apply([consoleEvent('t1'), response('t1', 500), request('t1', 0)]);
    expect(state.traces).toHaveLength(1);
    expect(state.traces[0]!.ts).toBe(0);
    expect(state.traces[0]!.request).toBeDefined();
    expect(traceStatusFilter(state.traces[0]!)).toBe('5xx');
  });

  it('keeps separate traces apart and marks missing responses as pending', () => {
    const state = apply([request('t1'), request('t2'), response('t1')]);
    expect(state.traces.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(traceStatusFilter(state.traces[1]!)).toBe('pending');
  });

  it('groups consecutive console output without traceId per target', () => {
    const state = apply([
      consoleEvent(undefined, ['a']),
      consoleEvent(undefined, ['b']),
      consoleEvent(undefined, ['c'], 'other'),
    ]);
    expect(state.traces).toHaveLength(2);
    expect(state.traces[0]!.standalone).toBe(true);
    expect(state.traces[0]!.console.map((l) => l.args[0])).toEqual(['a', 'b']);
    expect(traceStatusFilter(state.traces[1]!)).toBe('console');
  });

  it('caps the number of traces, dropping the oldest', () => {
    const events = Array.from({ length: 10 }, (_, i) => request(`t${i}`));
    const state = apply(events, 3);
    expect(state.traces.map((t) => t.id)).toEqual(['t7', 't8', 't9']);
  });

  it('ignores hello and tabs events in the reducer', () => {
    const state = empty();
    expect(reduceLogEvent(state, { type: 'hello', ts: 1 })).toBe(state);
  });
});

describe('global log store', () => {
  beforeEach(() => clearLogs());

  it('pushLogEvent feeds traces and tabs, records the source', () => {
    pushLogEvent(request('x1'), 'browser');
    pushLogEvent({ type: 'tabs', tabs: ['b', 'a'] });
    expect(getTrace('x1')?.source).toBe('browser');
    expect(tabsStore.state.tabs).toEqual(['a', 'b']);
  });

  it('clearLogs with a predicate removes only matching traces', () => {
    pushLogEvent(request('x1'));
    pushLogEvent({
      ...(request('x2') as Extract<LogEvent, { type: 'request' }>),
      target: { kind: 'tab', name: 't' },
    });
    clearLogs((t) => t.target.kind === 'task');
    expect(logStore.state.traces.map((t) => t.id)).toEqual(['x2']);
  });
});

describe('selectTraces', () => {
  const state = apply([
    request('t1'),
    response('t1', 404),
    request('t2', 2, 'http://hello.fn.localhost/search'),
    consoleEvent('t2', ['needle found']),
    response('t2', 200),
  ]);

  it('returns newest first', () => {
    expect(selectTraces(state.traces, {}).map((t) => t.id)).toEqual(['t2', 't1']);
  });

  it('filters by status class, name, kind and text', () => {
    expect(selectTraces(state.traces, { status: ['4xx'] }).map((t) => t.id)).toEqual(['t1']);
    expect(selectTraces(state.traces, { name: 'nope' })).toEqual([]);
    expect(selectTraces(state.traces, { kind: 'tab' })).toEqual([]);
    expect(selectTraces(state.traces, { text: 'NEEDLE' }).map((t) => t.id)).toEqual(['t2']);
    expect(selectTraces(state.traces, { text: '/search' }).map((t) => t.id)).toEqual(['t2']);
  });
});
