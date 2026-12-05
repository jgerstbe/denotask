import { describe, expect, it } from 'vite-plus/test';
import {
  basename,
  dirname,
  encodeFilePath,
  isScriptFile,
  isValidFunctionName,
  isWithin,
  languageForPath,
  normalizeFilePath,
  rebasePath,
  validateFilePath,
} from './paths';

describe('function names', () => {
  it.each(['a', 'hello', 'my-fn-2', '0', 'a'.repeat(63)])('accepts %s', (name) => {
    expect(isValidFunctionName(name)).toBe(true);
  });
  it.each(['', '-a', 'a-', 'Hello', 'a_b', 'a.b', 'a'.repeat(64), 'ä'])('rejects %s', (name) => {
    expect(isValidFunctionName(name)).toBe(false);
  });
});

describe('file paths', () => {
  it('normalizes user input', () => {
    expect(normalizeFilePath('  ./lib//util.ts/ ')).toBe('lib/util.ts');
    expect(normalizeFilePath('lib\\a.ts')).toBe('lib/a.ts');
  });

  it('validates', () => {
    expect(validateFilePath('index.ts')).toBeNull();
    expect(validateFilePath('lib/util.ts')).toBeNull();
    expect(validateFilePath('.env.example', { allowHidden: true })).toBeNull();
    expect(validateFilePath('')).toBe('empty');
    expect(validateFilePath('/etc/passwd')).toBe('absolute');
    expect(validateFilePath('C:/x')).toBe('absolute');
    expect(validateFilePath('../x')).toBe('traversal');
    expect(validateFilePath('a/../../x')).toBe('traversal');
    expect(validateFilePath('a/./b')).toBe('traversal');
    expect(validateFilePath('a/%2e%2e/b')).toBe('traversal');
    expect(validateFilePath('a\u0000b')).toBe('invalidChars');
    expect(validateFilePath('x'.repeat(600))).toBe('tooLong');
    expect(validateFilePath(`a/${'x'.repeat(256)}`)).toBe('tooLong');
  });

  it('rejects hidden segments unless allowed (the admin API rejects them)', () => {
    for (const path of ['.env', 'a/.x', '.config/a.ts', 'a/.b/c.ts']) {
      expect(validateFilePath(path)).toBe('hidden');
      expect(validateFilePath(path, { allowHidden: true })).toBeNull();
    }
    expect(validateFilePath('a.b/c.d.ts')).toBeNull();
    // Traversal stays traversal even when hidden segments are allowed.
    expect(validateFilePath('a/../b', { allowHidden: true })).toBe('traversal');
    expect(validateFilePath('./a', { allowHidden: true })).toBe('traversal');
  });

  it('splits and rebases paths', () => {
    expect(basename('a/b/c.ts')).toBe('c.ts');
    expect(dirname('a/b/c.ts')).toBe('a/b');
    expect(dirname('c.ts')).toBe('');
    expect(isWithin('lib/a.ts', 'lib')).toBe(true);
    expect(isWithin('library/a.ts', 'lib')).toBe(false);
    expect(rebasePath('lib/x/a.ts', 'lib', 'src/lib')).toBe('src/lib/x/a.ts');
    expect(encodeFilePath('my dir/a#b.ts')).toBe('my%20dir/a%23b.ts');
  });

  it('maps languages', () => {
    expect(languageForPath('a.ts')).toBe('typescript');
    expect(languageForPath('a.mjs')).toBe('javascript');
    expect(languageForPath('deno.json')).toBe('json');
    expect(languageForPath('README')).toBe('plaintext');
    expect(isScriptFile('a.ts')).toBe(true);
    expect(isScriptFile('a.png')).toBe(false);
  });
});
