import { Store } from '@tanstack/react-store';
import { wsUrl } from '../lib/ws';
import { settingsStore } from '../stores/settingsStore';
import {
  TabConnection,
  updateRuntimeState,
  type ConnectionDeps,
  type TabState,
} from '../runtime/tabConnection';
import type { WireRequest } from '../runtime/worker/denotaskShim';
import { consoleLine, forward } from './forward';
import { getProxy, listProxies, setProxyAutostart, type ProxyDefinition } from './proxyDb';

/**
 * Browser tab proxies: each running proxy registers its name on `/ws` (the same connection
 * handling as project tabs, see `TabConnection`) and answers requests on the main thread with a
 * `fetch` to its target. Requests run concurrently; every request sends one console line like the
 * CLI proxy (`info` / `warn` >= 400 / `error` >= 500).
 */

export const proxyRuntimeStore = new Store<Record<string, TabState>>({});

export interface ProxyRuntimeDeps extends ConnectionDeps {
  loadProxy(name: string): Promise<ProxyDefinition | undefined>;
  fetch: typeof fetch;
  /** Origin of this page (CORS hint in error answers). */
  origin(): string;
}

/** Extra time on top of the core's request timeout before the target request is aborted. */
const TIMEOUT_GRACE_MS = 1000;

class ProxySession extends TabConnection {
  private config?: ProxyDefinition;
  private starting = false;
  private readonly inflight = new Set<AbortController>();
  private readonly deps: ProxyRuntimeDeps;
  private readonly requestTimeout: () => number;

  constructor(name: string, deps: ProxyRuntimeDeps, requestTimeout: () => number) {
    super(name, deps, proxyRuntimeStore);
    this.deps = deps;
    this.requestTimeout = requestTimeout;
  }

  protected get canServe() {
    return !!this.config;
  }

  async start() {
    if (this.starting) return;
    this.starting = true;
    this.set({ status: 'connecting', error: undefined, retryAt: undefined });
    try {
      const config = await this.deps.loadProxy(this.name);
      if (this.stopped) return;
      if (!config) {
        this.set({ status: 'error', error: { code: 'notFound' } });
        return;
      }
      this.config = config;
      this.set({ loadedAt: Date.now() });
      this.connect();
    } catch (err) {
      if (!this.stopped)
        this.set({ status: 'error', error: { code: 'worker', detail: String(err) } });
    } finally {
      this.starting = false;
    }
  }

  /** Applies changed settings (target, headers, redirects) without re-registering. */
  async refresh() {
    if (this.stopped || !this.config) return;
    const config = await this.deps.loadProxy(this.name).catch(() => undefined);
    if (config && !this.stopped && this.config) {
      this.config = config;
      this.set({ loadedAt: Date.now(), forwardError: undefined });
    }
  }

  protected handleRequest(requestId: string, request: WireRequest) {
    void this.forwardOne(requestId, request);
  }

  private async forwardOne(requestId: string, request: WireRequest) {
    const config = this.config!;
    const controller = new AbortController();
    this.inflight.add(controller);
    const start = performance.now();
    try {
      const result = await forward(config.target, request, {
        overrides: config.headers,
        followRedirects: config.followRedirects ?? true,
        timeoutMs: this.requestTimeout() + TIMEOUT_GRACE_MS,
        signal: controller.signal,
        origin: this.deps.origin(),
        fetch: this.deps.fetch,
      });
      if (this.stopped || controller.signal.aborted) return;
      this.sendResponse(requestId, result.response);
      const ms = Math.round(performance.now() - start);
      const { level, line } = consoleLine(request, result.response.status, ms, result.redirectedTo);
      this.sendConsole({ type: 'console', requestId, level, args: [line] });
      if (result.failure) {
        const message = String(result.response.payload);
        this.sendConsole({ type: 'console', requestId, level: 'error', args: [message] });
        this.set({
          forwardError: { message, at: Date.now(), network: result.failure === 'network' },
        });
      } else if (this.state().forwardError) {
        this.set({ forwardError: undefined });
      }
      if (result.dropped.includes('cookie')) {
        this.sendConsole({
          type: 'console',
          requestId,
          level: 'warn',
          args: [
            'The Cookie header was not forwarded (browsers cannot set it); use the CLI proxy.',
          ],
        });
      }
    } finally {
      this.inflight.delete(controller);
    }
  }

  protected disposeHandler() {
    for (const controller of this.inflight) controller.abort();
    this.inflight.clear();
    this.config = undefined;
  }
}

export class ProxyRuntimeManager {
  private readonly sessions = new Map<string, ProxySession>();
  private readonly deps: ProxyRuntimeDeps;
  private requestTimeoutMs = 5000;
  private autostarted = false;
  private lastConn: string;

  constructor(deps: ProxyRuntimeDeps) {
    this.deps = deps;
    this.lastConn = `${settingsStore.state.baseUrl}|${settingsStore.state.apiKey}`;
    settingsStore.subscribe((s) => {
      const conn = `${s.baseUrl}|${s.apiKey}`;
      if (conn === this.lastConn) return;
      this.lastConn = conn;
      for (const session of this.sessions.values()) session.reconnect();
    });
  }

  setRequestTimeout(ms: number) {
    if (Number.isFinite(ms) && ms > 0) this.requestTimeoutMs = ms;
  }

  isActive(name: string): boolean {
    const session = this.sessions.get(name);
    return !!session && !session.stopped;
  }

  /** Starts (or restarts) a proxy and turns its autostart on. */
  async start(name: string, { persistAutostart = true } = {}): Promise<void> {
    // A restart waits for the old socket to close, so the server has released the name.
    const closed = this.sessions.get(name)?.stop();
    const session = new ProxySession(name, this.deps, () => this.requestTimeoutMs);
    this.sessions.set(name, session);
    if (persistAutostart) {
      const proxy = await getProxy(name).catch(() => undefined);
      if (proxy && !proxy.autostart) await setProxyAutostart(name, true).catch(() => {});
    }
    await closed;
    if (session.stopped) return;
    await session.start();
  }

  stop(name: string): void {
    const session = this.sessions.get(name);
    void session?.stop();
    this.sessions.delete(name);
    updateRuntimeState(proxyRuntimeStore, name, null);
  }

  stopAll(): void {
    for (const name of [...this.sessions.keys()]) this.stop(name);
  }

  /** Applies saved settings to a running proxy (no-op when stopped). */
  refresh(name: string): void {
    void this.sessions.get(name)?.refresh();
  }

  /** Starts all proxies with `autostart` once per page load. */
  async autostart(): Promise<void> {
    if (this.autostarted) return;
    this.autostarted = true;
    const proxies = await listProxies().catch(() => []);
    for (const proxy of proxies) {
      if (proxy.autostart && !this.isActive(proxy.name)) {
        void this.start(proxy.name, { persistAutostart: false });
      }
    }
  }
}

export function browserProxyDeps(): ProxyRuntimeDeps {
  return {
    loadProxy: getProxy,
    fetch: (input, init) => globalThis.fetch(input, init),
    origin: () => globalThis.location?.origin ?? '',
    createSocket: () => new WebSocket(wsUrl('/ws')),
    apiKey: () => settingsStore.state.apiKey,
  };
}
