import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import {
  closeProjectDb,
  createProject,
  DB_NAME,
  deleteProject,
  deleteProjectFile,
  getProject,
  listProjects,
  onProjectsChanged,
  PROJECT_TEMPLATE,
  projectFiles,
  readProjectFile,
  renameProject,
  renameProjectFile,
  setAutostart,
  summarize,
  writeProjectFile,
} from './projectDb';

afterEach(async () => {
  await closeProjectDb();
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
});

describe('project store', () => {
  it('creates a project from the template with autostart', async () => {
    const project = await createProject('hello');
    expect(project.files).toEqual({ 'index.ts': PROJECT_TEMPLATE });
    expect(PROJECT_TEMPLATE).toContain("import { handleRequest } from 'denotask'");
    expect(project.autostart).toBe(true);
    expect(summarize(project)).toMatchObject({ name: 'hello', fileCount: 1, entry: 'index.ts' });
    await expect(createProject('hello')).rejects.toMatchObject({ code: 'exists' });
    await expect(createProject('Bad_Name')).rejects.toMatchObject({ code: 'invalidName' });
  });

  it('lists, renames and deletes projects', async () => {
    await createProject('b');
    await createProject('a', { autostart: false });
    expect((await listProjects()).map((p) => p.name)).toEqual(['a', 'b']);
    await expect(renameProject('a', 'b')).rejects.toMatchObject({ code: 'exists' });
    await renameProject('a', 'c');
    expect(await getProject('a')).toBeUndefined();
    expect((await getProject('c'))?.autostart).toBe(false);
    await setAutostart('c', true);
    expect((await getProject('c'))?.autostart).toBe(true);
    await deleteProject('b');
    expect((await listProjects()).map((p) => p.name)).toEqual(['c']);
  });

  it('writes, renames and deletes files and notifies listeners', async () => {
    let changes = 0;
    const off = onProjectsChanged(() => changes++);
    await createProject('p', { files: { 'index.ts': '' } });
    const info = await writeProjectFile('p', 'lib/a.ts', 'export const a = 1;');
    expect(info).toMatchObject({ path: 'lib/a.ts', size: 19 });
    expect(await readProjectFile('p', 'lib/a.ts')).toBe('export const a = 1;');
    await expect(writeProjectFile('p', 'lib/a.ts/x.ts', '')).rejects.toMatchObject({
      code: 'invalidPath',
    });
    await expect(writeProjectFile('p', '../x.ts', '')).rejects.toMatchObject({
      code: 'invalidPath',
    });
    await renameProjectFile('p', 'lib/a.ts', 'lib/b.ts');
    await expect(renameProjectFile('p', 'lib/b.ts', 'index.ts')).rejects.toMatchObject({
      code: 'exists',
    });
    await deleteProjectFile('p', 'index.ts');
    const project = (await getProject('p'))!;
    expect(projectFiles(project).map((f) => f.path)).toEqual(['lib/b.ts']);
    expect(changes).toBe(4);
    off();
  });
});
