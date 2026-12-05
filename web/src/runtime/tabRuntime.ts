import { Store } from '@tanstack/react-store';
import { wsUrl } from '../lib/ws';
import { getProject, listProjects, setAutostart } from '../projects/projectDb';
import { settingsStore } from '../stores/settingsStore';
import type { BundleError } from './bundler/bundle';
import {
  errorText,
  logLocal,
  TabConnection,
  updateRuntimeState,
  type ConnectionDeps,
  type TabError,
  type TabState,
} from './tabConnection';
import { workerBootstrapSource } from './worker/bootstrap';
import type { FromWorkerMessage, ToWorkerMessage, WireRequest } from './worker/denotaskShim';

/**
 * Browser tab runtime: one module Web Worker per running tab (the bundled project) and one
 * WebSocket per tab on the main thread (`/ws`, `registerHandler`, see `TabConnection`).
 *
 * - Requests from the core are forwarded to the active worker; responses and console packets
 *   are sent back over the socket (console packets are queued until the tab is registered).
 * - Saving re-bundles and swaps the worker without touching the socket, so the registration is
 *   kept. The old worker keeps answering its in-flight requests for up to the request timeout;
 *   then it is terminated and requests still open on it are answered with `503`. A bundle error
 *   keeps the old worker running and is shown as the tab error.
 * - Logs: request/response/console events of tabs reach the log viewer through the core's
 *   `/logs` stream (one source, no duplicates). Only what the core cannot see is pushed locally
 *   (`source: 'browser'`): bundle errors, worker start failures and crashes, rejected
 *   registrations and console output that could not be sent.
 * - Unexpected socket closes reconnect with backoff; a `1008` close (rejected registration, e.g.
 *   the name belongs to a server function) stops the tab with the server's reason, except "a
 *   handler already exists", which is retried for a while (see `TabConnection`).
 * - A save while the tab is still starting reloads once the start finished. Workers created by a
 *   start or reload that was overtaken by a stop or rejection are terminated right away.
 */

export {
  ACTIVE_STATUSES,
  logLocal,
  type TabError,
  type TabErrorCode,
  type TabState,
  type TabStatus,
} from './tabConnection';

export const tabRuntimeStore = new Store<Record<string, TabState>>({});

export function tabState(name: string): TabState {
  return tabRuntimeStore.state[name] ?? { status: 'stopped' };
}

function setTabState(name: string, patch: Partial<TabState> | null) {
  updateRuntimeState(tabRuntimeStore, name, patch);
}

export interface TabRuntimeDeps extends ConnectionDeps {
  /** Bundles the project files into one ES module. */
  bundle(files: Record<string, string>): Promise<string>;
  loadFiles(name: string): Promise<Record<string, string> | undefined>;
  createWorker(code: string, name: string): { worker: Worker; dispose(): void };
}

const READY_TIMEOUT_MS = 20_000;
const RELOAD_DEBOUNCE_MS = 150;

interface WorkerHandle {
  worker: Worker;
  dispose(): void;
  retired?: boolean;
}

/** A project tab: the handler is the bundled project in a module Web Worker. */
class TabSession extends TabConnection {
  private starting = false;
  private worker?: WorkerHandle;
  private readonly retired = new Set<WorkerHandle>();
  private readonly pending = new Map<string, WorkerHandle>();
  private reloadTimer?: ReturnType<typeof setTimeout>;
  private reloadRunning = false;
  private reloadAgain = false;
  /** A save arrived while `start()` was running: reload once it finished. */
  private reloadAfterStart = false;
  /** Bumped by `disposeHandler`; a spawn that finishes under another generation is discarded. */
  private handlerGen = 0;
  private readonly deps: TabRuntimeDeps;
  private readonly requestTimeout: () => number;

  constructor(name: string, deps: TabRuntimeDeps, requestTimeout: () => number) {
    super(name, deps, tabRuntimeStore);
    this.deps = deps;
    this.requestTimeout = requestTimeout;
  }

  protected get canServe() {
    return !!this.worker;
  }

  async start() {
    if (this.starting) return;
    this.starting = true;
    const gen = this.handlerGen;
    this.set({ status: 'bundling', error: undefined, reloading: false, retryAt: undefined });
    let handle: WorkerHandle;
    try {
      handle = await this.spawn();
    } catch (err) {
      this.starting = false;
      if (this.stopped || gen !== this.handlerGen) return;
      this.set({ status: 'error', error: this.spawnError(err) });
      this.runPendingReload();
      return;
    }
    this.starting = false;
    if (this.stopped || gen !== this.handlerGen) {
      handle.dispose();
      return;
    }
    this.worker = handle;
    this.set({ loadedAt: Date.now() });
    this.connect();
    this.runPendingReload();
  }

