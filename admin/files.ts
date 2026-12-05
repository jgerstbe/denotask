import { dirname, join, SEPARATOR } from '@std/path';

/** Function names are single lowercase DNS labels, like tab names in the core. */
export const FUNCTION_NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
export const MAX_FILE_SIZE = 1024 * 1024;
const MAX_PATH_LENGTH = 1024;

export const FUNCTION_TEMPLATE = `import { handleRequest } from 'denotask';

handleRequest(async (req) => ({
  status: 200,
  payload: { message: 'Hello from denotask', method: req.method, path: req.url.pathname },
}));
`;

/** An error that becomes a JSON `{ error }` response with `status`. */
export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export type FunctionInfo = {
  name: string;
  entry: 'index.ts' | 'index.js' | null;
  fileCount: number;
  mtime: number | null;
};

export type FileInfo = { path: string; size: number; mtime: number | null };

export function validateName(name: string): string {
  if (!FUNCTION_NAME.test(name)) {
    throw new HttpError(400, 'Invalid function name, expected a lowercase DNS label.');
  }
  return name;
}

/**
 * Validates a file path relative to a function folder and returns its segments. Rejects absolute
 * paths, `.`/`..`, hidden (dot) segments, backslashes, control characters and empty segments.
 */
export function validatePath(path: string): string[] {
  const invalid = (reason: string) => new HttpError(400, `Invalid file path: ${reason}.`);
  if (!path) throw invalid('empty');
  if (path.length > MAX_PATH_LENGTH) throw invalid('too long');
  // deno-lint-ignore no-control-regex
  if (/[\\\x00-\x1f\x7f]/.test(path)) throw invalid('backslashes and control characters');
  if (path.startsWith('/')) throw invalid('absolute paths are not allowed');
  const segments = path.split('/');
  for (const segment of segments) {
    if (!segment) throw invalid('empty segment');
    if (segment.startsWith('.')) throw invalid('"." and ".." and hidden files are not allowed');
    if (segment.length > 255) throw invalid('segment too long');
  }
  return segments;
}

/** File and function operations, confined to `root` (`LOCAL_TASK_DIR`). */
export class FunctionStore {
  constructor(readonly root: string) {}

