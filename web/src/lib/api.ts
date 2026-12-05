import { settingsStore } from '../stores/settingsStore';

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, message: string, body: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

/** Auth/config problems that the user fixes on the Settings page. */
export function isAuthError(error: unknown): error is ApiError {
  return error instanceof ApiError && [401, 403, 503].includes(error.status);
}

/** Resolves a path against the configured admin base URL (default: same origin). */
export function apiUrl(path: string, baseUrl = settingsStore.state.baseUrl): string {
  const base = baseUrl.trim() || globalThis.location?.origin || 'http://localhost';
  return new URL(path, base.endsWith('/') ? base : `${base}/`).toString();
}

function parseBody(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function request(path: string, init: RequestInit, accept: string): Promise<Response> {
  const { apiKey } = settingsStore.state;
  const headers = new Headers(init.headers);
  if (apiKey) headers.set('Authorization', `Bearer ${apiKey}`);
  if (!headers.has('Accept')) headers.set('Accept', accept);
  if (init.body != null && typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const response = await fetch(apiUrl(path), { ...init, headers });
  if (!response.ok) {
    const body = parseBody(await response.text());
    const message =
      body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
        ? body.error
        : typeof body === 'string' && body.length < 300
          ? body
          : `${response.status} ${response.statusText}`;
    throw new ApiError(response.status, message, body);
  }
  return response;
}

/** Fetch JSON from the admin API with `Authorization: Bearer <apiKey>`. */
export async function fetchJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await request(path, init, 'application/json');
  return parseBody(await response.text()) as T;
}

/** Fetch a raw text body (file contents, d.ts) without JSON parsing. */
export async function fetchText(path: string, init: RequestInit = {}): Promise<string> {
  const response = await request(path, init, 'text/plain');
  return await response.text();
}
