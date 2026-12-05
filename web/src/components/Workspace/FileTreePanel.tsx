import {
  DeleteOutlined,
  EditOutlined,
  FileAddOutlined,
  FolderAddOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { App, Button, Dropdown, Space, Tooltip, Tree, Typography, theme } from 'antd';
import type { MenuProps } from 'antd';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useErrorText } from '../ApiErrorAlert';
import { dirname, isWithin, joinPath } from '../../lib/paths';
import { isDirty } from './buffers';
import {
  allFolders,
  buildFileTree,
  fileKey,
  folderKey,
  parseNodeKey,
  type FileTreeNode,
} from './fileTree';
import { PathModal } from './PathModal';
import type { Workspace } from './useWorkspace';

type Dialog =
  | { mode: 'newFile' | 'newFolder'; dir: string }
  | { mode: 'rename'; type: 'file' | 'folder'; path: string };

/** File tree of a function with create/rename/delete actions (toolbar and context menu). */
export function FileTreePanel({ ws }: { ws: Workspace }) {
  const { t } = useTranslation();
  const { modal, message } = App.useApp();
  const errorText = useErrorText();
  const { token } = theme.useToken();
  const [selected, setSelected] = useState<string>();
  const [expanded, setExpanded] = useState<string[]>([]);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [initialExpandDone, setInitialExpandDone] = useState(false);

  const tree = useMemo(
    () => buildFileTree(ws.paths, ws.virtualFolders),
    [ws.paths, ws.virtualFolders],
  );
  const folders = useMemo(
    () => allFolders(ws.paths, ws.virtualFolders),
    [ws.paths, ws.virtualFolders],
  );
  const fileSet = useMemo(() => new Set(ws.paths), [ws.paths]);

  // Expand everything once loaded; afterwards expand the parents of the active file.
  if (!initialExpandDone && ws.files.data) {
    setInitialExpandDone(true);
    setExpanded(folders.map(folderKey));
  }
  const [prevActive, setPrevActive] = useState<string>();
  if (ws.active !== prevActive) {
    setPrevActive(ws.active);
    if (ws.active) {
      const parents: string[] = [];
      for (let dir = dirname(ws.active); dir; dir = dirname(dir)) parents.push(folderKey(dir));
      const missing = parents.filter((k) => !expanded.includes(k));
      if (missing.length) setExpanded([...expanded, ...missing]);
      setSelected(fileKey(ws.active));
    }
  }

  const selectedNode = selected ? parseNodeKey(selected) : undefined;
  const currentDir = selectedNode
    ? selectedNode.type === 'folder'
      ? selectedNode.path
      : dirname(selectedNode.path)
    : '';

  const confirmDelete = (type: 'file' | 'folder', path: string) => {
    const count = type === 'folder' ? ws.paths.filter((p) => isWithin(p, path)).length : 1;
    modal.confirm({
      title: t(type === 'file' ? 'files.deleteFileConfirm' : 'files.deleteFolderConfirm', {
        path,
        count,
      }),
      okText: t('common.delete'),
      okButtonProps: { danger: true },
      cancelText: t('common.cancel'),
      onOk: async () => {
        try {
          await ws.remove(type, path);
          setSelected(undefined);
        } catch (err) {
          void message.error(errorText(err));
        }
      },
    });
  };

  const menuFor = (node: FileTreeNode): MenuProps['items'] => {
    const type = node.isLeaf ? 'file' : 'folder';
    const dir = node.isLeaf ? dirname(node.path) : node.path;
    return [
      {
        key: 'newFile',
        icon: <FileAddOutlined />,
        label: t('files.newFile'),
        onClick: () => setDialog({ mode: 'newFile', dir }),
      },
      {
        key: 'newFolder',
        icon: <FolderAddOutlined />,
        label: t('files.newFolder'),
        onClick: () => setDialog({ mode: 'newFolder', dir }),
      },
      { type: 'divider' },
      {
        key: 'rename',
        icon: <EditOutlined />,
        label: t('files.rename'),
        onClick: () => setDialog({ mode: 'rename', type, path: node.path }),
      },
      {
        key: 'delete',
        icon: <DeleteOutlined />,
        danger: true,
        label: t('common.delete'),
        onClick: () => confirmDelete(type, node.path),
      },
    ];
  };

  const conflict = (path: string): string | undefined => {
    if (fileSet.has(path)) return t('files.exists');
    if (folders.includes(path)) return t('files.folderExists');
    // A file cannot be created below an existing file.
    for (let dir = dirname(path); dir; dir = dirname(dir))
      if (fileSet.has(dir)) return t('files.parentIsFile');
    return undefined;
  };

  const submitDialog = async (path: string) => {
    if (!dialog) return;
    try {
      if (dialog.mode === 'rename') {
        await ws.rename(dialog.type, dialog.path, path);
        setSelected(dialog.type === 'file' ? fileKey(path) : folderKey(path));
      } else if (dialog.mode === 'newFile') {
        await ws.createFile(path);
      } else {
        ws.createFolder(path);
        setExpanded((prev) => [...new Set([...prev, ...allFolders([], [path]).map(folderKey)])]);
      }
      setDialog(null);
    } catch (err) {
      throw new Error(errorText(err), { cause: err });
    }
  };

  const titleRender = (node: FileTreeNode) => {
    const dirty = node.isLeaf && isDirty(ws.buffers[node.path]);
    return (
      <Dropdown trigger={['contextMenu']} menu={{ items: menuFor(node) }}>
        <span style={{ userSelect: 'none' }}>
          {node.title}
          {dirty && <span style={{ color: token.colorWarning, marginLeft: 4 }}>●</span>}
        </span>
      </Dropdown>
    );
  };

  const dialogTitle =
    dialog?.mode === 'newFile'
      ? t('files.newFile')
      : dialog?.mode === 'newFolder'
        ? t('files.newFolder')
        : t('files.rename');
  const dialogInitial =
    dialog?.mode === 'rename'
      ? dialog.path
      : dialog
        ? joinPath(dialog.dir, dialog.mode === 'newFile' ? 'new.ts' : 'folder')
        : '';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <Space
        size={2}
        style={{ padding: 4, borderBottom: `1px solid ${token.colorBorderSecondary}` }}
        wrap
      >
        <Tooltip title={t('files.newFile')}>
          <Button
            size="small"
            type="text"
            icon={<FileAddOutlined />}
            onClick={() => setDialog({ mode: 'newFile', dir: currentDir })}
          />
        </Tooltip>
        <Tooltip title={t('files.newFolder')}>
          <Button
            size="small"
            type="text"
            icon={<FolderAddOutlined />}
            onClick={() => setDialog({ mode: 'newFolder', dir: currentDir })}
          />
        </Tooltip>
        <Tooltip title={t('files.rename')}>
          <Button
            size="small"
            type="text"
            icon={<EditOutlined />}
            disabled={!selectedNode}
            onClick={() =>
              selectedNode &&
              setDialog({ mode: 'rename', type: selectedNode.type, path: selectedNode.path })
            }
          />
        </Tooltip>
        <Tooltip title={t('common.delete')}>
          <Button
            size="small"
            type="text"
            danger
            icon={<DeleteOutlined />}
            disabled={!selectedNode}
            onClick={() => selectedNode && confirmDelete(selectedNode.type, selectedNode.path)}
          />
        </Tooltip>
        <Tooltip title={t('common.refresh')}>
          <Button
            size="small"
            type="text"
            icon={<ReloadOutlined />}
            loading={ws.files.isFetching}
            onClick={() => void ws.files.refetch()}
          />
        </Tooltip>
      </Space>
      <div style={{ flex: 1, overflow: 'auto', padding: 4 }}>
        {tree.length ? (
          <Tree.DirectoryTree<FileTreeNode>
            treeData={tree}
            expandAction="doubleClick"
            expandedKeys={expanded}
            onExpand={(keys) => setExpanded(keys as string[])}
            selectedKeys={selected ? [selected] : []}
            onSelect={(keys, info) => {
              const key = keys[0] as string | undefined;
              setSelected(key);
              if (info.node.isLeaf) ws.openFile(info.node.path);
            }}
            titleRender={titleRender}
          />
        ) : (
          <Typography.Text type="secondary" style={{ padding: 8, display: 'block' }}>
            {ws.files.isLoading ? t('common.loading') : t('files.empty')}
          </Typography.Text>
        )}
      </div>
      <PathModal
        open={dialog !== null}
        title={dialogTitle}
        initial={dialogInitial}
        allowHidden={ws.allowHiddenPaths}
        conflict={(path) => {
          if (dialog?.mode === 'rename') {
            if (path === dialog.path) return t('files.samePath');
            if (dialog.type === 'folder' && isWithin(path, dialog.path))
              return t('files.intoItself');
          }
          return conflict(path);
        }}
        onSubmit={submitDialog}
        onCancel={() => setDialog(null)}
      />
    </div>
  );
}
