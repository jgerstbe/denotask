import { basename, dirname } from '../../lib/paths';

export interface FileTreeNode {
  /** `f:<path>` for files, `d:<path>` for folders. */
  key: string;
  title: string;
  path: string;
  isLeaf: boolean;
  children?: FileTreeNode[];
}

export const fileKey = (path: string) => `f:${path}`;
export const folderKey = (path: string) => `d:${path}`;

export function parseNodeKey(key: string): { type: 'file' | 'folder'; path: string } {
  return { type: key.startsWith('d:') ? 'folder' : 'file', path: key.slice(2) };
}

function sortNodes(nodes: FileTreeNode[]): FileTreeNode[] {
  nodes.sort((a, b) =>
    a.isLeaf === b.isLeaf ? a.title.localeCompare(b.title) : a.isLeaf ? 1 : -1,
  );
  for (const n of nodes) if (n.children) sortNodes(n.children);
  return nodes;
}

/**
 * Builds a folder tree (folders first, then files, alphabetically) from flat file paths.
 * `extraFolders` adds (still empty) folders that only exist client-side.
 */
export function buildFileTree(files: string[], extraFolders: string[] = []): FileTreeNode[] {
  const root: FileTreeNode[] = [];
  const folders = new Map<string, FileTreeNode>();

  const ensureFolder = (path: string): FileTreeNode[] => {
    if (!path) return root;
    const existing = folders.get(path);
    if (existing) return existing.children!;
    const node: FileTreeNode = {
      key: folderKey(path),
      title: basename(path),
      path,
      isLeaf: false,
      children: [],
    };
    folders.set(path, node);
    ensureFolder(dirname(path)).push(node);
    return node.children!;
  };

  for (const folder of extraFolders) ensureFolder(folder);
  for (const file of files) {
    ensureFolder(dirname(file)).push({
      key: fileKey(file),
      title: basename(file),
      path: file,
      isLeaf: true,
    });
  }
  return sortNodes(root);
}

/** All folder paths implied by a list of files (for "expand all"). */
export function allFolders(files: string[], extraFolders: string[] = []): string[] {
  const set = new Set<string>();
  for (const p of [...files.map(dirname), ...extraFolders]) {
    let dir = p;
    while (dir) {
      set.add(dir);
      dir = dirname(dir);
    }
  }
  return [...set].sort();
}
