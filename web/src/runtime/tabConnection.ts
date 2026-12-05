import type { Store } from '@tanstack/react-store';
import { backoffDelay } from '../logs/logConnection';
import { pushLogEvent } from '../logs/logStore';
import type { ConsoleLevel } from '../types/wire';
import type { SimpleDenotaskResponse, WireRequest } from './worker/denotaskShim';

/**
 * The `/ws` side of a browser-side tab, shared by project tabs (Web Worker) and proxies
 * (main-thread `fetch`): registration, request dispatch, console packets, reconnect with backoff
 * and the `1008` (rejected registration) handling. Subclasses provide the request handler.
 *
 * A `1008` because the name already has a handler is not final: the holder may be our own previous
 * socket that the server has not noticed as dead yet (sleep, network change; dropped after its
 * ~30 s idle timeout) or another browser window running the same tab. Registration is retried
 * with backoff for `NAME_BUSY_RETRY_MS` (state: `connecting` with the `nameBusy` error), so the
 * tab takes over once the name is free. Every other `1008` reason stops the tab.
 */

export type TabStatus = 'stopped' | 'bundling' | 'connecting' | 'running' | 'error';

export type TabErrorCode =
  | 'noKey'
  | 'bundle'
  | 'worker'
  | 'rejected'
  | 'nameBusy'
  | 'connection'
  | 'connectionFailed'
  | 'notFound';

export interface TabError {
  code: TabErrorCode;
  detail?: string;
}

export interface TabState {
  status: TabStatus;
  /** With `running`, a failed reload (the previous code keeps running). */
  error?: TabError;
  /** A reload (re-bundle + worker swap) is in progress. */
  reloading?: boolean;
  /** Epoch ms of the next reconnect attempt. */
  retryAt?: number;
  /** Epoch ms when the current code started. */
  loadedAt?: number;
  /** Proxies: the last failed forward (cleared by the next one that reached the target). */
  forwardError?: { message: string; at: number; network: boolean };
}

export type RuntimeStore = Store<Record<string, TabState>>;

export const ACTIVE_STATUSES: readonly TabStatus[] = ['bundling', 'connecting', 'running'];

/** Patches (or with `null` removes) the state of one tab in a runtime store. */
export function updateRuntimeState(
  store: RuntimeStore,
  name: string,
  patch: Partial<TabState> | null,
) {
  store.setState((prev) => {
    if (patch === null) {
      if (!(name in prev)) return prev;
      const next = { ...prev };
      delete next[name];
      return next;
    }
    return { ...prev, [name]: { ...(prev[name] ?? { status: 'stopped' }), ...patch } };
  });
}

/** Pushes a console line of a tab into the local log store (things the core never sees). */
export function logLocal(name: string, level: ConsoleLevel, args: string[], traceId?: string) {
  pushLogEvent(
    { type: 'console', traceId, ts: Date.now(), target: { kind: 'tab', name }, level, args },
    'browser',
  );
}

export interface ConnectionDeps {
  createSocket(): WebSocket;
  apiKey(): string;
}

export type ConsolePacket = {
  type: 'console';
  requestId?: string;
  level: ConsoleLevel;
  args: string[];
};

const MAX_QUEUED_CONSOLE = 200;

/** How long a registration rejected with "a handler already exists" is retried. */
export const NAME_BUSY_RETRY_MS = 3 * 60_000;
/** Upper bound of the retry delay while waiting for the name (quick takeover). */
const NAME_BUSY_MAX_DELAY_MS = 10_000;
/** How long an intentional close waits for the close handshake before connecting again. */
export const CLOSE_WAIT_MS = 1500;

/** The server rejected the registration because another socket holds the name. */
export function isNameBusyReason(reason: string): boolean {
  return reason.includes('a handler already exists');
}

