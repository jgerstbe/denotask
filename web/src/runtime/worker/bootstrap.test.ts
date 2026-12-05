import { describe, expect, it } from 'vite-plus/test';
import { HARDEN_SOURCE, workerBootstrapSource } from './bootstrap';

// oxlint-disable-next-line typescript/no-implied-eval
const harden = new Function(`return ${HARDEN_SOURCE}`)() as (scope: object) => void;

/** A fake worker global: `indexedDB` as a prototype accessor like `WorkerGlobalScope`. */
function fakeScope() {
  const db = { open: () => 'opened' };
  const proto = {};
  Object.defineProperty(proto, 'indexedDB', { get: () => db, configurable: true });
  const scope = Object.create(proto) as Record<string, unknown>;
  scope.Worker = class {};
  scope.fetch = () => 'fetch';
  return { scope, proto };
}

describe('worker bootstrap', () => {
  it('hides indexedDB and Worker, also through the prototype', () => {
    const { scope, proto } = fakeScope();
    harden(scope);
    expect(scope.indexedDB).toBeUndefined();
    expect(scope.Worker).toBeUndefined();
    expect('SharedWorker' in scope ? scope.SharedWorker : undefined).toBeUndefined();
    expect(Reflect.get(proto, 'indexedDB', scope)).toBeUndefined();
    // Cannot be restored by the tab code.
    expect(() =>
      Object.defineProperty(scope, 'indexedDB', { value: {}, configurable: true }),
    ).toThrow();
    scope.indexedDB = {};
    expect(scope.indexedDB).toBeUndefined();
    // Other globals stay untouched.
    expect((scope.fetch as () => string)()).toBe('fetch');
  });

  it('imports the bundle after hardening', () => {
    const source = workerBootstrapSource('blob:http://x/1');
    expect(source.indexOf('(globalThis)')).toBeLessThan(
      source.indexOf('import("blob:http://x/1")'),
    );
  });
});
