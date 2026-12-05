import { ArrowLeftOutlined, CodeOutlined, ExportOutlined, SendOutlined } from '@ant-design/icons';
import { useSelector } from '@tanstack/react-store';
import { Link, useBlocker } from '@tanstack/react-router';
import { App, Button, Space, Splitter, Tag, Tooltip, Typography, theme } from 'antd';
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useTypesDts } from '../../api/hooks';
import { editorPrefsStore, updateEditorPrefs } from '../../stores/editorPrefsStore';
import { ApiErrorAlert, useErrorText } from '../ApiErrorAlert';
import { loadMonacoProject } from '../CodeEditor';
import { LogViewer } from '../LogViewer';
import { RequestSender } from '../RequestSender';
import { isDirty } from './buffers';
import { EditorPanel } from './EditorPanel';
import { FileTreePanel } from './FileTreePanel';
import type { WorkspaceStorage } from './storage';
import { useConfirm } from './useConfirm';
import { useWorkspace } from './useWorkspace';

export interface WorkspaceViewProps {
  storage: WorkspaceStorage;
  /** Function or tab name (title, log filter and request sender target). */
  name: string;
  kind: 'task' | 'tab';
  backTo: '/functions' | '/tabs';
  /** Public URL of the function or tab. */
  url?: string;
  /** Extra tags after the title (e.g. tab status). */
  tags?: ReactNode;
  /** Extra buttons before the panel toggles (e.g. start/stop). */
  actions?: ReactNode;
  /** Shown between header and editor (e.g. runtime errors). */
  banner?: ReactNode;
}

/**
 * Code workspace shared by server functions and browser tabs: file tree, Monaco (denotask
 * types + one model per file for relative imports), format/save (Ctrl/Cmd+S), embedded live logs
 * and request sender. Remount it (React `key`) per workspace.
 */
