/** Function names are lowercase DNS labels (they become a subdomain). */
export const FUNCTION_NAME_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export function isValidFunctionName(name: string): boolean {
  return FUNCTION_NAME_RE.test(name);
}

export type PathError = 'empty' | 'absolute' | 'traversal' | 'hidden' | 'invalidChars' | 'tooLong';

export interface PathRules {
  /**
   * Allow `.`-prefixed (hidden) segments like `.env`. The admin API rejects them for server
   * functions; browser tab projects (IndexedDB) can store them.
   */
  allowHidden?: boolean;
}

/** Trims, turns `\` into `/`, drops `./` prefixes, duplicate and trailing slashes. */
export function normalizeFilePath(input: string): string {
  return input
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^(\.\/)+/, '')
    .replace(/\/+$/, '');
}

/**
 * Validates a relative, `/` separated path inside a function folder (after normalization).
 * Returns `null` when valid. Without `allowHidden` this matches the admin API's rules.
 */
export function validateFilePath(path: string, rules: PathRules = {}): PathError | null {
  if (!path) return 'empty';
  if (path.startsWith('/') || /^[a-zA-Z]:/.test(path)) return 'absolute';
  if (path.length > 512) return 'tooLong';
  // oxlint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(path)) return 'invalidChars';
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.' || segment === '..') return 'traversal';
    if (/%2e|%2f|%5c/i.test(segment)) return 'traversal';
    if (segment.startsWith('.') && !rules.allowHidden) return 'hidden';
    if (segment.length > 255) return 'tooLong';
  }
  return null;
}

export function isValidFilePath(path: string, rules?: PathRules): boolean {
  return validateFilePath(path, rules) === null;
}

export function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i === -1 ? path : path.slice(i + 1);
}

export function dirname(path: string): string {
  const i = path.lastIndexOf('/');
  return i === -1 ? '' : path.slice(0, i);
}

export function joinPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

/** True when `path` is `dir` itself or lies below it. */
export function isWithin(path: string, dir: string): boolean {
  return path === dir || path.startsWith(`${dir}/`);
}

/** Moves `path` from below `from` to below `to` (folder rename). */
export function rebasePath(path: string, from: string, to: string): string {
  return path === from ? to : `${to}${path.slice(from.length)}`;
}

/** URL-encodes each path segment, keeping `/` separators. */
export function encodeFilePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

export function extname(path: string): string {
  const name = basename(path);
  const i = name.lastIndexOf('.');
  return i <= 0 ? '' : name.slice(i + 1).toLowerCase();
}

/** Monaco language id for a file path. */
export function languageForPath(path: string): string {
  switch (extname(path)) {
    case 'ts':
    case 'tsx':
    case 'mts':
    case 'cts':
      return 'typescript';
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return 'javascript';
    case 'json':
      return 'json';
    case 'md':
      return 'markdown';
    default:
      return 'plaintext';
  }
}

/** Files that take part in type checking (loaded eagerly as Monaco models). */
export function isScriptFile(path: string): boolean {
  const lang = languageForPath(path);
  return lang === 'typescript' || lang === 'javascript' || lang === 'json';
}
