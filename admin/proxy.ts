import { CoreLocation, coreRootUrl } from './config.ts';
import { bearerToken, wsUpgradeOptions } from '../api/protocol.ts';

/**
 * An HTTP client that sends every request to the core's `HOSTNAME:PORT`, whatever the URL host.
 * Deno ignores a custom `Host` header in `fetch` and `new WebSocket`, so the client works as an
 * HTTP proxy instead: requests go out in absolute form (`GET http://<host>/path`) and the core sees
 * the virtual host from the URL, without any DNS lookup of that name.
 */
export function createCoreClient(core: CoreLocation): Deno.HttpClient {
  return Deno.createHttpClient({ proxy: { url: `http://${core.connect}` } });
}

/**
 * Proxies the admin's `/ws` or `/logs` WebSocket to the same path on the core root host. The bearer
 * token (`Authorization` header, or the bearer entry of `Sec-WebSocket-Protocol` that browsers
 * send) goes to the core as `Authorization` header; the browser gets `denotask.v1` as subprotocol.
 *
 * A plain HTTP preflight asks the core first, so authentication errors (`401`, `403`, `503`) reach
 * the caller as the core's HTTP status. Then the browser socket is upgraded right away; messages
 * are buffered in both directions until the other side is open, and a close on one side closes the
 * other with the same code and reason (e.g. `1008` for a rejected tab registration).
 */
export async function proxyWebSocket(
  request: Request,
  url: URL,
  core: CoreLocation,
  client: Deno.HttpClient,
): Promise<Response> {
  const target = `${coreRootUrl(core)}${url.pathname}${url.search}`;
  const headers: Record<string, string> = {};
  const token = bearerToken(request);
  if (token) headers.authorization = `Bearer ${token}`;

  let preflight: Response;
  try {
    preflight = await fetch(target, { headers, client, signal: AbortSignal.timeout(5000) });
  } catch (error) {
    console.error(`[ADMIN] core not reachable for ${url.pathname}:`, error);
    return new Response('The denotask core is not reachable.', { status: 502 });
  }
  // Without an upgrade header the core answers 426 once authentication passed.
  if (preflight.status !== 426) {
    return new Response(preflight.body, { status: preflight.status, headers: preflight.headers });
  }
  await preflight.body?.cancel();
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
    return new Response('Expected a WebSocket upgrade.', { status: 426 });
  }

  const { socket, response } = Deno.upgradeWebSocket(request, wsUpgradeOptions(request));
  const upstream = new WebSocket(target.replace(/^http/, 'ws'), { headers, client });
  bridge(socket, upstream);
  return response;
}

type Data = string | ArrayBufferLike | Blob | ArrayBufferView;

/** Relays messages and closes between two sockets, buffering until each side is open. */
export function bridge(downstream: WebSocket, upstream: WebSocket) {
  downstream.binaryType = 'arraybuffer';
  upstream.binaryType = 'arraybuffer';
  const sockets = [downstream, upstream] as const;
  const queues = new Map<WebSocket, Data[]>(sockets.map((s) => [s, []]));
  const pendingClose = new Map<WebSocket, { code?: number; reason: string }>();

  const send = (to: WebSocket, data: Data) => {
    if (to.readyState === WebSocket.OPEN) to.send(data);
    else if (to.readyState === WebSocket.CONNECTING) queues.get(to)!.push(data);
  };
  const close = (to: WebSocket, code: number | undefined, reason: string) => {
    if (to.readyState === WebSocket.CONNECTING) pendingClose.set(to, { code, reason });
    else if (to.readyState === WebSocket.OPEN) closeWith(to, code, reason, to === downstream);
  };

  for (const socket of sockets) {
    const other = socket === downstream ? upstream : downstream;
    socket.addEventListener('open', () => {
      for (const data of queues.get(socket)!.splice(0)) socket.send(data);
      const closing = pendingClose.get(socket);
      if (closing) closeWith(socket, closing.code, closing.reason, socket === downstream);
    });
    socket.addEventListener('message', (event) => send(other, event.data));
    socket.addEventListener('close', (event) => {
      let { code, reason } = event;
      if (code === 1006 && socket === upstream) reason ||= 'The denotask core connection failed.';
      close(other, code, reason);
    });
    // An error is always followed by a close event.
    socket.addEventListener('error', () => {});
  }
}

/**
 * Closes with the received code where the protocol allows sending it. `1005` (no code) closes
 * without code, `1006`/`1015` (never sent on the wire) become `1011`. Client sockets (`new
 * WebSocket`) may only send `1000` and `3000-4999`, other codes fall back to `1000`.
 */
function closeWith(socket: WebSocket, code: number | undefined, reason: string, isServer: boolean) {
  const text = truncateReason(reason);
  try {
    if (code === undefined || code === 1005) return socket.close();
    if (code === 1006 || code === 1015) code = 1011;
    if (!isServer && code !== 1000 && (code < 3000 || code > 4999)) code = 1000;
    socket.close(code, text);
  } catch {
    try {
      socket.close();
    } catch {
      // already closed
    }
  }
}

/** Close reasons are limited to 123 bytes of UTF-8. */
function truncateReason(reason: string) {
  const encoder = new TextEncoder();
  while (encoder.encode(reason).length > 123) reason = reason.slice(0, -1);
  return reason;
}
