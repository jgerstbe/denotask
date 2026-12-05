import type { BuildOptions, BuildResult, Message, Plugin } from 'esbuild-wasm';
import { DENOTASK_SPECIFIER, findEntry, loaderFor, resolveSpecifier } from './specifiers';

/** The esbuild `build` function (browser: esbuild-wasm, tests: the Node build). */
export type EsbuildBuild = (options: BuildOptions & { write: false }) => Promise<BuildResult>;

const PROJECT_NS = 'denotask-project';
const SHIM_NS = 'denotask-shim';
const ENTRY = '<denotask-entry>';

export class BundleError extends Error {
  readonly messages: string[];

  constructor(messages: string[]) {
    super(messages.join('\n') || 'Bundling failed');
    this.name = 'BundleError';
    this.messages = messages;
  }
}

export function formatEsbuildMessage(message: Pick<Message, 'text' | 'location'>): string {
  const loc = message.location;
  if (!loc) return message.text;
  const file = loc.file.replace(`${PROJECT_NS}:`, '');
  return `${file}:${loc.line}:${loc.column + 1}: ${message.text}`;
}

/**
 * esbuild plugin serving a project from memory: relative imports resolve to project files,
 * `denotask` to the worker shim, npm/jsr/bare imports to esm.sh URLs (external) and URLs stay
 * external.
 */
export function projectPlugin(files: Record<string, string>, shimSource: string): Plugin {
  const paths = new Set(Object.keys(files));
  return {
    name: 'denotask-project',
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        if (args.kind === 'entry-point') return { path: ENTRY, namespace: PROJECT_NS };
        // Imports from the shim or the synthetic entry resolve like project-root imports.
        const importer =
          args.namespace === PROJECT_NS && args.importer !== ENTRY ? args.importer : '';
        const resolved = resolveSpecifier(args.path, importer || 'index.ts', paths);
        switch (resolved.kind) {
          case 'file':
            return { path: resolved.path, namespace: PROJECT_NS };
          case 'denotask':
            return { path: DENOTASK_SPECIFIER, namespace: SHIM_NS };
          case 'external':
            return { path: resolved.url, external: true };
          case 'error':
            return { errors: [{ text: resolved.message }] };
        }
      });
      build.onLoad({ filter: /.*/, namespace: SHIM_NS }, () => ({
        contents: shimSource,
        loader: 'ts',
      }));
      build.onLoad({ filter: /.*/, namespace: PROJECT_NS }, (args) => {
        if (args.path === ENTRY) {
          const entry = findEntry(paths)!;
          // The shim is evaluated first (console capture), then the project, then `ready`.
          return {
            contents: [
              `import { __denotaskReady } from '${DENOTASK_SPECIFIER}';`,
              `import './${entry}';`,
              `__denotaskReady();`,
            ].join('\n'),
            loader: 'js',
          };
        }
        const contents = files[args.path];
        if (contents === undefined) return { errors: [{ text: `File not found: ${args.path}` }] };
        return { contents, loader: loaderFor(args.path) };
      });
    },
  };
}

/** Bundles a project (path -> content) into one ES module for a module worker. */
export async function bundleProject(
  build: EsbuildBuild,
  files: Record<string, string>,
  shimSource: string,
): Promise<string> {
  if (!findEntry(Object.keys(files))) {
    throw new BundleError(['The project has no index.ts or index.js']);
  }
  let result: BuildResult;
  try {
    result = await build({
      entryPoints: [ENTRY],
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      sourcemap: 'inline',
      logLevel: 'silent',
      plugins: [projectPlugin(files, shimSource)],
    });
  } catch (err) {
    const errors = (err as { errors?: Message[] }).errors;
    if (errors?.length) throw new BundleError(errors.map(formatEsbuildMessage));
    throw new BundleError([err instanceof Error ? err.message : String(err)]);
  }
  if (result.errors.length) throw new BundleError(result.errors.map(formatEsbuildMessage));
  const output = result.outputFiles?.[0];
  if (!output) throw new BundleError(['esbuild produced no output']);
  return output.text;
}
