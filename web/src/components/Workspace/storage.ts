/** A file as listed by a workspace storage. */
export interface WorkspaceFileInfo {
  path: string;
  size: number;
  mtime: number | string | null;
}

/**
 * Where the files of a workspace live: a server function (admin API) or a browser tab project
 * (IndexedDB). Returned by a hook, so `files` is a TanStack Query result.
 */
export interface WorkspaceStorage {
  /** Monaco model URI prefix ending with `/`, e.g. `file:///functions/hello/`. */
  uriRoot: string;
  files: {
    data: WorkspaceFileInfo[] | undefined;
    error: unknown;
    isLoading: boolean;
    isFetching: boolean;
    refetch: () => unknown;
  };
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<{ mtime?: number | string | null } | undefined>;
  deleteFile(path: string): Promise<void>;
  renameFile(path: string, newPath: string): Promise<void>;
  /** Paths may contain hidden (`.`-prefixed) segments (browser projects; not the admin API). */
  allowHiddenPaths?: boolean;
  /** A write is in progress. */
  saving: boolean;
}
