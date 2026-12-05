import { settingsStore } from '../stores/settingsStore';
import { apiUrl } from './api';

/** Subprotocol the server selects; keep in sync with `WS_SUBPROTOCOL` in `api/protocol.ts`. */
export const WS_SUBPROTOCOL = 'denotask.v1';
/** Keep in sync with `WS_BEARER_PREFIX` in `api/protocol.ts`. */
export const WS_BEARER_PREFIX = 'base64url.bearer.denotask.';

/**
 * Builds a WebSocket URL (e.g. `/ws`, `/logs`) against the configured base URL, switching
 * http(s) to ws(s). The API key never goes into the URL (it would end up in proxy access logs),
 * see `wsProtocols`.
 */
export function wsUrl(path: string, params: Record<string, string> = {}): string {
  const url = new URL(apiUrl(path));
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

/**
 * Browsers cannot set an `Authorization` header on a WebSocket, so the API key is offered as a
 * base64url encoded `Sec-WebSocket-Protocol` entry. The server only echoes `denotask.v1` back.
 */
export function wsProtocols(token: string = settingsStore.state.apiKey): string[] {
  if (!token) return [];
  const bytes = new TextEncoder().encode(token);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const base64url = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return [WS_SUBPROTOCOL, `${WS_BEARER_PREFIX}${base64url}`];
}

/** Opens an authenticated WebSocket to `path` with the configured API key. */
export function openWs(path: string, params: Record<string, string> = {}): WebSocket {
  return new WebSocket(wsUrl(path, params), wsProtocols());
}
