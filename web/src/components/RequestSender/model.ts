import { headerValue } from '../../lib/body';
import { readJson, writeJson } from '../../lib/storage';
import type { SendRequest } from '../../types/admin';

export type BodyMode = 'none' | 'json' | 'text' | 'file';

export interface HeaderRow {
  key: string;
  value: string;
  enabled: boolean;
}

export interface FileBody {
  name: string;
  type: string;
  size: number;
  base64: string;
}

export interface SenderState {
  method: string;
  path: string;
  query: string;
  headers: HeaderRow[];
  bodyMode: BodyMode;
  bodyText: string;
  file?: FileBody;
}

export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

export function defaultSenderState(): SenderState {
  return { method: 'GET', path: '/', query: '', headers: [], bodyMode: 'none', bodyText: '' };
}

const storageKey = (key: string) => `denotask.sender.${key}`;
/** Files above this size are not remembered in localStorage. */
const MAX_STORED_FILE = 256 * 1024;

export function loadSenderState(key: string): SenderState {
  const stored = readJson<Partial<SenderState>>(storageKey(key));
  const base = defaultSenderState();
  if (!stored || typeof stored !== 'object') return base;
  return {
    method: typeof stored.method === 'string' ? stored.method : base.method,
    path: typeof stored.path === 'string' ? stored.path : base.path,
    query: typeof stored.query === 'string' ? stored.query : base.query,
    headers: Array.isArray(stored.headers)
      ? stored.headers
          .filter(
            (h): h is HeaderRow => !!h && typeof h.key === 'string' && typeof h.value === 'string',
          )
          .map((h) => ({ key: h.key, value: h.value, enabled: h.enabled !== false }))
      : base.headers,
    bodyMode: ['none', 'json', 'text', 'file'].includes(stored.bodyMode as string)
      ? (stored.bodyMode as BodyMode)
      : base.bodyMode,
    bodyText: typeof stored.bodyText === 'string' ? stored.bodyText : base.bodyText,
    file: stored.file && typeof stored.file.base64 === 'string' ? stored.file : undefined,
  };
}

export function saveSenderState(key: string, state: SenderState): void {
  const file = state.file && state.file.size <= MAX_STORED_FILE ? state.file : undefined;
  writeJson(storageKey(key), { ...state, file });
}

/** Methods that never carry a body. */
export function methodHasBody(method: string): boolean {
  return !['GET', 'HEAD'].includes(method.toUpperCase());
}

/** Builds the `/api/send` payload from the editor state. */
export function buildSendRequest(
  state: SenderState,
  target: { function: string } | { url: string },
): SendRequest {
  const headers: Record<string, string> = {};
  for (const h of state.headers) {
    const key = h.key.trim();
    if (h.enabled && key) headers[key] = h.value;
  }
  const req: SendRequest = {
    ...target,
    method: state.method.toUpperCase(),
    path: state.path.trim()
      ? state.path.trim().startsWith('/')
        ? state.path.trim()
        : `/${state.path.trim()}`
      : '/',
  };
  const query = state.query.trim().replace(/^\?/, '');
  if (query) req.query = query;

  if (methodHasBody(req.method) && state.bodyMode !== 'none') {
    let contentType: string | undefined;
    if (state.bodyMode === 'file') {
      if (state.file) {
        req.bodyBase64 = state.file.base64;
        contentType = state.file.type || 'application/octet-stream';
      }
    } else {
      req.body = state.bodyText;
      contentType = state.bodyMode === 'json' ? 'application/json' : 'text/plain; charset=utf-8';
    }
    if (contentType && !headerValue(headers, 'content-type')) headers['Content-Type'] = contentType;
  }
  if (Object.keys(headers).length) req.headers = headers;
  return req;
}
