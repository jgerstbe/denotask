import type { AdminConfig } from '../../types/admin';
import { targetUrl } from '../../proxy/forward';

/** Default `/ws` URL of the CLI clients (`client/tabClient.ts`). */
export const CLI_DEFAULT_WS_URL = 'ws://denotask.localhost:4505/ws';

/** The core `/ws` URL derived from the function URL template (`http://{name}.<sub>.<host>`). */
export function coreWsUrl(config: AdminConfig | undefined): string | undefined {
  const template = config?.functionUrlTemplate;
  if (!template?.includes('{name}.')) return undefined;
  try {
    const url = new URL(template.replace('{name}.', ''));
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname = '/ws';
    url.search = '';
    return url.href;
  } catch {
    return undefined;
  }
}

function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

/** The equivalent CLI proxy command (`client/proxy.ts`). */
export function cliCommand(name: string, target: string, wsUrl?: string): string {
  const parts = [
    'pkgx deno task proxy',
    `--target ${shellQuote(target)}`,
    `--tab ${shellQuote(name)}`,
  ];
  if (wsUrl && wsUrl !== CLI_DEFAULT_WS_URL) parts.push(`--url ${shellQuote(wsUrl)}`);
  return parts.join(' ');
}

export type TargetTestResult =
  | { kind: 'ok'; status: number; headers: string[] }
  | { kind: 'preflight'; status: number; headers: string[] }
  | { kind: 'redirect' }
  | { kind: 'failed'; detail: string };

/** Response headers every CORS response exposes; the others need Access-Control-Expose-Headers. */
const SAFELISTED = new Set([
  'cache-control',
  'content-language',
  'content-length',
  'content-type',
  'expires',
  'last-modified',
  'pragma',
]);

/**
 * Checks from this page whether the target can be proxied: a simple `GET /` (CORS) and one with
 * an `x-forwarded-host` header (preflight, like forwarded requests).
 */
export async function testTarget(
  target: string,
  {
    followRedirects = true,
    fetch: doFetch = globalThis.fetch.bind(globalThis),
    timeoutMs = 10_000,
  } = {},
): Promise<TargetTestResult> {
  const url = targetUrl(target, new URL('http://test/'));
  const init: RequestInit = {
    method: 'GET',
    mode: 'cors',
    credentials: 'omit',
    cache: 'no-store',
    redirect: followRedirects ? 'follow' : 'manual',
  };
  let simple: Response;
  try {
    simple = await doFetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    return { kind: 'failed', detail: (err as Error)?.message ?? String(err) };
  }
  void simple.body?.cancel().catch(() => {});
  if (simple.type === 'opaqueredirect' || simple.status === 0) return { kind: 'redirect' };
  const headers = [...simple.headers.keys()].filter((h) => !SAFELISTED.has(h));
  try {
    const preflighted = await doFetch(url, {
      ...init,
      headers: { 'x-forwarded-host': 'denotask-proxy-test' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    void preflighted.body?.cancel().catch(() => {});
  } catch {
    return { kind: 'preflight', status: simple.status, headers };
  }
  return { kind: 'ok', status: simple.status, headers };
}