  private runPendingReload() {
    if (!this.reloadAfterStart || this.stopped) return;
    this.reloadAfterStart = false;
    void this.reload();
  }

  private spawnError(err: unknown): TabError {
    if ((err as { code?: string }).code === 'notFound') return { code: 'notFound' };
    const isBundle = (err as BundleError).name === 'BundleError';
    const error: TabError = { code: isBundle ? 'bundle' : 'worker', detail: errorText(err) };
    logLocal(this.name, 'error', [
      isBundle ? 'Bundling failed:' : 'The tab worker failed:',
      error.detail ?? '',
    ]);
    return error;
  }

  /** Bundles the project and starts a worker; resolves once the entry module was evaluated. */
  private async spawn(): Promise<WorkerHandle> {
    const files = await this.deps.loadFiles(this.name);
    if (!files) throw Object.assign(new Error('Project not found'), { code: 'notFound' });
    const code = await this.deps.bundle(files);
    if (this.stopped) throw new Error('stopped');
    const created = this.deps.createWorker(code, this.name);
    const worker = created.worker;
    const dispose = () => created.dispose();
    const handle: WorkerHandle = { worker, dispose };
    await new Promise<void>((resolve, reject) => {
      let started = false;
      const timer = setTimeout(() => {
        dispose();
        reject(new Error('The worker did not start in time'));
      }, READY_TIMEOUT_MS);
      worker.onmessage = (event: MessageEvent<FromWorkerMessage>) => {
        const msg = event.data;
        if (msg?.type === 'ready' && !started) {
          started = true;
          clearTimeout(timer);
          if (!msg.hasHandler) {
            logLocal(this.name, 'warn', [
              'The tab code did not call handleRequest(); requests are answered with 500.',
            ]);
          }
          resolve();
          return;
        }
        this.onWorkerMessage(handle, msg);
      };
      worker.onerror = (event: ErrorEvent) => {
        event.preventDefault?.();
        const text =
          event.message ||
          'The worker failed to load (check the imports, details in the browser console)';
        if (!started) {
          clearTimeout(timer);
          dispose();
          reject(new Error(text));
        } else {
          logLocal(this.name, 'error', ['Uncaught error in the tab worker:', text]);
        }
      };
    });
    return handle;
  }

  protected handleRequest(requestId: string, request: WireRequest) {
    const handle = this.worker!;
    this.pending.set(requestId, handle);
    handle.worker.postMessage({ type: 'request', requestId, request } satisfies ToWorkerMessage);
  }

  private onWorkerMessage(handle: WorkerHandle, msg: FromWorkerMessage) {
    if (msg?.type === 'response') {
      if (this.pending.get(msg.requestId) !== handle) return; // already answered (503)
      this.pending.delete(msg.requestId);
      this.sendResponse(msg.requestId, msg.response);
      if (handle.retired) this.maybeDisposeRetired(handle);
    } else if (msg?.type === 'console') {
      this.sendConsole({
        type: 'console',
        requestId: msg.requestId,
        level: msg.level,
        args: msg.args,
      });
    }
  }

