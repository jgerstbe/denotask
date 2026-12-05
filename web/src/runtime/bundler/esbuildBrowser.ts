import type { EsbuildBuild } from './bundle';

let ready: Promise<EsbuildBuild> | undefined;

/**
 * Loads and initializes esbuild-wasm once. The wasm binary is served from our own build
 * (Vite `?url` asset), not from a CDN; esbuild runs in its own worker.
 */
export function loadEsbuild(): Promise<EsbuildBuild> {
  ready ??= (async () => {
    const [esbuild, { default: wasmURL }] = await Promise.all([
      import('esbuild-wasm/esm/browser.js'),
      import('esbuild-wasm/esbuild.wasm?url'),
    ]);
    await esbuild.initialize({ wasmURL, worker: true });
    return esbuild.build as EsbuildBuild;
  })().catch((err: unknown) => {
    ready = undefined;
    throw err;
  });
  return ready;
}