export function WorkspaceView({
  storage,
  name,
  kind,
  backTo,
  url,
  tags,
  actions,
  banner,
}: WorkspaceViewProps) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const errorText = useErrorText();
  const confirm = useConfirm();
  const ws = useWorkspace(storage);
  const types = useTypesDts();
  const prefs = useSelector(editorPrefsStore);
  const hasEntry = ws.paths.includes('index.ts') || ws.paths.includes('index.js');
  const uriRoot = storage.uriRoot;

  // Open the entry file once the file list is loaded.
  const entryOpened = useRef(false);
  useEffect(() => {
    if (entryOpened.current || !ws.files.data) return;
    entryOpened.current = true;
    const entry = ['index.ts', 'index.js'].find((p) => ws.paths.includes(p));
    if (entry && !ws.tabs.length) ws.openFile(entry);
  }, [ws]);

  // Monaco: denotask types + one model per file for relative imports.
  useEffect(() => {
    if (types.data === undefined) return;
    void loadMonacoProject().then((m) => m.setDenotaskTypes(types.data));
  }, [types.data]);
  useEffect(() => {
    const contents = Object.fromEntries(Object.entries(ws.buffers).map(([p, b]) => [p, b.current]));
    void loadMonacoProject().then((m) => m.syncWorkspaceModels(uriRoot, contents));
  }, [uriRoot, ws.buffers]);
  useEffect(
    () => () => void loadMonacoProject().then((m) => m.disposeWorkspaceModels(uriRoot)),
    [uriRoot],
  );

  const save = async (path: string) => {
    try {
      const { formatError } = await ws.save(path);
      if (formatError)
        void message.warning(t('editor.savedUnformatted', { error: errorText(formatError) }));
      else void message.success(t('editor.saved', { path }));
    } catch (err) {
      void message.error(errorText(err));
    }
  };

  // Ctrl/Cmd+S saves the active file (also outside the editor).
  const saveRef = useRef(save);
  const activeRef = useRef(ws.active);
  const dirtyRef = useRef(ws.dirty);
  useLayoutEffect(() => {
    saveRef.current = save;
    activeRef.current = ws.active;
    dirtyRef.current = ws.dirty;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (activeRef.current) void saveRef.current(activeRef.current);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const closeTab = async (path: string) => {
    if (isDirty(ws.buffers[path])) {
      const ok = await confirm(
        t('editor.discardTitle', { path }),
        t('editor.discardContent'),
        t('editor.discard'),
      );
      if (!ok) return;
      ws.closeTab(path, true);
    } else ws.closeTab(path);
  };

  // Unsaved changes guard (in-app navigation and tab close/reload).
  useBlocker({
    shouldBlockFn: async () => {
      if (!dirtyRef.current.length) return false;
      const ok = await confirm(
        t('editor.leaveTitle'),
        t('editor.leaveContent', { files: dirtyRef.current.join(', ') }),
        t('editor.discard'),
      );
      return !ok;
    },
    enableBeforeUnload: () => dirtyRef.current.length > 0,
  });

  const fullHeight = 'calc(100vh - 64px - 48px)';

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: fullHeight,
        minHeight: 480,
        gap: 8,
      }}
    >
      <Space style={{ justifyContent: 'space-between', width: '100%' }} wrap>
        <Space wrap>
          <Link to={backTo}>
            <Button type="text" icon={<ArrowLeftOutlined />} aria-label={t('common.back')} />
          </Link>
          <Typography.Title level={4} style={{ margin: 0 }}>
            {name}
          </Typography.Title>
          {tags}
          {ws.files.data && !hasEntry && <Tag color="warning">{t('functions.noEntry')}</Tag>}
          {ws.dirty.length > 0 && (
            <Tag color="warning">{t('editor.unsavedCount', { count: ws.dirty.length })}</Tag>
          )}
          {url && (
            <Typography.Text copyable={{ text: url }} type="secondary" style={{ fontSize: 12 }}>
              <a href={url} target="_blank" rel="noreferrer">
                {url} <ExportOutlined />
              </a>
            </Typography.Text>
          )}
        </Space>
        <Space wrap>
          {actions}
          <Tooltip title={t('functions.toggleLogs')}>
            <Button
              icon={<CodeOutlined />}
              type={prefs.showLogs ? 'primary' : 'default'}
              ghost={prefs.showLogs}
              onClick={() => updateEditorPrefs({ showLogs: !prefs.showLogs })}
            >
              {t('nav.logs')}
            </Button>
          </Tooltip>
          <Tooltip title={t('functions.toggleSender')}>
            <Button
              icon={<SendOutlined />}
              type={prefs.showSender ? 'primary' : 'default'}
              ghost={prefs.showSender}
              onClick={() => updateEditorPrefs({ showSender: !prefs.showSender })}
            >
              {t('sender.title')}
            </Button>
          </Tooltip>
        </Space>
      </Space>

      {ws.files.error ? <ApiErrorAlert error={ws.files.error} /> : null}
      {banner}

      <Splitter
        style={{
          flex: 1,
          minHeight: 0,
          border: `1px solid ${token.colorBorderSecondary}`,
          borderRadius: token.borderRadius,
          background: token.colorBgContainer,
        }}
      >
        <Splitter.Panel defaultSize={220} min={140} max="40%" collapsible>
          <FileTreePanel ws={ws} />
        </Splitter.Panel>
        <Splitter.Panel min={300}>
          <Splitter orientation="vertical">
            <Splitter.Panel min={120}>
              <EditorPanel
                ws={ws}
                onSave={(p) => void save(p)}
                onCloseTab={(p) => void closeTab(p)}
              />
            </Splitter.Panel>
            {prefs.showLogs && (
              <Splitter.Panel defaultSize="35%" min={80} collapsible>
                <div style={{ padding: 8, height: '100%', overflow: 'auto' }}>
                  <LogViewer fixedFilter={{ name, kind }} compact />
                </div>
              </Splitter.Panel>
            )}
          </Splitter>
        </Splitter.Panel>
        {prefs.showSender && (
          <Splitter.Panel defaultSize={400} min={280} max="60%" collapsible>
            <div style={{ padding: 8, height: '100%', overflow: 'auto' }}>
              <RequestSender
                target={name}
                storageKey={kind === 'tab' ? `tab:${name}` : undefined}
              />
            </div>
          </Splitter.Panel>
        )}
      </Splitter>
    </div>
  );
}
