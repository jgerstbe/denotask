import { useMemo } from 'react';
import { adminApi } from '../../api/admin';
import { useDeleteFile, useFiles, useRenameFile, useWriteFile } from '../../api/hooks';
import { workspaceUriRoot } from '../../components/CodeEditor';
import type { WorkspaceStorage } from '../../components/Workspace';

/** Workspace storage of a server function (admin file API). */
export function useFunctionStorage(name: string): WorkspaceStorage {
  const files = useFiles(name);
  const writeFile = useWriteFile(name);
  const deleteFile = useDeleteFile(name);
  const renameFile = useRenameFile(name);
  const { mutateAsync: write } = writeFile;
  const { mutateAsync: del } = deleteFile;
  const { mutateAsync: move } = renameFile;
  return useMemo(
    () => ({
      uriRoot: workspaceUriRoot('functions', name),
      files,
      readFile: (path) => adminApi.readFile(name, path),
      writeFile: (path, content) => write({ path, content }),
      deleteFile: (path) => del(path),
      renameFile: async (path, newPath) => {
        await move({ path, newPath });
      },
      saving: writeFile.isPending,
    }),
    [name, files, write, del, move, writeFile.isPending],
  );
}
