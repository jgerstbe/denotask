import { load as loadDotenv } from '@std/dotenv';
import { isAbsolute, relative, resolve, SEPARATOR } from '@std/path';

/** Every env variable the admin server reads (also its `--allow-env` list, see `launch.ts`). */
export const ADMIN_ENV = [
  'ADMIN_HOSTNAME',
  'ADMIN_PORT',
  'ADMIN_API_KEYS',
  'ADMIN_WEB_DIR',
  'HOSTNAME',
  'PORT',
  'FUNCTIONS_SUBDOMAIN',
  'LOCAL_TASK_DIR',
  'TASK_TIMEOUT_MS',
  'PUBLIC_BASE_URL',
] as const;

export type AdminEnv = (typeof ADMIN_ENV)[number];

export type AdminConfig = {
  hostname: string;
  port: number;
  apiKeys: string[];
  /** Absolute path of the built frontend. */
  webDir: string;
  /** Absolute path of `LOCAL_TASK_DIR`. */
  functionsDir: string;
  timeoutMs: number;
  core: CoreLocation;
  /**
   * Origin the core is reached at from outside (`PUBLIC_BASE_URL`), used for the URLs shown in the
   * UI. Unset: derived from the core location (`http://<sub>.<baseHost>:<port>`).
   */
  publicBaseUrl?: string;
};

/**
 * Where the core runtime listens and how it is addressed. The core routes by the `Host` header
 * (`<FUNCTIONS_SUBDOMAIN>.<host>` for `/ws` and `/logs`, `<name>.<FUNCTIONS_SUBDOMAIN>.<host>` for
 * functions), so requests go to `connect` while their URLs (and thereby `Host`) use `baseHost`.
 */
export type CoreLocation = {
  /** `host:port` the admin opens TCP connections to. */
  connect: string;
  /** Host part of the virtual URLs, `localhost` when `HOSTNAME` is an IP address. */
  baseHost: string;
  port: number;
  functionsSubdomain: string;
};

/** Reads `.env` without exporting it; real environment variables take precedence. */
export async function loadEnv(): Promise<(key: AdminEnv) => string | undefined> {
  const dotenv = await loadDotenv();
  return (key) => Deno.env.get(key) ?? dotenv[key];
}

export function list(value: string | undefined) {
  return (value ?? '').split(',').map((t) => t.trim()).filter(Boolean);
}

export function resolveFunctionsDir(value: string | undefined) {
  return resolve(Deno.cwd(), value || 'examples');
}

export function resolveWebDir(value: string | undefined) {
  return resolve(Deno.cwd(), value || 'web/dist');
}

/**
 * Checks a folder the admin launcher grants permissions for: it must lie strictly inside `cwd`
 * (the core only has `--allow-read=./`, and the working directory itself would give the admin
 * write access to `.env` and the runtime) and contain no comma (permission flags are comma
 * separated lists). Returns an error message, or `undefined` when the folder is fine.
 */
export function checkDir(name: string, dir: string, cwd = Deno.cwd()): string | undefined {
  if (dir.includes(',')) return `${name} must not contain a comma: ${dir}`;
  const rel = relative(cwd, dir);
  if (!rel || rel === '..' || rel.startsWith(`..${SEPARATOR}`) || isAbsolute(rel)) {
    return `${name} must be a folder inside the working directory ${cwd}: ${dir}`;
  }
}

export function buildConfig(env: (key: AdminEnv) => string | undefined): AdminConfig {
  const timeout = Number(env('TASK_TIMEOUT_MS'));
  return {
    hostname: env('ADMIN_HOSTNAME') || '127.0.0.1',
    port: Number(env('ADMIN_PORT')) || 4506,
    apiKeys: list(env('ADMIN_API_KEYS')),
    webDir: resolveWebDir(env('ADMIN_WEB_DIR')),
    functionsDir: resolveFunctionsDir(env('LOCAL_TASK_DIR')),
    timeoutMs: timeout > 0 ? timeout : 5000,
    core: coreLocation(
      env('HOSTNAME') || '127.0.0.1',
      Number(env('PORT')) || 4505,
      env('FUNCTIONS_SUBDOMAIN') || 'denotask',
    ),
    publicBaseUrl: parsePublicBaseUrl(env('PUBLIC_BASE_URL')),
  };
}

/**
 * Validates `PUBLIC_BASE_URL` (`http(s)://host[:port]`, without path, query or credentials) and
 * returns its origin. Throws with a readable message on invalid values.
 */
export function parsePublicBaseUrl(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`PUBLIC_BASE_URL is not a valid URL: ${trimmed}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`PUBLIC_BASE_URL must be an http(s) URL: ${trimmed}`);
  }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(
      `PUBLIC_BASE_URL must be an origin like https://example.com[:port], without path: ${trimmed}`,
    );
  }
  return url.origin;
}

export function coreLocation(
  hostname: string,
  port: number,
  functionsSubdomain: string,
): CoreLocation {
  const host = hostname.replace(/^\[|\]$/g, '');
  const isIpv6 = host.includes(':');
  const isIp = isIpv6 || /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  // Wildcard bind addresses are reached over loopback.
  const connectHost = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host;
  return {
    connect: `${connectHost.includes(':') ? `[${connectHost}]` : connectHost}:${port}`,
    // `<name>.<sub>.127.0.0.1` is no valid URL host, and the core ignores everything after the
    // second label anyway.
    baseHost: isIp ? 'localhost' : host,
    port,
    functionsSubdomain,
  };
}

/** `http://<sub>.<baseHost>:<port>` */
export function coreRootUrl(core: CoreLocation) {
  return `http://${core.functionsSubdomain}.${core.baseHost}:${core.port}`;
}

/** `http://<name>.<sub>.<baseHost>:<port>` */
export function functionUrl(core: CoreLocation, name: string) {
  return `http://${name}.${core.functionsSubdomain}.${core.baseHost}:${core.port}`;
}

/**
 * URLs of the core as seen from the browser: below `PUBLIC_BASE_URL` when set
 * (`https://example.com` -> `https://<sub>.example.com`, `https://{name}.<sub>.example.com`),
 * otherwise the internal core URLs.
 */
export function publicUrls(
  { core, publicBaseUrl }: Pick<AdminConfig, 'core' | 'publicBaseUrl'>,
): { coreUrl: string; functionUrlTemplate: string } {
  if (!publicBaseUrl) {
    return { coreUrl: coreRootUrl(core), functionUrlTemplate: functionUrl(core, '{name}') };
  }
  const { protocol, host } = new URL(publicBaseUrl);
  return {
    coreUrl: `${protocol}//${core.functionsSubdomain}.${host}`,
    functionUrlTemplate: `${protocol}//{name}.${core.functionsSubdomain}.${host}`,
  };
}