  /** Re-bundles after a save; debounced so multi-file operations reload once. */
  scheduleReload() {
    if (this.stopped) return;
    clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => void this.reload(), RELOAD_DEBOUNCE_MS);
  }

  private async reload() {
    if (this.stopped) return;
    if (!this.worker) {
      if (this.starting) {
        // The start bundles the files as they were before this save.
        this.reloadAfterStart = true;
        return;
      }
      // Not running yet (start failed): a save retries the start, except after a rejection.
      const state = this.state();
      if (state.status === 'error' && state.error?.code !== 'rejected') void this.start();
      return;
    }
    if (this.reloadRunning) {
      this.reloadAgain = true;
      return;
    }
    this.reloadRunning = true;
    const gen = this.handlerGen;
    this.set({ reloading: true });
    try {
      const handle = await this.spawn();
      if (this.stopped || gen !== this.handlerGen || !this.worker) {
        // Stopped or rejected meanwhile: the new worker has no session to serve.
        handle.dispose();
        return;
      }
      const old = this.worker;
      this.worker = handle;
      if (old) this.retire(old);
      const { error } = this.state();
      const keepError = error && error.code !== 'bundle' && error.code !== 'worker';
      this.set({ reloading: false, loadedAt: Date.now(), error: keepError ? error : undefined });
    } catch (err) {
      if (this.stopped || gen !== this.handlerGen) return;
      // The previous worker keeps serving.
      this.set({ reloading: false, error: this.spawnError(err) });
    } finally {
      this.reloadRunning = false;
      if (this.reloadAgain && !this.stopped) {
        this.reloadAgain = false;
        void this.reload();
      }
    }
  }

  private retire(handle: WorkerHandle) {
    handle.retired = true;
    this.retired.add(handle);
    if (this.maybeDisposeRetired(handle)) return;
    setTimeout(() => this.disposeRetired(handle), this.requestTimeout() + 1000);
  }

  private maybeDisposeRetired(handle: WorkerHandle): boolean {
    for (const owner of this.pending.values()) if (owner === handle) return false;
    this.disposeRetired(handle);
    return true;
  }

  private disposeRetired(handle: WorkerHandle) {
    if (!this.retired.delete(handle)) return;
    for (const [requestId, owner] of this.pending) {
      if (owner !== handle) continue;
      this.pending.delete(requestId);
      this.sendResponse(requestId, {
        status: 503,
        payload: 'The tab code was replaced while handling the request.',
        mime: 'text/plain',
      });
    }
    handle.dispose();
  }

  protected disposeHandler() {
    this.handlerGen += 1;
    this.reloadAfterStart = false;
    this.worker?.dispose();
    this.worker = undefined;
    for (const handle of this.retired) handle.dispose();
    this.retired.clear();
    this.pending.clear();
  }

  stop(): Promise<void> {
    clearTimeout(this.reloadTimer);
    return super.stop();
  }
}

export class TabRuntimeManager {
  private readonly sessions = new Map<string, TabSession>();
  private readonly deps: TabRuntimeDeps;
  private requestTimeoutMs = 5000;
  private autostarted = false;
  private lastConn: string;

  constructor(deps: TabRuntimeDeps) {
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

  /** Starts (or restarts) a tab and turns its autostart on. */
  async start(name: string, { persistAutostart = true } = {}): Promise<void> {
    // A restart waits for the old socket to close, so the server has released the name.
    const closed = this.sessions.get(name)?.stop();
    const session = new TabSession(name, this.deps, () => this.requestTimeoutMs);
    this.sessions.set(name, session);
    if (persistAutostart) {
      const project = await getProject(name).catch(() => undefined);
      if (project && !project.autostart) await setAutostart(name, true).catch(() => {});
    }
    await closed;
    if (session.stopped) return;
    await session.start();
  }

  stop(name: string): void {
    const session = this.sessions.get(name);
    void session?.stop();
    this.sessions.delete(name);
    setTabState(name, null);
  }

  stopAll(): void {
    for (const name of [...this.sessions.keys()]) this.stop(name);
  }

  /** Applies saved code to a running tab (no-op when the tab is stopped). */
  reload(name: string): void {
    this.sessions.get(name)?.scheduleReload();
  }

  /** Starts all projects with `autostart` once per page load. */
  async autostart(): Promise<void> {
    if (this.autostarted) return;
    this.autostarted = true;
    const projects = await listProjects().catch(() => []);
    for (const project of projects) {
      if (project.autostart && !this.isActive(project.name)) {
        void this.start(project.name, { persistAutostart: false });
      }
    }
  }
}

/** Browser dependencies: esbuild-wasm, module workers from blob URLs, `/ws` with the API key. */
export function browserDeps(): TabRuntimeDeps {
  return {
    async bundle(files) {
      const [{ bundleProject }, { loadEsbuild }, { default: shimSource }] = await Promise.all([
        import('./bundler/bundle'),
        import('./bundler/esbuildBrowser'),
        import('./worker/denotaskShim.ts?raw'),
      ]);
      return bundleProject(await loadEsbuild(), files, shimSource);
    },
    async loadFiles(name) {
      return (await getProject(name))?.files;
    },
    createWorker(code, name) {
      // The bootstrap hides IndexedDB from the tab code before importing the bundle.
      const bundleUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      const bootUrl = URL.createObjectURL(
        new Blob([workerBootstrapSource(bundleUrl)], { type: 'text/javascript' }),
      );
      const worker = new Worker(bootUrl, { type: 'module', name: `denotask tab ${name}` });
      return {
        worker,
        dispose() {
          worker.terminate();
          URL.revokeObjectURL(bootUrl);
          URL.revokeObjectURL(bundleUrl);
        },
      };
    },
    createSocket() {
      return new WebSocket(wsUrl('/ws'));
    },
    apiKey: () => settingsStore.state.apiKey,
  };
}