  /**
   * The real path of `root`, created when missing (also if it was removed while running). A root
   * that cannot be created or read is a `500` with a clear message instead of a crash.
   */
  async #realRoot(): Promise<string> {
    try {
      await Deno.mkdir(this.root, { recursive: true });
      return await Deno.realPath(this.root);
    } catch (error) {
      console.error(`[ADMIN] functions folder ${this.root} is not usable:`, error);
      throw new HttpError(500, 'The functions folder (LOCAL_TASK_DIR) is not available.');
    }
  }

  async listFunctions(): Promise<FunctionInfo[]> {
    await this.#realRoot();
    const result: FunctionInfo[] = [];
    for await (const entry of Deno.readDir(this.root)) {
      if (!entry.isDirectory || !FUNCTION_NAME.test(entry.name)) continue;
      const dir = join(this.root, entry.name);
      const files = await walk(dir);
      const dirStat = await Deno.stat(dir);
      result.push({
        name: entry.name,
        entry: await findEntry(dir),
        fileCount: files.length,
        mtime: Math.max(dirStat.mtime?.getTime() ?? 0, ...files.map((f) => f.mtime ?? 0)) ||
          null,
      });
    }
    return result.sort((a, b) => a.name.localeCompare(b.name));
  }

  async createFunction(name: string) {
    await this.#realRoot();
    const dir = await this.#functionDir(name, false);
    if (await exists(dir)) throw new HttpError(409, `Function "${name}" already exists.`);
    await Deno.mkdir(dir);
    await Deno.writeTextFile(join(dir, 'index.ts'), FUNCTION_TEMPLATE);
  }

  async deleteFunction(name: string) {
    // A symlinked function folder only loses the link.
    await Deno.remove(await this.#functionDir(name), { recursive: true });
  }

  async listFiles(name: string): Promise<FileInfo[]> {
    const files = await walk(await this.#functionDir(name));
    return files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  }

  async readFile(name: string, path: string): Promise<string> {
    const file = await this.#filePath(name, path);
    const stat = await statOrNull(file);
    if (!stat?.isFile) throw new HttpError(404, 'File not found.');
    if (stat.size > MAX_FILE_SIZE) throw new HttpError(413, 'File is larger than 1 MB.');
    return await Deno.readTextFile(file);
  }

  async writeFile(name: string, path: string, content: Uint8Array): Promise<FileInfo> {
    if (content.length > MAX_FILE_SIZE) throw new HttpError(413, 'File is larger than 1 MB.');
    const file = await this.#filePath(name, path);
    if ((await statOrNull(file))?.isDirectory) {
      throw new HttpError(409, 'A folder with this path exists.');
    }
    await this.#mkdirParents(file);
    await Deno.writeFile(file, content);
    const stat = await Deno.stat(file);
    return { path, size: stat.size, mtime: stat.mtime?.getTime() ?? null };
  }

  async deleteFile(name: string, path: string) {
    const dir = await this.#functionDir(name);
    const file = await this.#filePath(name, path);
    const stat = await Deno.lstat(file).catch(() => null);
    if (!stat?.isFile && !stat?.isSymlink) throw new HttpError(404, 'File not found.');
    await Deno.remove(file);
    await removeEmptyParents(dir, file);
  }

  async renameFile(name: string, path: string, newPath: string) {
    const dir = await this.#functionDir(name);
    const from = await this.#filePath(name, path);
    const to = await this.#filePath(name, newPath);
    if (!(await statOrNull(from))?.isFile) throw new HttpError(404, 'File not found.');
    if (await exists(to)) throw new HttpError(409, `"${newPath}" already exists.`);
    await this.#mkdirParents(to);
    await Deno.rename(from, to);
    await removeEmptyParents(dir, from);
  }

  /** The function folder; with `mustExist` a missing one is a `404`. */
  async #functionDir(name: string, mustExist = true) {
    const dir = join(this.root, validateName(name));
    if (mustExist) {
      if (!(await statOrNull(dir))?.isDirectory) {
        throw new HttpError(404, `Function "${name}" not found.`);
      }
      await this.#assertInside(dir);
    }
    return dir;
  }

  async #filePath(name: string, path: string) {
    const dir = await this.#functionDir(name);
    const file = join(dir, ...validatePath(path));
    await this.#assertInside(file);
    return file;
  }

  /** Symlinks may not lead out of `root`: checks the real path of `path` or its nearest ancestor. */
  async #assertInside(path: string) {
    const realRoot = await this.#realRoot();
    let current = path;
    while (true) {
      try {
        const real = await Deno.realPath(current);
        if (real !== realRoot && !real.startsWith(realRoot + SEPARATOR)) {
          throw new HttpError(403, 'Path leads outside of the functions folder.');
        }
        return;
      } catch (error) {
        if (!(error instanceof Deno.errors.NotFound)) throw error;
        const parent = dirname(current);
        if (parent === current) throw error;
        current = parent;
      }
    }
  }

  async #mkdirParents(file: string) {
    try {
      await Deno.mkdir(dirname(file), { recursive: true });
    } catch (error) {
      if (
        error instanceof Deno.errors.AlreadyExists || error instanceof Deno.errors.NotADirectory
      ) {
        throw new HttpError(409, 'A parent of this path is a file.');
      }
      throw error;
    }
  }
}

/** Regular files below `dir` (recursive), skipping hidden entries and symlinks. */
async function walk(dir: string, prefix = ''): Promise<FileInfo[]> {
  const result: FileInfo[] = [];
  for await (const entry of Deno.readDir(dir)) {
    if (entry.name.startsWith('.') || entry.isSymlink) continue;
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory) {
      result.push(...await walk(join(dir, entry.name), path));
    } else if (entry.isFile) {
      const stat = await Deno.stat(join(dir, entry.name));
      result.push({ path, size: stat.size, mtime: stat.mtime?.getTime() ?? null });
    }
  }
  return result;
}

async function findEntry(dir: string): Promise<FunctionInfo['entry']> {
  for (const entry of ['index.ts', 'index.js'] as const) {
    if ((await statOrNull(join(dir, entry)))?.isFile) return entry;
  }
  return null;
}

/** Removes the now empty folders between `file` and `dir` (exclusive). */
async function removeEmptyParents(dir: string, file: string) {
  for (
    let parent = dirname(file);
    parent !== dir && parent.startsWith(dir);
    parent = dirname(parent)
  ) {
    try {
      await Deno.remove(parent); // fails on non-empty folders
    } catch {
      return;
    }
  }
}

async function statOrNull(path: string) {
  try {
    return await Deno.stat(path);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound || error instanceof Deno.errors.NotADirectory) {
      return null;
    }
    throw error;
  }
}

async function exists(path: string) {
  try {
    await Deno.lstat(path);
    return true;
  } catch {
    return false;
  }
}
