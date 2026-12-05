import { FormatPainterOutlined, SaveOutlined } from '@ant-design/icons';
import { useSelector } from '@tanstack/react-store';
import { App, Button, Checkbox, Empty, Space, Spin, Tabs, Tooltip, theme } from 'antd';
import { Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiErrorAlert, useErrorText } from '../ApiErrorAlert';
import { CodeEditor } from '../CodeEditor';
import { parserFor } from '../../lib/formatParser';
import { basename, languageForPath } from '../../lib/paths';
import { editorPrefsStore, updateEditorPrefs } from '../../stores/editorPrefsStore';
import { isDirty } from './buffers';
import type { Workspace } from './useWorkspace';

export interface EditorPanelProps {
  ws: Workspace;
  onSave: (path: string) => void;
  onCloseTab: (path: string) => void;
}

/** Tabs of open files + Monaco editor of the active file. */
export function EditorPanel({ ws, onSave, onCloseTab }: EditorPanelProps) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const errorText = useErrorText();
  const { token } = theme.useToken();
  const formatOnSave = useSelector(editorPrefsStore, (s) => s.formatOnSave);
  const active = ws.active;
  const buffer = active ? ws.buffers[active] : undefined;
  const canFormat = !!active && !!parserFor(active);

  const format = async () => {
    if (!active) return;
    try {
      await ws.format(active);
    } catch (err) {
      void message.error(t('editor.formatFailed', { error: errorText(err) }));
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <Tabs
        type="editable-card"
        hideAdd
        size="small"
        activeKey={active}
        onChange={ws.setActive}
        onEdit={(key, action) => action === 'remove' && onCloseTab(key as string)}
        tabBarStyle={{ margin: 0, paddingInline: 4 }}
        tabBarExtraContent={
          <Space size={4} style={{ paddingInline: 8 }}>
            <Checkbox
              checked={formatOnSave}
              onChange={(e) => updateEditorPrefs({ formatOnSave: e.target.checked })}
            >
              {t('editor.formatOnSave')}
            </Checkbox>
            <Tooltip title={canFormat ? undefined : t('editor.formatUnsupported')}>
              <Button
                size="small"
                icon={<FormatPainterOutlined />}
                disabled={!canFormat || !buffer}
                onClick={() => void format()}
              >
                {t('editor.format')}
              </Button>
            </Tooltip>
            <Tooltip title={t('editor.saveShortcut')}>
              <Button
                size="small"
                type="primary"
                icon={<SaveOutlined />}
                disabled={!active || !isDirty(buffer)}
                loading={ws.saving}
                onClick={() => active && onSave(active)}
              >
                {t('common.save')}
              </Button>
            </Tooltip>
          </Space>
        }
        items={ws.tabs.map((path) => ({
          key: path,
          label: (
            <Tooltip title={path} mouseEnterDelay={0.6}>
              <span>
                {basename(path)}
                {isDirty(ws.buffers[path]) && (
                  <span
                    style={{ color: token.colorWarning, marginLeft: 4 }}
                    aria-label={t('editor.unsaved')}
                  >
                    ●
                  </span>
                )}
              </span>
            </Tooltip>
          ),
        }))}
      />
      <div style={{ flex: 1, minHeight: 0, borderTop: `1px solid ${token.colorBorderSecondary}` }}>
        {!active ? (
          <Empty style={{ marginTop: 48 }} description={t('editor.noFileOpen')} />
        ) : ws.loadErrors[active] ? (
          <ApiErrorAlert error={ws.loadErrors[active]} style={{ margin: 16 }} />
        ) : !buffer ? (
          <Spin style={{ display: 'block', marginTop: 48 }} />
        ) : (
          <Suspense fallback={<Spin style={{ display: 'block', marginTop: 48 }} />}>
            <CodeEditor
              path={`${ws.uriRoot}${active}`}
              language={languageForPath(active)}
              value={buffer.current}
              onChange={(v) => ws.setContent(active, v)}
              keepCurrentModel
            />
          </Suspense>
        )}
      </div>
    </div>
  );
}
