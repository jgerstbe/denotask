import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { closeProjectDb, DB_NAME, getProject, listProjects } from '../projects/projectDb';
import {
  createProxy,
  deleteProxy,
  getProxy,
  listProxies,
  normalizeTarget,
  onProxiesChanged,
  setProxyAutostart,
  updateProxy,
} from './proxyDb';

afterEach(async () => {
  await closeProjectDb();
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
});

describe('normalizeTarget', () => {
  it('accepts http(s) base URLs and strips trailing slashes', () => {
    expect(normalizeTarget(' http://localhost:3000/ ')).toBe('http://localhost:3000');
    expect(normalizeTarget('https://example.com/base//')).toBe('https://example.com/base');
    expect(normalizeTarget('ftp://x')).toBeNull();
    expect(normalizeTarget('localhost:3000')).toBeNull();
    expect(normalizeTarget('http://u:p@x')).toBeNull();
    expect(normalizeTarget('http://x/?a=1')).toBeNull();
    expect(normalizeTarget('nope')).toBeNull();
  });
});

describe('proxy store', () => {
  it('creates, lists, updates, renames and deletes proxies', async () => {
    let changes = 0;
    const off = onProxiesChanged(() => changes++);
    const created = await createProxy({ name: 'app', target: 'http://localhost:3000/' });
    expect(created).toMatchObject({
      name: 'app',
      target: 'http://localhost:3000',
      autostart: true,
      followRedirects: true,
    });
    expect(created.headers).toBeUndefined();
    await expect(createProxy({ name: 'app', target: 'http://x' })).rejects.toMatchObject({
      code: 'exists',
    });
    await expect(createProxy({ name: 'Bad', target: 'http://x' })).rejects.toMatchObject({
      code: 'invalidName',
    });
    await expect(createProxy({ name: 'b', target: 'x' })).rejects.toMatchObject({
      code: 'invalidTarget',
    });
    await expect(
      createProxy({ name: 'b', target: 'http://x', headers: { 'bad header': '1' } }),
    ).rejects.toMatchObject({ code: 'invalidHeader' });

    const updated = await updateProxy('app', {
      name: 'app',
      target: 'http://localhost:4000',
      headers: { 'X-Api-Key': 'k', '': 'ignored' },
      followRedirects: false,
    });
    expect(updated).toMatchObject({
      target: 'http://localhost:4000',
      headers: { 'x-api-key': 'k' },
      followRedirects: false,
      autostart: true,
      createdAt: created.createdAt,
    });
    expect(updated.updatedAt).toBeGreaterThan(created.updatedAt);

    await createProxy({ name: 'other', target: 'http://x', autostart: false });
    await expect(updateProxy('app', { name: 'other', target: 'http://x' })).rejects.toMatchObject({
      code: 'exists',
    });
    const renamed = await updateProxy('app', { ...updated, name: 'renamed' });
    expect(renamed.name).toBe('renamed');
    expect(await getProxy('app')).toBeUndefined();
    expect((await listProxies()).map((p) => p.name)).toEqual(['other', 'renamed']);

    expect((await setProxyAutostart('other', true)).autostart).toBe(true);
    await expect(
      updateProxy('missing', { name: 'missing', target: 'http://x' }),
    ).rejects.toMatchObject({ code: 'notFound' });
    await deleteProxy('other');
    expect((await listProxies()).map((p) => p.name)).toEqual(['renamed']);
    expect(changes).toBeGreaterThan(4);
    off();
  });

  it('upgrades a version 1 database without losing projects', async () => {
    const v1 = await openDB(DB_NAME, 1, {
      upgrade(db) {
        db.createObjectStore('projects', { keyPath: 'name' });
      },
    });
    await v1.put('projects', {
      name: 'kept',
      files: { 'index.ts': 'x' },
      createdAt: 1,
      updatedAt: 1,
      autostart: false,
    });
    v1.close();
    await createProxy({ name: 'p', target: 'http://localhost:3000' });
    expect((await getProject('kept'))?.files).toEqual({ 'index.ts': 'x' });
    expect((await listProjects()).map((p) => p.name)).toEqual(['kept']);
    expect((await listProxies()).map((p) => p.name)).toEqual(['p']);
  });
});
