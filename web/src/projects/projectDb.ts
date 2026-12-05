import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { isValidFunctionName, isWithin, validateFilePath } from '../lib/paths';

/** A browser tab project; its name is the tab name (a lowercase DNS label). */
export interface Project {
  name: string;
  /** Relative path -> file content. */
  files: Record<string, string>;
  /** Relative path -> last change (epoch ms); missing entries fall back to `updatedAt`. */
  fileMtimes?: Record<string, number>;
  createdAt: number;
  updatedAt: number;
  /** Start the tab when the web UI loads. */
  autostart: boolean;
}

export interface ProjectSummary {
  name: string;
  fileCount: number;
  entry: 'index.ts' | 'index.js' | null;
  createdAt: number;
  updatedAt: number;
  autostart: boolean;
}

export interface ProjectFileInfo {
  path: string;
  size: number;
  mtime: number;
}

export const PROJECT_TEMPLATE = `import { handleRequest } from 'denotask';

handleRequest(async (req) => {
  const name = req.url.searchParams.get('name') ?? 'world';
  console.log(\`\${req.method} \${req.url.pathname}\`);
  return {
    status: 200,
    payload: { message: \`Hello \${name} from a browser tab!\` },
  };
});
`;

/** Max size of one file (same limit as server functions). */
export const MAX_FILE_SIZE = 1024 * 1024;

export class ProjectError extends Error {
  readonly code: 'notFound' | 'exists' | 'invalidName' | 'invalidPath' | 'tooLarge';

  constructor(code: ProjectError['code'], message: string) {
    super(message);
    this.name = 'ProjectError';
    this.code = code;
  }
}

/** A tab proxy (see `src/proxy/proxyDb.ts`); stored in the same database. */
export interface StoredProxy {
  name: string;
  target: string;
  autostart: boolean;
  createdAt: number;
  updatedAt: number;
  headers?: Record<string, string>;
  followRedirects?: boolean;
}

interface AppDbSchema extends DBSchema {
  projects: { key: string; value: Project };
  proxies: { key: string; value: StoredProxy };
}

export const DB_NAME = 'denotask';
/** v1: projects; v2: proxies (existing projects are kept). */
const DB_VERSION = 2;

let dbPromise: Promise<IDBPDatabase<AppDbSchema>> | undefined;

/** The shared IndexedDB of the web UI (projects and proxies). */
export function appDb() {
  dbPromise ??= openDB<AppDbSchema>(DB_NAME, DB_VERSION, {
    upgrade(database) {
      // Only creates missing stores, so an upgrade never touches existing data.
      if (!database.objectStoreNames.contains('projects')) {
        database.createObjectStore('projects', { keyPath: 'name' });
      }
      if (!database.objectStoreNames.contains('proxies')) {
        database.createObjectStore('proxies', { keyPath: 'name' });
      }
    },
    // Another window wants a newer version: let it upgrade (the next call opens again).
    blocking() {
      const current = dbPromise;
      dbPromise = undefined;
      void current?.then((d) => d.close());
    },
  });
  return dbPromise;
}

const db = appDb;

/** Closes the connection (tests delete the database in between). */
export async function closeProjectDb(): Promise<void> {
  const current = dbPromise;
  dbPromise = undefined;
  if (current) (await current).close();
}

type Listener = () => void;
const listeners = new Set<Listener>();

/** Called after every write (query invalidation, tab runtime reloads). */
export function onProjectsChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify() {
  for (const listener of listeners) listener();
}

function assertName(name: string) {
  if (!isValidFunctionName(name)) {
    throw new ProjectError('invalidName', `Invalid project name "${name}"`);
  }
}

function assertPath(path: string) {
  const error = validateFilePath(path, { allowHidden: true });
  if (error) throw new ProjectError('invalidPath', `Invalid path "${path}" (${error})`);
}

function assertSize(content: string) {
  if (new TextEncoder().encode(content).length > MAX_FILE_SIZE) {
    throw new ProjectError('tooLarge', 'The file is larger than 1 MB');
  }
}

export function summarize(project: Project): ProjectSummary {
  const paths = Object.keys(project.files);
  return {
    name: project.name,
    fileCount: paths.length,
    entry: paths.includes('index.ts') ? 'index.ts' : paths.includes('index.js') ? 'index.js' : null,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    autostart: project.autostart,
  };
}

export function projectFiles(project: Project): ProjectFileInfo[] {
  const encoder = new TextEncoder();
  return Object.keys(project.files)
    .sort()
    .map((path) => ({
      path,
      size: encoder.encode(project.files[path]!).length,
      mtime: project.fileMtimes?.[path] ?? project.updatedAt,
    }));
}

