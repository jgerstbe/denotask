import { useMemo, useState } from 'react';
import { workspaceUriRoot } from '../../components/CodeEditor';
import type { WorkspaceStorage } from '../../components/Workspace';
import { useProjectFiles } from '../../projects/hooks';
import {
  deleteProjectFile,
  readProjectFile,
  renameProjectFile,
  writeProjectFile,
} from '../../projects/projectDb';
import { useTabRuntime } from '../../runtime/tabRuntimeContext';

/**
 * Workspace storage of a browser tab project (IndexedDB). Every change is applied to the running
 * tab right away (re-bundle + worker swap, debounced by the runtime).
 */
export function useProjectStorage(name: string): WorkspaceStorage {
  const query = useProjectFiles(name);
  const runtime = useTabRuntime();
  const [saving, setSaving] = useState(0);

  return useMemo(() => {
    const track = async <T>(op: Promise<T>): Promise<T> => {
      setSaving((n) => n + 1);
      try {
        const result = await op;
        runtime.reload(name);
        return result;
      } finally {
        setSaving((n) => n - 1);
      }
    };
    return {
      uriRoot: workspaceUriRoot('tabs', name),
      allowHiddenPaths: true,
      files: {
        data: query.data ?? undefined,
        error:
          query.error ?? (query.data === null ? new Error(`Project "${name}" not found`) : null),
        isLoading: query.isLoading,
        isFetching: query.isFetching,
        refetch: query.refetch,
      },
      readFile: (path) => readProjectFile(name, path),
      writeFile: (path, content) => track(writeProjectFile(name, path, content)),
      deleteFile: (path) => track(deleteProjectFile(name, path)),
      renameFile: (path, newPath) => track(renameProjectFile(name, path, newPath)),
      saving: saving > 0,
    };
  }, [
    name,
    query.data,
    query.error,
    query.isLoading,
    query.isFetching,
    query.refetch,
    runtime,
    saving,
  ]);
}
