import { describe, expect, it } from 'vite-plus/test';
import { findEntry, isBareSpecifier, resolveSpecifier, toEsmShUrl } from './specifiers';

const files = new Set(['index.ts', 'lib/util.ts', 'lib/data.json', 'lib/helpers/index.ts', 'x.js']);

describe('resolveSpecifier', () => {
  it('resolves relative imports from the importer folder', () => {
    expect(resolveSpecifier('./lib/util.ts', 'index.ts', files)).toEqual({
      kind: 'file',
      path: 'lib/util.ts',
    });
    expect(resolveSpecifier('../index.ts', 'lib/util.ts', files)).toEqual({
      kind: 'file',
      path: 'index.ts',
    });
    expect(resolveSpecifier('./data.json', 'lib/util.ts', files)).toEqual({
      kind: 'file',
      path: 'lib/data.json',
    });
    expect(resolveSpecifier('/lib/util.ts', 'lib/helpers/index.ts', files)).toEqual({
      kind: 'file',
      path: 'lib/util.ts',
    });
  });

  it('tries extensions, .js -> .ts and folder index files', () => {
    expect(resolveSpecifier('./lib/util', 'index.ts', files)).toMatchObject({
      path: 'lib/util.ts',
    });
    expect(resolveSpecifier('./lib/util.js', 'index.ts', files)).toMatchObject({
      path: 'lib/util.ts',
    });
    expect(resolveSpecifier('./helpers', 'lib/util.ts', files)).toMatchObject({
      path: 'lib/helpers/index.ts',
    });
    expect(resolveSpecifier('./x.js', 'index.ts', files)).toMatchObject({ path: 'x.js' });
  });

  it('reports missing files and imports leaving the project', () => {
    expect(resolveSpecifier('./nope.ts', 'index.ts', files).kind).toBe('error');
    expect(resolveSpecifier('../../x.ts', 'lib/util.ts', files).kind).toBe('error');
  });

  it('maps denotask to the shim', () => {
    expect(resolveSpecifier('denotask', 'lib/util.ts', files)).toEqual({ kind: 'denotask' });
  });

  it('rewrites npm, jsr and bare specifiers to esm.sh', () => {
    expect(resolveSpecifier('npm:zod@3.23.8', 'index.ts', files)).toEqual({
      kind: 'external',
      url: 'https://esm.sh/zod@3.23.8',
    });
    expect(resolveSpecifier('jsr:@std/encoding@1/base64', 'index.ts', files)).toEqual({
      kind: 'external',
      url: 'https://esm.sh/jsr/@std/encoding@1/base64',
    });
    expect(resolveSpecifier('lodash-es', 'index.ts', files)).toEqual({
      kind: 'external',
      url: 'https://esm.sh/lodash-es',
    });
    expect(resolveSpecifier('@hono/hono/cors', 'index.ts', files)).toEqual({
      kind: 'external',
      url: 'https://esm.sh/@hono/hono/cors',
    });
  });

  it('keeps URL imports external and rejects node builtins', () => {
    expect(resolveSpecifier('https://deno.land/x/a.ts', 'index.ts', files)).toEqual({
      kind: 'external',
      url: 'https://deno.land/x/a.ts',
    });
    expect(resolveSpecifier('node:fs', 'index.ts', files).kind).toBe('error');
  });
});

describe('helpers', () => {
  it('detects bare specifiers', () => {
    expect(isBareSpecifier('react')).toBe(true);
    expect(isBareSpecifier('@scope/pkg')).toBe(true);
    expect(isBareSpecifier('./x')).toBe(false);
    expect(isBareSpecifier('npm:x')).toBe(false);
    expect(toEsmShUrl('./x')).toBeNull();
  });

  it('finds the entry (index.ts before index.js)', () => {
    expect(findEntry(['index.js', 'index.ts'])).toBe('index.ts');
    expect(findEntry(['index.js'])).toBe('index.js');
    expect(findEntry(['main.ts'])).toBeUndefined();
  });
});
