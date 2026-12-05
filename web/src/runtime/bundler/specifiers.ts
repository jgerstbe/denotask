/**
 * Import specifier resolution for browser tab projects (pure, unit tested).
 *
 * - relative (`./x.ts`, `../lib/y`) and root (`/x.ts`) imports resolve to project files
 * - `denotask` resolves to the in-worker shim
 * - `npm:` prefixes and bare package names are rewritten to `https://esm.sh/<pkg>`
 * - `jsr:` prefixes are rewritten to `https://esm.sh/jsr/<@scope/pkg>`
 * - `http(s):`, `data:` and `blob:` URLs stay external (loaded by the worker at runtime)
 * - `node:` builtins are not available in the browser
 */

export const ESM_SH = 'https://esm.sh';
export const DENOTASK_SPECIFIER = 'denotask';

/** Extensions tried for relative imports without (or with a different) extension. */
const RESOLVE_SUFFIXES = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.mts', '.json'];
const INDEX_FILES = ['index.ts', 'index.tsx', 'index.js', 'index.mjs'];

export type Resolved =
  | { kind: 'file'; path: string }
  | { kind: 'denotask' }
  | { kind: 'external'; url: string }
  | { kind: 'error'; message: string };

/** Entry file of a project (`index.ts` wins over `index.js`), or `undefined`. */
export function findEntry(paths: Iterable<string>): string | undefined {
  const set = new Set(paths);
  return ['index.ts', 'index.js'].find((p) => set.has(p));
}

/** Joins and normalizes a relative specifier against the importer's folder (no leading `/`). */
export function resolveRelativePath(specifier: string, importer: string): string | null {
  const base = specifier.startsWith('/') ? [] : importer.split('/').slice(0, -1);
  const segments = [...base];
  for (const segment of specifier.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (!segments.length) return null; // leaves the project
      segments.pop();
    } else segments.push(segment);
  }
  return segments.join('/');
}

/** Maps `npm:`, `jsr:` and bare specifiers to esm.sh URLs (`null` if not such a specifier). */
export function toEsmShUrl(specifier: string): string | null {
  if (specifier.startsWith('npm:')) {
    return `${ESM_SH}/${specifier.slice(4).replace(/^\/+/, '')}`;
  }
  if (specifier.startsWith('jsr:')) {
    return `${ESM_SH}/jsr/${specifier.slice(4).replace(/^\/+/, '')}`;
  }
  if (isBareSpecifier(specifier)) return `${ESM_SH}/${specifier}`;
  return null;
}

/** `lodash`, `@scope/pkg/sub` (not relative, not a URL, no scheme). */
export function isBareSpecifier(specifier: string): boolean {
  if (!specifier || specifier.startsWith('.') || specifier.startsWith('/')) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(specifier)) return false;
  return /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*/i.test(specifier);
}

/**
 * Resolves `specifier` imported from the project file `importer` (a project path such as
 * `lib/util.ts`) against the project's file paths.
 */
export function resolveSpecifier(
  specifier: string,
  importer: string,
  files: ReadonlySet<string>,
): Resolved {
  if (specifier === DENOTASK_SPECIFIER) return { kind: 'denotask' };

  if (specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('/')) {
    const path = resolveRelativePath(specifier, importer);
    if (path === null) {
      return { kind: 'error', message: `"${specifier}" points outside of the project` };
    }
    for (const suffix of RESOLVE_SUFFIXES) {
      if (files.has(path + suffix)) return { kind: 'file', path: path + suffix };
    }
    // `./x.js` written for a `./x.ts` source (TypeScript convention).
    const swapped = path.replace(/\.(m?)js$/, '.$1ts');
    if (swapped !== path && files.has(swapped)) return { kind: 'file', path: swapped };
    for (const index of INDEX_FILES) {
      const candidate = path ? `${path}/${index}` : index;
      if (files.has(candidate)) return { kind: 'file', path: candidate };
    }
    return { kind: 'error', message: `Cannot find "${specifier}" (imported from ${importer})` };
  }

  if (/^https?:\/\//i.test(specifier) || /^(data|blob):/i.test(specifier)) {
    return { kind: 'external', url: specifier };
  }
  if (specifier.startsWith('node:')) {
    return {
      kind: 'error',
      message: `"${specifier}": Node.js builtins are not available in browser tabs`,
    };
  }
  const url = toEsmShUrl(specifier);
  if (url) return { kind: 'external', url };
  return { kind: 'error', message: `Unsupported import "${specifier}"` };
}

/** esbuild loader for a project file. */
export function loaderFor(path: string): 'ts' | 'tsx' | 'js' | 'jsx' | 'json' | 'text' {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
      return 'ts';
    case 'tsx':
      return 'tsx';
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'js';
    case 'jsx':
      return 'jsx';
    case 'json':
      return 'json';
    default:
      return 'text';
  }
}
