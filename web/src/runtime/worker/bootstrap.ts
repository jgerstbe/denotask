/**
 * Bootstrap of a tab worker. Tab workers are created from blob URLs, so they run on the origin of
 * the web UI and could open its IndexedDB database (projects, proxy targets). Before the bundled
 * project (including its esm.sh imports, which ES modules evaluate before the importing code) is
 * loaded with a dynamic `import()`, the bootstrap hides:
 *
 * - `indexedDB` (own property on the global and the `WorkerGlobalScope.prototype` accessor), so
 *   `typeof indexedDB === 'undefined'` like in Deno;
 * - `Worker` / `SharedWorker`, so the code cannot start a nested worker with a fresh global.
 *
 * This is hardening against accidental or careless access, not a sandbox: tab code still runs
 * with the page's origin (same-origin `fetch`, no API key though, which lives in `localStorage`).
 *
 * The source is a string (not a stringified function), so bundling and minification cannot
 * change it.
 */
export const HARDEN_SOURCE = `(scope) => {
  const hidden = ['indexedDB', 'Worker', 'SharedWorker'];
  const hide = (target, key) => {
    try {
      Object.defineProperty(target, key, {
        get: () => undefined,
        set: () => {},
        enumerable: false,
        configurable: false,
      });
    } catch {
      // not configurable: nothing we can do
    }
  };
  for (const key of hidden) {
    for (let target = Object.getPrototypeOf(scope); target; target = Object.getPrototypeOf(target)) {
      if (Object.prototype.hasOwnProperty.call(target, key)) hide(target, key);
    }
    hide(scope, key);
  }
}`;

/** Source of the worker entry module: hardens the global, then imports the bundle. */
export function workerBootstrapSource(bundleUrl: string): string {
  return [
    `(${HARDEN_SOURCE})(globalThis);`,
    // A failed import is rethrown as an uncaught error, so it reaches the Worker's `onerror`.
    `import(${JSON.stringify(bundleUrl)}).catch((err) => { setTimeout(() => { throw err; }); });`,
    '',
  ].join('\n');
}
