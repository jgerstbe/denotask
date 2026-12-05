import { describe, expect, it } from 'vite-plus/test';
import { formatCode, parserFor } from './formatCode';

describe('formatCode', () => {
  it('formats TypeScript with repo style', async () => {
    const out = await formatCode('const a:number=1\nexport   default {a}', 'index.ts');
    expect(out).toBe('const a: number = 1;\nexport default { a };\n');
  });

  it('formats JavaScript with single quotes', async () => {
    expect(await formatCode('let s = "x"', 'main.js')).toBe("let s = 'x';\n");
  });

  it('formats JSON', async () => {
    expect(await formatCode('{"a":1}', 'deno.json')).toBe('{ "a": 1 }\n');
  });

  it('leaves unknown file types untouched', async () => {
    expect(await formatCode('  # hi', 'README.md')).toBe('  # hi');
    expect(parserFor('x.txt')).toBeUndefined();
  });

  it('rejects invalid code', async () => {
    await expect(formatCode('const = ;', 'bad.ts')).rejects.toThrow();
  });
});
