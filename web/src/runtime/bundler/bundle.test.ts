import * as esbuild from 'esbuild-wasm';
import { describe, expect, it } from 'vite-plus/test';
import shimSource from '../worker/denotaskShim.ts?raw';
import { BundleError, bundleProject, type EsbuildBuild } from './bundle';

// Node build of esbuild-wasm (same API as the browser build).
const build = esbuild.build as EsbuildBuild;

describe('bundleProject', () => {
  it('bundles relative imports, the denotask shim and keeps esm.sh imports external', async () => {
    const code = await bundleProject(
      build,
      {
        'index.ts': [
          "import { handleRequest, HttpStatus } from 'denotask';",
          "import { greet } from './lib/greet.ts';",
          "import data from './lib/data.json';",
          "import { z } from 'npm:zod@3';",
          "import { encodeBase64 } from 'jsr:@std/encoding/base64';",
          'handleRequest((req) => ({ status: HttpStatus.OK, payload: greet(String(data.who)) + z + encodeBase64 }));',
        ].join('\n'),
        'lib/greet.ts': 'export const greet = (name: string): string => `hello ${name}`;',
        'lib/data.json': '{ "who": "tab" }',
      },
      shimSource,
    );
    expect(code).toContain('hello ');
    expect(code).toContain('"tab"');
    expect(code).toContain('https://esm.sh/zod@3');
    expect(code).toContain('https://esm.sh/jsr/@std/encoding/base64');
    expect(code).toContain('__denotaskReady');
    // The shim comes before the project code (console capture during evaluation).
    expect(code.indexOf('WorkerGlobalScope')).toBeLessThan(code.indexOf('hello '));
  });

  it('reports syntax errors with file and line', async () => {
    const error = await bundleProject(
      build,
      { 'index.ts': "import './broken.ts';", 'broken.ts': 'const = 1;' },
      shimSource,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BundleError);
    expect((error as BundleError).message).toMatch(/broken\.ts:1:/);
  });

  it('reports unresolved imports and a missing entry', async () => {
    const error = await bundleProject(
      build,
      { 'index.ts': "import './missing.ts';" },
      shimSource,
    ).catch((e: unknown) => e);
    expect((error as BundleError).message).toMatch(/Cannot find "\.\/missing\.ts"/);
    await expect(bundleProject(build, { 'main.ts': '' }, shimSource)).rejects.toThrow(
      /no index\.ts/,
    );
  });
});
