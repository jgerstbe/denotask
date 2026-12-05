/** Editor buffers of a function's files (pure helpers, unit tested). */

export interface FileBuffer {
  /** Content as last loaded from / saved to the server. */
  saved: string;
  /** Content in the editor. */
  current: string;
  /** Server mtime when loaded/saved (detects external changes). */
  mtime?: number | string | null;
}

export type Buffers = Record<string, FileBuffer>;

export const isDirty = (b: FileBuffer | undefined) => !!b && b.saved !== b.current;

export function dirtyPaths(buffers: Buffers): string[] {
  return Object.keys(buffers).filter((p) => isDirty(buffers[p]));
}

/** Moves buffers (and keeps dirty state) according to a rename map old -> new. */
export function renameBuffers(buffers: Buffers, moves: Record<string, string>): Buffers {
  const out: Buffers = {};
  for (const [path, buffer] of Object.entries(buffers)) out[moves[path] ?? path] = buffer;
  return out;
}

export function renameList(list: string[], moves: Record<string, string>): string[] {
  return list.map((p) => moves[p] ?? p);
}

export function withoutPaths<T>(record: Record<string, T>, paths: string[]): Record<string, T> {
  const drop = new Set(paths);
  return Object.fromEntries(Object.entries(record).filter(([p]) => !drop.has(p)));
}
