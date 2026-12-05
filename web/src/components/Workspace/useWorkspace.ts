import { useSelector } from '@tanstack/react-store';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { parserFor } from '../../lib/formatParser';

/** Prettier is large: load it on first use. */
const formatCode = async (source: string, path: string) =>
  (await import('../../lib/formatCode')).formatCode(source, path);
import { isScriptFile, isWithin, rebasePath } from '../../lib/paths';
import { editorPrefsStore } from '../../stores/editorPrefsStore';
import type { WorkspaceStorage } from './storage';
import {
  dirtyPaths,
  isDirty,
  renameBuffers,
  renameList,
  withoutPaths,
  type Buffers,
} from './buffers';

export interface SaveResult {
  formatError?: unknown;
}

/**
 * Client state of a code workspace (server function or browser tab project): open tabs, buffers,
 * virtual folders and file actions on top of a `WorkspaceStorage`.
 */
export function useWorkspace(storage: WorkspaceStorage) {
  const { files } = storage;
  const storageRef = useRef(storage);
  useLayoutEffect(() => {
    storageRef.current = storage;
  });
  const formatOnSave = useSelector(editorPrefsStore, (s) => s.formatOnSave);

  const [buffers, setBuffers] = useState<Buffers>({});
  const [tabs, setTabs] = useState<string[]>([]);
  const [active, setActive] = useState<string>();
  const [virtualFolders, setVirtualFolders] = useState<string[]>([]);
  const [loadErrors, setLoadErrors] = useState<Record<string, unknown>>({});
  const loading = useRef(new Set<string>());
  const buffersRef = useRef(buffers);
  useLayoutEffect(() => {
    buffersRef.current = buffers;
  }, [buffers]);

  const fileList = useMemo(() => files.data ?? [], [files.data]);
  const paths = useMemo(() => fileList.map((f) => f.path), [fileList]);

  const load = useCallback(async (path: string, mtime?: number | string | null) => {
    if (loading.current.has(path)) return;
    loading.current.add(path);
    try {
      const content = await storageRef.current.readFile(path);
      setBuffers((prev) => {
        const existing = prev[path];
        // Never overwrite unsaved edits.
        if (existing && isDirty(existing)) return prev;
        return { ...prev, [path]: { saved: content, current: content, mtime } };
      });
      setLoadErrors((prev) => withoutPaths(prev, [path]));
    } catch (err) {
      setLoadErrors((prev) => ({ ...prev, [path]: err }));
    } finally {
      loading.current.delete(path);
    }
  }, []);

  // Load script files eagerly (Monaco models for relative imports), reload externally changed
  // clean buffers and drop clean buffers of files that disappeared.
  useEffect(() => {
    if (!files.data) return;
    const present = new Set(paths);
    for (const f of fileList) {
      const buffer = buffersRef.current[f.path];
      if (!buffer) {
        if (isScriptFile(f.path) || tabs.includes(f.path)) void load(f.path, f.mtime);
      } else if (!isDirty(buffer) && buffer.mtime !== undefined && buffer.mtime !== f.mtime) {
        void load(f.path, f.mtime);
      }
    }
    setBuffers((prev) => {
      const gone = Object.keys(prev).filter((p) => !present.has(p) && !isDirty(prev[p]));
      return gone.length ? withoutPaths(prev, gone) : prev;
    });
    setTabs((prev) => {
      const next = prev.filter((p) => present.has(p) || isDirty(buffersRef.current[p]));
      return next.length === prev.length ? prev : next;
    });
    // tabs intentionally not a dependency: opening a tab loads its file itself.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [files.data, fileList, paths, load]);

  // Keep the active tab valid.
  useEffect(() => {
    if (active && !tabs.includes(active)) setActive(tabs[tabs.length - 1]);
  }, [tabs, active]);

  const openFile = useCallback(
    (path: string) => {
      setTabs((prev) => (prev.includes(path) ? prev : [...prev, path]));
      setActive(path);
      if (!buffersRef.current[path]) {
        void load(path, fileList.find((f) => f.path === path)?.mtime);
      }
    },
    [fileList, load],
  );

  const closeTab = useCallback((path: string, discard = false) => {
    setTabs((prev) => prev.filter((p) => p !== path));
    if (discard) {
      setBuffers((prev) => {
        const b = prev[path];
        return b ? { ...prev, [path]: { ...b, current: b.saved } } : prev;
      });
    }
  }, []);

  const setContent = useCallback((path: string, content: string) => {
    setBuffers((prev) => {
      const b = prev[path];
      if (!b || b.current === content) return prev;
      return { ...prev, [path]: { ...b, current: content } };
    });
  }, []);

  const format = useCallback(
    async (path: string) => {
      const b = buffersRef.current[path];
      if (!b) return;
      const formatted = await formatCode(b.current, path);
      setContent(path, formatted);
    },
    [setContent],
  );

  const save = useCallback(
    async (path: string): Promise<SaveResult> => {
      const b = buffersRef.current[path];
      if (!b) return {};
      const original = b.current;
      let content = original;
      let formatError: unknown;
      if (formatOnSave && parserFor(path)) {
        try {
          content = await formatCode(original, path);
        } catch (err) {
          formatError = err;
        }
      }
      const info = await storageRef.current.writeFile(path, content);
      setBuffers((prev) => {
        const cur = prev[path];
        if (!cur) return prev;
        // Edits typed while saving stay dirty.
        const current = cur.current === original ? content : cur.current;
        return { ...prev, [path]: { saved: content, current, mtime: info?.mtime } };
      });
      return { formatError };
    },
    [formatOnSave],
  );

  const createFile = useCallback(async (path: string, content = '') => {
    const info = await storageRef.current.writeFile(path, content);
    setBuffers((prev) => ({
      ...prev,
      [path]: { saved: content, current: content, mtime: info?.mtime },
    }));
    setVirtualFolders((prev) => prev.filter((f) => !isWithin(path, f)));
    setTabs((prev) => (prev.includes(path) ? prev : [...prev, path]));
    setActive(path);
  }, []);

  const createFolder = useCallback((path: string) => {
    setVirtualFolders((prev) => (prev.includes(path) ? prev : [...prev, path]));
  }, []);

  /** Renames a file or (all files below) a folder. */
  const rename = useCallback(
    async (type: 'file' | 'folder', from: string, to: string) => {
      const moves: Record<string, string> = {};
      if (type === 'file') moves[from] = to;
      else for (const p of paths) if (isWithin(p, from)) moves[p] = rebasePath(p, from, to);
      for (const [oldPath, newPath] of Object.entries(moves)) {
        await storageRef.current.renameFile(oldPath, newPath);
      }
      setBuffers((prev) => renameBuffers(prev, moves));
      setTabs((prev) => renameList(prev, moves));
      setActive((prev) => (prev ? (moves[prev] ?? prev) : prev));
      if (type === 'folder') {
        setVirtualFolders((prev) =>
          prev.map((f) => (isWithin(f, from) ? rebasePath(f, from, to) : f)),
        );
      }
    },
    [paths],
  );

  /** Deletes a file or a folder (all files below it). */
  const remove = useCallback(
    async (type: 'file' | 'folder', path: string) => {
      const targets = type === 'file' ? [path] : paths.filter((p) => isWithin(p, path));
      for (const p of targets) await storageRef.current.deleteFile(p);
      setBuffers((prev) => withoutPaths(prev, targets));
      setTabs((prev) => prev.filter((p) => !targets.includes(p)));
      if (type === 'folder') setVirtualFolders((prev) => prev.filter((f) => !isWithin(f, path)));
    },
    [paths],
  );

  const dirty = useMemo(() => dirtyPaths(buffers), [buffers]);

  return {
    uriRoot: storage.uriRoot,
    allowHiddenPaths: !!storage.allowHiddenPaths,
    files,
    fileList,
    paths,
    buffers,
    tabs,
    active,
    setActive,
    virtualFolders,
    loadErrors,
    dirty,
    openFile,
    closeTab,
    setContent,
    format,
    save,
    saving: storage.saving,
    createFile,
    createFolder,
    rename,
    remove,
    reloadFile: load,
  };
}

export type Workspace = ReturnType<typeof useWorkspace>;
