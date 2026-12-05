import { Store } from '@tanstack/react-store';
import { wsUrl } from '../lib/ws';
import { settingsStore } from '../stores/settingsStore';
import type { LogEvent } from '../types/wire';
import { pushLogEvent } from './logStore';

export type LogConnectionStatus = 'noKey' | 'connecting' | 'open' | 'reconnecting';

export interface LogConnectionState {
  status: LogConnectionStatus;
  /** Epoch ms of the next reconnect attempt while `reconnecting`. */
  retryAt?: number;
  attempts: number;
}

export const logConnectionStore = new Store<LogConnectionState>({ status: 'noKey', attempts: 0 });

const MIN_BACKOFF = 1000;
const MAX_BACKOFF = 30_000;

export function backoffDelay(attempt: number): number {
  return Math.min(MAX_BACKOFF, MIN_BACKOFF * 2 ** Math.max(0, attempt - 1));
}

let socket: WebSocket | null = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let attempts = 0;
let running = false;
let unsubscribeSettings: (() => void) | undefined;

function setStatus(status: LogConnectionStatus, retryAt?: number) {
  logConnectionStore.setState(() => ({ status, retryAt, attempts }));
}

function closeSocket() {
  clearTimeout(retryTimer);
  retryTimer = undefined;
  if (socket) {
    const s = socket;
    socket = null;
    s.onopen = s.onclose = s.onerror = s.onmessage = null;
    try {
      s.close();
    } catch {
      // ignore
    }
  }
}

function scheduleReconnect() {
  attempts += 1;
  const delay = backoffDelay(attempts);
  setStatus('reconnecting', Date.now() + delay);
  retryTimer = setTimeout(connect, delay);
}

function connect() {
  closeSocket();
  if (!running) return;
  if (!settingsStore.state.apiKey) {
    attempts = 0;
    setStatus('noKey');
    return;
  }
  setStatus('connecting');
  let ws: WebSocket;
  try {
    ws = new WebSocket(wsUrl('/logs'));
  } catch {
    scheduleReconnect();
    return;
  }
  socket = ws;
  ws.onopen = () => {
    attempts = 0;
    setStatus('open');
  };
  ws.onmessage = (msg) => {
    if (typeof msg.data !== 'string') return;
    try {
      pushLogEvent(JSON.parse(msg.data) as LogEvent, 'server');
    } catch {
      // Ignore malformed frames.
    }
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    if (running) scheduleReconnect();
  };
}

/** Reconnects immediately (e.g. from the status indicator). */
export function reconnectLogs(): void {
  attempts = 0;
  if (running) connect();
}

/**
 * Starts the singleton `/logs` connection (idempotent). Reconnects with exponential backoff and
 * whenever the API key or base URL changes. Returns a stop function.
 */
export function startLogConnection(): () => void {
  if (!running) {
    running = true;
    let { apiKey, baseUrl } = settingsStore.state;
    const subscription = settingsStore.subscribe((s) => {
      if (s.apiKey === apiKey && s.baseUrl === baseUrl) return;
      ({ apiKey, baseUrl } = s);
      reconnectLogs();
    });
    unsubscribeSettings = () => subscription.unsubscribe();
    connect();
  }
  return stopLogConnection;
}

export function stopLogConnection(): void {
  running = false;
  unsubscribeSettings?.();
  unsubscribeSettings = undefined;
  closeSocket();
  attempts = 0;
  setStatus('noKey');
}
