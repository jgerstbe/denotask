import { isValidFunctionName } from '../lib/paths';
import { appDb, type StoredProxy } from '../projects/projectDb';

/**
 * Tab proxies stored in IndexedDB (`proxies` store of the shared `denotask` database). A proxy
 * registers `name` as a tab and forwards every request to `target` from this browser window.
 */
export type ProxyDefinition = StoredProxy;

export interface ProxyInput {
  name: string;
  target: string;
  autostart?: boolean;
  /** Header overrides for the target request; an empty value removes the header. */
  headers?: Record<string, string>;
  /** Follow redirects (default) or answer them with `502` (browsers hide redirect responses). */
  followRedirects?: boolean;
}

export type ProxyErrorCode =
  | 'notFound'
  | 'exists'
  | 'invalidName'
  | 'invalidTarget'
  | 'invalidHeader';

export class ProxyError extends Error {
  readonly code: ProxyErrorCode;

  constructor(code: ProxyErrorCode, message: string) {
    super(message);
    this.name = 'ProxyError';
    this.code = code;
  }
}

/** HTTP token characters (RFC 9110). */
const HEADER_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

export function isValidHeaderName(name: string): boolean {
  return HEADER_NAME_RE.test(name);
}

/**
 * Normalizes a target base URL (`http(s)://host[:port][/base]`, no query or fragment, no trailing
 * slash). Returns `null` for anything else.
 */
export function normalizeTarget(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password || url.search || url.hash) return null;
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${path}`;
}

function clean(input: ProxyInput, previous?: ProxyDefinition): Omit<ProxyDefinition, 'createdAt'> {
  if (!isValidFunctionName(input.name)) {
    throw new ProxyError('invalidName', `Invalid proxy name "${input.name}"`);
  }
  const target = normalizeTarget(input.target);
  if (!target) throw new ProxyError('invalidTarget', `Invalid target URL "${input.target}"`);
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    const key = name.trim().toLowerCase();
    if (!key) continue;
    if (!isValidHeaderName(key) || /[\r\n]/.test(value)) {
      throw new ProxyError('invalidHeader', `Invalid header "${name}"`);
    }
    headers[key] = value;
  }
  return {
    name: input.name,
    target,
    autostart: input.autostart ?? previous?.autostart ?? true,
    updatedAt: Math.max(Date.now(), (previous?.updatedAt ?? 0) + 1),
    ...(Object.keys(headers).length ? { headers } : {}),
    followRedirects: input.followRedirects ?? previous?.followRedirects ?? true,
  };
}

type Listener = () => void;
const listeners = new Set<Listener>();

/** Called after every write (query invalidation, runtime reloads). */
export function onProxiesChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify() {
  for (const listener of listeners) listener();
}

export async function listProxies(): Promise<ProxyDefinition[]> {
  const all = await (await appDb()).getAll('proxies');
  return all.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getProxy(name: string): Promise<ProxyDefinition | undefined> {
  return (await appDb()).get('proxies', name);
}

export async function createProxy(input: ProxyInput): Promise<ProxyDefinition> {
  const proxy: ProxyDefinition = { ...clean(input), createdAt: Date.now() };
  const tx = (await appDb()).transaction('proxies', 'readwrite');
  if (await tx.store.get(proxy.name)) {
    tx.abort();
    await tx.done.catch(() => {});
    throw new ProxyError('exists', `Proxy "${proxy.name}" already exists`);
  }
  await tx.store.put(proxy);
  await tx.done;
  notify();
  return proxy;
}

/** Replaces the settings of `name`; `input.name` may differ (rename). */
export async function updateProxy(name: string, input: ProxyInput): Promise<ProxyDefinition> {
  const tx = (await appDb()).transaction('proxies', 'readwrite');
  const fail = async (error: ProxyError): Promise<never> => {
    tx.abort();
    await tx.done.catch(() => {});
    throw error;
  };
  const previous = await tx.store.get(name);
  if (!previous) return fail(new ProxyError('notFound', `Proxy "${name}" not found`));
  let next: ProxyDefinition;
  try {
    next = { ...clean(input, previous), createdAt: previous.createdAt };
  } catch (err) {
    return fail(err as ProxyError);
  }
  if (next.name !== name) {
    if (await tx.store.get(next.name)) {
      return fail(new ProxyError('exists', `Proxy "${next.name}" already exists`));
    }
    await tx.store.delete(name);
  }
  await tx.store.put(next);
  await tx.done;
  notify();
  return next;
}

export async function setProxyAutostart(
  name: string,
  autostart: boolean,
): Promise<ProxyDefinition> {
  const previous = await getProxy(name);
  if (!previous) throw new ProxyError('notFound', `Proxy "${name}" not found`);
  return updateProxy(name, { ...previous, autostart });
}

export async function deleteProxy(name: string): Promise<void> {
  await (await appDb()).delete('proxies', name);
  notify();
}
