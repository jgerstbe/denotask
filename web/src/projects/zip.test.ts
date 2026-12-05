import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vite-plus/test';
import type { Project } from './projectDb';
import {
  exportProjectsZip,
  MANIFEST,
  parseProjectsZip,
  planImport,
  sanitizeProjectName,
  uniqueName,
} from './zip';

const project = (name: string, files: Record<string, string>, autostart = true): Project => ({
  name,
  files,
  createdAt: 1,
  updatedAt: 2,
  autostart,
});

describe('zip export/import', () => {
  it('round-trips projects with metadata', () => {
    const projects = [
      project('a', { 'index.ts': 'export {};', 'lib/ü.ts': '// ünïcode' }, false),
      project('b', { 'index.js': 'console.log(1)' }),
    ];
    const parsed = parseProjectsZip(exportProjectsZip(projects));
    expect(parsed).toEqual([
      { name: 'a', files: projects[0]!.files, autostart: false, createdAt: 1 },
      { name: 'b', files: projects[1]!.files, autostart: true, createdAt: 1 },
    ]);
  });

  it('imports a zip with files at the root as one project named after the zip', () => {
    const data = zipSync({
      'index.ts': strToU8('x'),
      'lib/': new Uint8Array(),
      'lib/y.ts': strToU8('y'),
      '__MACOSX/._index.ts': strToU8(''),
    });
    expect(parseProjectsZip(data, 'My Project.zip')).toEqual([
      { name: 'my-project', files: { 'index.ts': 'x', 'lib/y.ts': 'y' }, autostart: true },
    ]);
    expect(parseProjectsZip(zipSync({ [MANIFEST]: strToU8('{}') }))).toEqual([]);
  });

  it('plans conflicts: rename, overwrite and skip', () => {
    const imported = [
      { name: 'a', files: {}, autostart: true },
      { name: 'b', files: {}, autostart: true },
      { name: 'c', files: {}, autostart: true },
      { name: 'new', files: {}, autostart: true },
    ];
    const steps = planImport(imported, ['a', 'a-2', 'b', 'c'], { b: 'overwrite', c: 'skip' });
    expect(steps.map((s) => [s.project.name, s.targetName, s.overwrite])).toEqual([
      ['a', 'a-3', false],
      ['b', 'b', true],
      ['new', 'new', false],
    ]);
  });

  it('sanitizes names', () => {
    expect(sanitizeProjectName('Hello World!.zip')).toBe('hello-world');
    expect(sanitizeProjectName('---')).toBe('project');
    expect(uniqueName('x'.repeat(63), new Set(['x'.repeat(63)]))).toHaveLength(63);
  });
});
