import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { updateSettings } from '../stores/settingsStore';
import { CLOSE_WAIT_MS, NAME_BUSY_RETRY_MS } from './tabConnection';
import { tabState, TabRuntimeManager, type TabRuntimeDeps } from './tabRuntime';

class FakeSocket {
  readyState = 0;
  sent: unknown[] = [];
  closed?: { code?: number; reason?: string };
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;

  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close(code?: number, reason?: string) {
    this.closed = { code, reason };
    this.readyState = 2;
  }
  /** Server accepts the connection and the registration. */
  accept() {
    this.readyState = 1;
    this.onopen?.();
    this.onmessage?.({ data: JSON.stringify('[id] Successfully set as handler for tab t') });
  }
  /** Close event (server close or the end of our close handshake). */
  fireClose(code = 1000, reason = '') {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

class FakeWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  posted: unknown[] = [];
  terminated = false;
  postMessage(message: unknown) {
    this.posted.push(message);
  }
  ready() {
    this.onmessage?.({ data: { type: 'ready', hasHandler: true } });
  }
}

interface Deferred {
  files: Record<string, string>;
  resolve(code: string): void;
}

function setup() {
  const sockets: FakeSocket[] = [];
  const workers: FakeWorker[] = [];
  const bundles: Deferred[] = [];
  let content = 'v1';
  const deps: TabRuntimeDeps = {
    bundle: (files) =>
      new Promise<string>((resolve) => {
        bundles.push({ files, resolve });
      }),
    loadFiles: () => Promise.resolve({ 'index.ts': content }),
    createWorker: () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return {
        worker: worker as unknown as Worker,
        dispose: () => {
          worker.terminated = true;
        },
      };
    },
    createSocket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
    apiKey: () => 'key',
  };
  const manager = new TabRuntimeManager(deps);
  return {
    manager,
    sockets,
    workers,
    bundles,
    setContent: (next: string) => {
      content = next;
    },
  };
}

const flush = () => vi.advanceTimersByTimeAsync(0);
const BUSY = 'Could not register handler for tab t: a handler already exists';

/** Starts tab `t` and brings it to `running` (worker ready, socket registered). */
async function startRunning(env: ReturnType<typeof setup>) {
  void env.manager.start('t', { persistAutostart: false });
  await flush();
  env.bundles.at(-1)!.resolve('code');
  await flush();
  env.workers.at(-1)!.ready();
  await flush();
  env.sockets.at(-1)!.accept();
  expect(tabState('t').status).toBe('running');
}

let env: ReturnType<typeof setup>;

beforeEach(() => {
  vi.useFakeTimers();
  env = setup();
});

afterEach(() => {
  env.manager.stopAll();
  vi.useRealTimers();
});

describe('tab registration', () => {
  it('retries while the name is busy and takes over once it is free', async () => {
    await startRunning(env);
    env.sockets[0].fireClose(1006); // connection lost
    await vi.advanceTimersByTimeAsync(1000);
    env.sockets[1].fireClose(1008, BUSY); // the server still holds the dead socket
    expect(tabState('t')).toMatchObject({ status: 'connecting', error: { code: 'nameBusy' } });
    expect(env.workers[0].terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(env.sockets).toHaveLength(3);
    env.sockets[2].accept();
    expect(tabState('t').status).toBe('running');
    expect(tabState('t').error).toBeUndefined();
  });

  it('gives up after the retry window', async () => {
    await startRunning(env);
    env.sockets[0].fireClose(1008, BUSY);
    const start = Date.now();
    while (Date.now() - start < NAME_BUSY_RETRY_MS + 20_000) {
      await vi.advanceTimersByTimeAsync(10_000);
      const socket = env.sockets.at(-1)!;
      if (socket.readyState === 0) socket.fireClose(1008, BUSY);
    }
    expect(tabState('t')).toMatchObject({ status: 'error', error: { code: 'rejected' } });
    expect(env.workers[0].terminated).toBe(true);
    const count = env.sockets.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(env.sockets).toHaveLength(count);
  });

  it('stops on other 1008 reasons', async () => {
    await startRunning(env);
    env.sockets[0].fireClose(1008, 'Could not register handler for tab t: a task exists');
    expect(tabState('t')).toMatchObject({ status: 'error', error: { code: 'rejected' } });
    expect(env.workers[0].terminated).toBe(true);
  });

  it('closes the old socket before an intentional reconnect', async () => {
    await startRunning(env);
    updateSettings({ apiKey: 'other-key' });
    expect(env.sockets[0].closed).toEqual({ code: 1000, reason: 'reconnect' });
    await flush();
    expect(env.sockets).toHaveLength(1);
    env.sockets[0].fireClose(1000);
    await flush();
    expect(env.sockets).toHaveLength(2);

    // Without a close event the reconnect happens after the wait timeout.
    env.sockets[1].accept();
    updateSettings({ apiKey: 'third-key' });
    await vi.advanceTimersByTimeAsync(CLOSE_WAIT_MS - 1);
    expect(env.sockets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(env.sockets).toHaveLength(3);
  });

  it('waits for the old socket to close on a restart', async () => {
    await startRunning(env);
    void env.manager.start('t', { persistAutostart: false });
    await flush();
    expect(env.sockets[0].closed?.reason).toBe('tab stopped');
    expect(env.bundles).toHaveLength(1);
    env.sockets[0].fireClose(1000);
    await flush();
    expect(env.bundles).toHaveLength(2);
  });
});

describe('tab reload', () => {
  it('reloads after the start when saved during the initial bundling', async () => {
    void env.manager.start('t', { persistAutostart: false });
    await flush();
    env.setContent('v2');
    env.manager.reload('t');
    await vi.advanceTimersByTimeAsync(200); // past the debounce, the start still bundles
    expect(env.bundles).toHaveLength(1);
    env.bundles[0].resolve('code v1');
    await flush();
    env.workers[0].ready();
    await flush();
    expect(env.bundles).toHaveLength(2);
    expect(env.bundles[1].files['index.ts']).toBe('v2');
    env.bundles[1].resolve('code v2');
    await flush();
    env.workers[1].ready();
    await flush();
    expect(env.workers[0].terminated).toBe(true); // retired (no open requests)
    expect(env.workers[1].terminated).toBe(false);
  });

  it('terminates a reloaded worker when the tab was rejected meanwhile', async () => {
    await startRunning(env);
    env.manager.reload('t');
    await vi.advanceTimersByTimeAsync(200);
    env.sockets[0].fireClose(1008, 'Could not register handler for tab t: invalid');
    env.bundles[1].resolve('code v2');
    await flush();
    env.workers[1].ready();
    await flush();
    expect(env.workers[1].terminated).toBe(true);
    expect(tabState('t').status).toBe('error');
  });

  it('terminates a reloaded worker when the tab was stopped meanwhile', async () => {
    await startRunning(env);
    env.manager.reload('t');
    await vi.advanceTimersByTimeAsync(200);
    env.bundles[1].resolve('code v2');
    await flush();
    expect(env.workers).toHaveLength(2); // waiting for `ready`
    env.manager.stop('t');
    env.workers[1].ready();
    await flush();
    expect(env.workers[1].terminated).toBe(true);
  });
});
