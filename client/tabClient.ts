import { load as loadDotenv } from '@std/dotenv';
import type {
  ConsoleLevel,
  SimpleDenotaskResponse,
  WireRequest,
  WsConsolePacket,
  WsTabRequest,
} from '../types.ts';

export const DEFAULT_WS_URL = 'ws://denotask.localhost:4505/ws';

/**
 * Reads a setting from the environment, falling back to the `.env` of the working directory (the
 * same file the server uses). A `.env` that cannot be read counts as empty.
 */
export async function loadEnv(): Promise<(key: string) => string | undefined> {
  let dotenv: Record<string, string> = {};
  try {
    dotenv = await loadDotenv();
  } catch {
    // no readable .env
  }
  return (key) => (Deno.env.get(key) ?? dotenv[key]) || undefined;
}

/** TAB_TOKEN, else the first entry of TAB_TOKENS, else the first entry of ADMIN_API_KEYS. */
export function resolveToken(env: (key: string) => string | undefined) {
  return env('TAB_TOKEN') ||
    env('TAB_TOKENS')?.split(',')[0]?.trim() ||
    env('ADMIN_API_KEYS')?.split(',')[0]?.trim() ||
    undefined;
}

/** The public URL of a tab, derived from the WebSocket URL of the server. */
export function tabUrl(wsUrl: string, tab: string) {
  const url = new URL(wsUrl);
  const scheme = url.protocol === 'wss:' ? 'https' : 'http';
  return `${scheme}://${tab}.${url.host}/`;
}

export type TabClientOptions = {
  wsUrl: string;
  tab: string;
  token: string;
  /** Answers one request; requests are handled concurrently. A throw answers with `502`. */
  onRequest: (
    request: WireRequest,
    requestId: string,
  ) => SimpleDenotaskResponse | Promise<SimpleDenotaskResponse>;
  /** Reconnect with backoff after the connection dropped (default `false`: stop instead). */
  reconnect?: boolean;
  /**
   * How long to keep retrying while the server still holds another handler for the tab, e.g. the
   * dead connection of this client before a reconnect (default 3 minutes).
   */
  nameWaitMs?: number;
};

export type TabClient = {
  /** Sends a `console` packet, shown in the server's `/logs` stream (dropped while offline). */
  console: (level: ConsoleLevel, args: string[], requestId?: string) => void;
  /** Closes the connection for good, so the server frees the tab right away. */
  close: () => void;
  /** Resolves with the exit code once the client stopped. */
  done: Promise<number>;
};

const MAX_BACKOFF_MS = 30_000;
const MAX_NAME_BACKOFF_MS = 15_000;
const NAME_WAIT_MS = 180_000;
/** Rejection reason of the server while the tab has another handler. */
export const HANDLER_EXISTS = 'a handler already exists';

/** The `/ws` URL with the token as `bearerToken` query parameter (keeps other parameters). */
export function wsUrlWithToken(wsUrl: string, token: string) {
  const url = new URL(wsUrl);
  url.searchParams.set('bearerToken', token);
  return url.href;
}

/**
 * Connects to `/ws`, registers `tab` and answers incoming requests with `onRequest`.
 *
 * - A rejected registration (close code `1008`) stops the client with exit code `1`. Only while
 *   the tab still has another handler (`a handler already exists`, for example the dead
 *   connection of this client that the server has not noticed yet) it retries with backoff (1 s up
 *   to 15 s) for up to `nameWaitMs`.
 * - A connection that never registered (wrong token or URL; WebSockets do not expose the HTTP
 *   status of a failed upgrade) stops it with `1` as well.
 * - A drop after a successful registration stops it with `1`, or reconnects with exponential
 *   backoff (1 s up to 30 s) when `reconnect` is set.
 * - `close()` stops it with `0`.
 */