export async function listProjects(): Promise<Project[]> {
  const all = await (await db()).getAll('projects');
  return all.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getProject(name: string): Promise<Project | undefined> {
  return (await db()).get('projects', name);
}

export async function requireProject(name: string): Promise<Project> {
  const project = await getProject(name);
  if (!project) throw new ProjectError('notFound', `Project "${name}" not found`);
  return project;
}

/** Applies `change` to a project in one transaction and bumps `updatedAt`. */
async function updateProject(
  name: string,
  change: (project: Project, now: number) => Project | void,
): Promise<Project> {
  const tx = (await db()).transaction('projects', 'readwrite');
  const project = await tx.store.get(name);
  if (!project) {
    tx.abort();
    await tx.done.catch(() => {});
    throw new ProjectError('notFound', `Project "${name}" not found`);
  }
  const now = Math.max(Date.now(), project.updatedAt + 1);
  let next: Project;
  try {
    const draft = structuredClone(project);
    next = change(draft, now) ?? draft;
  } catch (err) {
    tx.abort();
    await tx.done.catch(() => {});
    throw err;
  }
  next = { ...next, updatedAt: now };
  await tx.store.put(next);
  await tx.done;
  notify();
  return next;
}

export interface CreateProjectOptions {
  files?: Record<string, string>;
  autostart?: boolean;
  /** Replace an existing project with the same name instead of failing. */
  overwrite?: boolean;
  createdAt?: number;
}

export async function createProject(
  name: string,
  { files, autostart = true, overwrite = false, createdAt }: CreateProjectOptions = {},
): Promise<Project> {
  assertName(name);
  const content = files ?? { 'index.ts': PROJECT_TEMPLATE };
  for (const [path, text] of Object.entries(content)) {
    assertPath(path);
    assertSize(text);
  }
  const now = Date.now();
  const project: Project = {
    name,
    files: content,
    fileMtimes: Object.fromEntries(Object.keys(content).map((p) => [p, now])),
    createdAt: createdAt ?? now,
    updatedAt: now,
    autostart,
  };
  const tx = (await db()).transaction('projects', 'readwrite');
  if (!overwrite && (await tx.store.get(name))) {
    tx.abort();
    await tx.done.catch(() => {});
    throw new ProjectError('exists', `Project "${name}" already exists`);
  }
  await tx.store.put(project);
  await tx.done;
  notify();
  return project;
}

export async function deleteProject(name: string): Promise<void> {
  await (await db()).delete('projects', name);
  notify();
}

export async function renameProject(name: string, newName: string): Promise<Project> {
  assertName(newName);
  if (name === newName) return requireProject(name);
  const tx = (await db()).transaction('projects', 'readwrite');
  const project = await tx.store.get(name);
  const fail = async (error: ProjectError) => {
    tx.abort();
    await tx.done.catch(() => {});
    throw error;
  };
  if (!project) return fail(new ProjectError('notFound', `Project "${name}" not found`));
  if (await tx.store.get(newName)) {
    return fail(new ProjectError('exists', `Project "${newName}" already exists`));
  }
  const renamed = { ...project, name: newName, updatedAt: Date.now() };
  await tx.store.delete(name);
  await tx.store.put(renamed);
  await tx.done;
  notify();
  return renamed;
}

export async function setAutostart(name: string, autostart: boolean): Promise<Project> {
  return updateProject(name, (p) => ({ ...p, autostart }));
}

export async function readProjectFile(name: string, path: string): Promise<string> {
  const project = await requireProject(name);
  const content = project.files[path];
  if (content === undefined) throw new ProjectError('notFound', `File "${path}" not found`);
  return content;
}

export async function writeProjectFile(
  name: string,
  path: string,
  content: string,
): Promise<ProjectFileInfo> {
  assertPath(path);
  assertSize(content);
  const project = await updateProject(name, (p, now) => {
    // A file cannot live below another file, nor replace a folder.
    for (const existing of Object.keys(p.files)) {
      if (existing !== path && (isWithin(path, existing) || isWithin(existing, path))) {
        throw new ProjectError('invalidPath', `"${path}" conflicts with "${existing}"`);
      }
    }
    p.files[path] = content;
    p.fileMtimes = { ...p.fileMtimes, [path]: now };
  });
  return projectFiles(project).find((f) => f.path === path)!;
}

export async function deleteProjectFile(name: string, path: string): Promise<void> {
  await updateProject(name, (p) => {
    if (!(path in p.files)) throw new ProjectError('notFound', `File "${path}" not found`);
    delete p.files[path];
    if (p.fileMtimes) delete p.fileMtimes[path];
  });
}

export async function renameProjectFile(
  name: string,
  path: string,
  newPath: string,
): Promise<void> {
  assertPath(newPath);
  await updateProject(name, (p, now) => {
    const content = p.files[path];
    if (content === undefined) throw new ProjectError('notFound', `File "${path}" not found`);
    if (newPath in p.files) throw new ProjectError('exists', `"${newPath}" already exists`);
    delete p.files[path];
    p.files[newPath] = content;
    const mtimes = { ...p.fileMtimes };
    delete mtimes[path];
    mtimes[newPath] = now;
    p.fileMtimes = mtimes;
  });
}