export function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export abstract class TabConnection {
  stopped = false;
  private socket?: WebSocket;
  private registered = false;
  private rejectReason?: string;
  private attempts = 0;
  /** Epoch ms of the first "name busy" rejection in a row. */
  private busySince?: number;
  /** Bumped by every (re)connect; a pending intentional reconnect only runs if still current. */
  private connectGen = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private consoleQueue: ConsolePacket[] = [];
  protected readonly name: string;
  private readonly connDeps: ConnectionDeps;
  private readonly store: RuntimeStore;

  constructor(name: string, deps: ConnectionDeps, store: RuntimeStore) {
    this.name = name;
    this.connDeps = deps;
    this.store = store;
  }

  /** Prepares the handler and connects. */
  abstract start(): Promise<void>;
  /** The handler can answer requests (otherwise requests get `503`). */
  protected abstract get canServe(): boolean;
  /** Answers one request (concurrently) through `sendResponse`. */
  protected abstract handleRequest(requestId: string, request: WireRequest): void;
  /** Frees the handler (rejected registration or stop). */
  protected abstract disposeHandler(): void;

  protected set(patch: Partial<TabState>) {
    if (!this.stopped) updateRuntimeState(this.store, this.name, patch);
  }

  protected state(): TabState {
    return this.store.state[this.name] ?? { status: 'stopped' };
  }

  protected sendResponse(requestId: string, response: SimpleDenotaskResponse) {
    this.send({ requestId, response });
  }

  private send(packet: unknown): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(JSON.stringify(packet));
      return true;
    } catch {
      return false;
    }
  }

  /** Sends a console packet; queued until the tab is registered. */
  protected sendConsole(packet: ConsolePacket) {
    if (this.registered && this.send(packet)) return;
    this.consoleQueue.push(packet);
    if (this.consoleQueue.length > MAX_QUEUED_CONSOLE) {
      const dropped = this.consoleQueue.shift()!;
      this.logPacketLocally(dropped);
    }
  }

  private logPacketLocally(packet: ConsolePacket) {
    logLocal(this.name, packet.level, packet.args, packet.requestId);
  }

  /** Console output that never reached the server goes into the local log. */
  private flushConsoleLocally() {
    for (const packet of this.consoleQueue.splice(0)) this.logPacketLocally(packet);
  }

  protected connect() {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.connectGen += 1;
    if (this.stopped) return;
    if (!this.connDeps.apiKey()) {
      this.set({ status: 'error', error: { code: 'noKey' }, retryAt: undefined });
      return;
    }
    this.set({ status: 'connecting', retryAt: undefined });
    let socket: WebSocket;
    try {
      socket = this.connDeps.createSocket();
    } catch (err) {
      this.scheduleReconnect({ code: 'connection', detail: errorText(err) });
      return;
    }
    this.socket = socket;
    this.registered = false;
    this.rejectReason = undefined;
    let opened = false;
    socket.onopen = () => {
      opened = true;
      socket.send(JSON.stringify({ type: 'registerHandler', tab: this.name }));
    };
    socket.onmessage = (event: MessageEvent) => {
      if (typeof event.data !== 'string') return;
      let message: unknown;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (typeof message === 'string') this.onStatusMessage(message);
      else this.onPacket(message);
    };
    socket.onerror = () => {}; // the close event carries the details
    socket.onclose = (event: CloseEvent) => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.registered = false;
      if (this.stopped) return;
      if (event.code === 1008) {
        // Rejected registration (name taken by a server function or another tab, invalid name).
        const detail = event.reason || this.rejectReason || 'registration rejected';
        if (isNameBusyReason(detail)) {
          const now = Date.now();
          this.busySince ??= now;
          if (now - this.busySince < NAME_BUSY_RETRY_MS) {
            this.scheduleReconnect({ code: 'nameBusy', detail }, NAME_BUSY_MAX_DELAY_MS);
            return;
          }
        }
        this.busySince = undefined;
        logLocal(this.name, 'error', [`Tab rejected by the server: ${detail}`]);
        this.flushConsoleLocally();
        this.disposeHandler();
        this.set({ status: 'error', error: { code: 'rejected', detail }, reloading: false });
        return;
      }
      const detail = event.reason
        ? `${event.code}: ${event.reason}`
        : event.code
          ? String(event.code)
          : undefined;
      this.scheduleReconnect({ code: opened ? 'connection' : 'connectionFailed', detail });
    };
  }

  private onStatusMessage(message: string) {
    if (message.includes('Successfully set as handler')) {
      this.registered = true;
      this.attempts = 0;
      this.busySince = undefined;
      this.set({ status: 'running', error: undefined, retryAt: undefined });
      for (const packet of this.consoleQueue.splice(0)) this.sendConsole(packet);
    } else if (message.includes('Could not register')) {
      this.rejectReason = message.replace(/^\[[^\]]*\]\s*/, '');
    } else if (message.includes('Error while parsing')) {
      console.warn(`[tab ${this.name}]`, message);
    }
  }

  private onPacket(message: unknown) {
    const packet = message as { requestId?: unknown; request?: WireRequest };
    if (typeof packet?.requestId !== 'string' || !packet.request) return;
    const { requestId, request } = packet;
    if (!this.canServe) {
      this.sendResponse(requestId, {
        status: 503,
        payload: 'The tab is not running.',
        mime: 'text/plain',
      });
      return;
    }
    this.handleRequest(requestId, request);
  }

  private scheduleReconnect(error: TabError, maxDelay = Infinity) {
    if (this.stopped) return;
    this.attempts += 1;
    const delay = Math.min(backoffDelay(this.attempts), maxDelay);
    this.set({ status: 'connecting', error, retryAt: Date.now() + delay });
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  /**
   * Closes the current socket; resolves once the close handshake finished (the server has
   * released the name) or after `CLOSE_WAIT_MS`.
   */
  private closeSocket(reason: string): Promise<void> {
    const socket = this.socket;
    this.socket = undefined;
    this.registered = false;
    if (!socket) return Promise.resolve();
    socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
    if (socket.readyState === WebSocket.CLOSED) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        socket.onclose = null;
        resolve();
      };
      const timer = setTimeout(done, CLOSE_WAIT_MS);
      socket.onclose = done;
      try {
        socket.close(1000, reason);
      } catch {
        done();
      }
    });
  }

  /**
   * New API key or base URL: connect again right away (or start, if nothing runs). The old socket
   * is closed first, so the server does not reject the new registration as a duplicate.
   */
  reconnect() {
    if (this.stopped) return;
    if (!this.canServe) {
      void this.start();
      return;
    }
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.attempts = 0;
    this.busySince = undefined;
    const gen = ++this.connectGen;
    this.set({ status: 'connecting', retryAt: undefined });
    void this.closeSocket('reconnect').then(() => {
      if (!this.stopped && gen === this.connectGen) this.connect();
    });
  }

  /** Stops the tab; resolves once the socket is closed (see `closeSocket`). */
  stop(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    const closed = this.closeSocket('tab stopped');
    clearTimeout(this.retryTimer);
    this.flushConsoleLocally();
    this.disposeHandler();
    updateRuntimeState(this.store, this.name, {
      status: 'stopped',
      error: undefined,
      reloading: false,
      forwardError: undefined,
    });
    this.stopped = true;
    return closed;
  }
}