export function connectTab(options: TabClientOptions): TabClient {
  const { wsUrl, tab, token, onRequest, reconnect = false, nameWaitMs = NAME_WAIT_MS } = options;
  const done = Promise.withResolvers<number>();
  let ws: WebSocket | undefined;
  let stopped = false;
  let closing = false;
  let everRegistered = false;
  let backoffMs = 1000;
  let nameBackoffMs = 1000;
  let nameWaitStart: number | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  const stop = (code: number) => {
    if (stopped) return;
    stopped = true;
    clearTimeout(retryTimer);
    done.resolve(code);
  };

  const send = (socket: WebSocket, packet: unknown) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(packet));
  };

  const connect = () => {
    let registered = false;
    let rejection = '';
    const socket = new WebSocket(wsUrlWithToken(wsUrl, token));
    ws = socket;

    socket.onopen = () => send(socket, { type: 'registerHandler', tab });

    socket.onmessage = (event) => {
      let message: unknown;
      try {
        message = JSON.parse(event.data);
      } catch {
        return console.error('Could not parse message', event.data);
      }

      // Plain strings are status messages from the server.
      if (typeof message === 'string') {
        if (message.includes('Successfully set as handler')) {
          registered = everRegistered = true;
          backoffMs = nameBackoffMs = 1000;
          nameWaitStart = undefined;
          console.log(`Registered as tab ${tab}: ${tabUrl(wsUrl, tab)}`);
        } else if (message.includes('Could not register')) {
          rejection = message.replace(/^\[[^\]]*\]\s*/, '');
        } else if (!message.startsWith('You are Client')) {
          console.log(`[server] ${message}`);
        }
        return;
      }

      const { requestId, request } = message as WsTabRequest;
      if (!requestId || !request?.url) return console.error('Unexpected message', message);
      void answer(socket, requestId, request);
    };

    socket.onerror = () => {}; // the close event reports the reason

    socket.onclose = (event) => {
      if (stopped) return;
      if (closing) return stop(0);
      if (event.code === 1008) {
        const reason = event.reason || rejection || 'policy violation';
        if (reason.includes(HANDLER_EXISTS) || rejection.includes(HANDLER_EXISTS)) {
          nameWaitStart ??= Date.now();
          const remaining = nameWaitStart + nameWaitMs - Date.now();
          if (remaining > 0) {
            const delay = Math.min(nameBackoffMs, remaining);
            console.error(
              `Tab ${tab} has another handler, waiting for tab name to become free ` +
                `(retrying in ${Math.round(delay / 100) / 10} s) ...`,
            );
            retryTimer = setTimeout(connect, delay);
            nameBackoffMs = Math.min(nameBackoffMs * 2, MAX_NAME_BACKOFF_MS);
            return;
          }
        }
        console.error(`Registration rejected: ${reason}`);
        return stop(1);
      }
      const reason = event.reason ||
        (registered ? 'connection lost' : everRegistered ? 'reconnect failed' : (
          'connection failed (wrong token, wrong DENOTASK_WS_URL or tabs disabled on the server)'
        ));
      console.error(`Disconnected (${event.code}): ${reason}`);
      if (!reconnect || !everRegistered) return stop(1);
      console.error(`Reconnecting in ${backoffMs / 1000} s ...`);
      retryTimer = setTimeout(connect, backoffMs);
      backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
    };
  };

  const answer = async (socket: WebSocket, requestId: string, request: WireRequest) => {
    let response: SimpleDenotaskResponse;
    try {
      response = await onRequest(request, requestId);
    } catch (error) {
      response = { status: 502, mime: 'text/plain', payload: String(error) };
    }
    // An answer for a dropped connection has no taker any more.
    send(socket, { requestId, response });
  };

  connect();

  return {
    console: (level, args, requestId) => {
      const packet: WsConsolePacket = { type: 'console', requestId, level, args };
      if (ws) send(ws, packet);
    },
    close: () => {
      if (stopped || closing) return;
      closing = true;
      clearTimeout(retryTimer);
      if (!ws || ws.readyState === WebSocket.CLOSED) return stop(0);
      ws.close(1000, 'client stopped');
      // Do not hang on a server that never acknowledges the close.
      setTimeout(() => stop(0), 2000);
    },
    done: done.promise,
  };
}
