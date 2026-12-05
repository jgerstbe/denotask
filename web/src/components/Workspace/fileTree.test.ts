import { describe, expect, it } from 'vite-plus/test';
import { renameBuffers, dirtyPaths } from './buffers';
import { allFolders, buildFileTree, parseNodeKey } from './fileTree';

describe('buildFileTree', () => {
  it('nests folders first, alphabetically', () => {
    const tree = buildFileTree(['index.ts', 'lib/b.ts', 'lib/a.ts', 'a.json'], ['empty']);
    expect(tree.map((n) => n.title)).toEqual(['empty', 'lib', 'a.json', 'index.ts']);
    const lib = tree.find((n) => n.title === 'lib')!;
    expect(lib.key).toBe('d:lib');
    expect(lib.children!.map((n) => n.path)).toEqual(['lib/a.ts', 'lib/b.ts']);
    expect(parseNodeKey('f:lib/a.ts')).toEqual({ type: 'file', path: 'lib/a.ts' });
  });

  it('lists all implied folders', () => {
    expect(allFolders(['a/b/c.ts', 'x.ts'], ['d/e'])).toEqual(['a', 'a/b', 'd', 'd/e']);
  });
});

describe('buffers', () => {
  it('tracks dirty files and keeps them across renames', () => {
    const buffers = renameBuffers(
      { 'a.ts': { saved: '1', current: '2' }, 'b.ts': { saved: 'x', current: 'x' } },
      { 'a.ts': 'lib/a.ts' },
    );
    expect(dirtyPaths(buffers)).toEqual(['lib/a.ts']);
  });
});
