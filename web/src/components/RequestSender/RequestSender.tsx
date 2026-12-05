import { DeleteOutlined, PlusOutlined, SendOutlined, UploadOutlined } from '@ant-design/icons';
import {
  App,
  AutoComplete,
  Button,
  Checkbox,
  Empty,
  Input,
  Radio,
  Space,
  Tabs,
  Tag,
  Typography,
  Upload,
} from 'antd';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { adminApi } from '../../api/admin';
import {
  base64ByteLength,
  bytesToBase64,
  formatBytes,
  formatDuration,
  headerValue,
  prettyJson,
  statusColor,
} from '../../lib/body';
import type { SendRequest, SendResponse } from '../../types/admin';
import { ApiErrorAlert } from '../ApiErrorAlert';
import { BodyView, HeadersTable } from '../BodyView';
import { TraceDrawer } from '../LogViewer';
import {
  buildSendRequest,
  loadSenderState,
  methodHasBody,
  METHODS,
  saveSenderState,
  type SenderState,
} from './model';

export interface RequestSenderProps {
  /** Function name (default) or absolute URL when `mode` is `url`. */
  target: string;
  mode?: 'function' | 'url';
  /** localStorage key for the remembered request; defaults to `<mode>:<target>`. */
  storageKey?: string;
  /** Custom transport (e.g. a browser tab); defaults to the admin `/api/send`. */
  send?: (request: SendRequest) => Promise<SendResponse>;
  /** Called when the trace id of a response is clicked; defaults to an internal drawer. */
  onOpenTrace?: (traceId: string) => void;
}

/** Postman-light request editor, executed server-side through the admin server. */
export function RequestSender({
  target,
  mode = 'function',
  storageKey,
  send = adminApi.send,
  onOpenTrace,
}: RequestSenderProps) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const key = storageKey ?? `${mode}:${target}`;
  const [state, setState] = useState<SenderState>(() => loadSenderState(key));
  const [loadedKey, setLoadedKey] = useState(key);
  const [response, setResponse] = useState<SendResponse>();
  const [error, setError] = useState<unknown>();
  const [sending, setSending] = useState(false);
  const [drawerTrace, setDrawerTrace] = useState<string | null>(null);

  // Switch the remembered request when the target changes.
  if (loadedKey !== key) {
    setLoadedKey(key);
    setState(loadSenderState(key));
    setResponse(undefined);
    setError(undefined);
  }

  useEffect(() => saveSenderState(key, state), [key, state]);

  const update = (patch: Partial<SenderState>) => setState((s) => ({ ...s, ...patch }));
  const setHeader = (i: number, patch: Partial<SenderState['headers'][number]>) =>
    setState((s) => ({
      ...s,
      headers: s.headers.map((h, j) => (i === j ? { ...h, ...patch } : h)),
    }));

  const doSend = async () => {
    setSending(true);
    setError(undefined);
    try {
      const req = buildSendRequest(state, mode === 'url' ? { url: target } : { function: target });
      setResponse(await send(req));
    } catch (err) {
      setResponse(undefined);
      setError(err);
    } finally {
      setSending(false);
    }
  };

  const hasBody = methodHasBody(state.method);
  const contentType = headerValue(response?.headers, 'content-type');
  const responseSize = response
    ? response.bodyBase64 !== undefined
      ? base64ByteLength(response.bodyBase64)
      : new TextEncoder().encode(response.body ?? '').length
    : 0;

  return (
    <Space orientation="vertical" size="small" style={{ width: '100%' }}>
      <Space.Compact style={{ width: '100%' }}>
        <AutoComplete
          style={{ width: 120 }}
          value={state.method}
          options={METHODS.map((m) => ({ value: m }))}
          onChange={(v) => update({ method: String(v).toUpperCase() })}
          aria-label={t('sender.method')}
        />
        <Input
          value={state.path}
          onChange={(e) => update({ path: e.target.value })}
          placeholder="/"
          aria-label={t('sender.path')}
          onPressEnter={() => void doSend()}
        />
        <Button
          type="primary"
          icon={<SendOutlined />}
          loading={sending}
          onClick={() => void doSend()}
        >
          {t('sender.send')}
        </Button>
      </Space.Compact>
      <Input
        prefix="?"
        value={state.query}
        onChange={(e) => update({ query: e.target.value })}
        placeholder="a=1&b=2"
        aria-label={t('sender.query')}
      />

      <Tabs
        size="small"
        items={[
          {
            key: 'headers',
            label: `${t('sender.headers')}${state.headers.length ? ` (${state.headers.length})` : ''}`,
            children: (
              <Space orientation="vertical" size={4} style={{ width: '100%' }}>
                {state.headers.map((h, i) => (
                  <Space.Compact key={i} style={{ width: '100%' }}>
                    <Checkbox
                      checked={h.enabled}
                      onChange={(e) => setHeader(i, { enabled: e.target.checked })}
                      style={{ padding: '4px 8px' }}
                    />
                    <Input
                      placeholder={t('sender.headerName')}
                      value={h.key}
                      onChange={(e) => setHeader(i, { key: e.target.value })}
                    />
                    <Input
                      placeholder={t('sender.headerValue')}
                      value={h.value}
                      onChange={(e) => setHeader(i, { value: e.target.value })}
                    />
                    <Button
                      icon={<DeleteOutlined />}
                      aria-label={t('common.delete')}
                      onClick={() => update({ headers: state.headers.filter((_, j) => j !== i) })}
                    />
                  </Space.Compact>
                ))}
                <Button
                  size="small"
                  icon={<PlusOutlined />}
                  onClick={() =>
                    update({ headers: [...state.headers, { key: '', value: '', enabled: true }] })
                  }
                >
                  {t('sender.addHeader')}
                </Button>
              </Space>
            ),
          },
          {
            key: 'body',
            label: t('sender.body'),
            disabled: !hasBody,
            children: (
              <Space orientation="vertical" size={4} style={{ width: '100%' }}>
                <Space wrap>
                  <Radio.Group
                    size="small"
                    optionType="button"
                    value={state.bodyMode}
                    onChange={(e) =>
                      update({ bodyMode: e.target.value as SenderState['bodyMode'] })
                    }
                    options={[
                      { value: 'none', label: t('sender.bodyNone') },
                      { value: 'json', label: 'JSON' },
                      { value: 'text', label: t('sender.bodyText') },
                      { value: 'file', label: t('sender.bodyFile') },
                    ]}
                  />
                  {state.bodyMode === 'json' && (
                    <Button
                      size="small"
                      onClick={() => {
                        const pretty = prettyJson(state.bodyText);
                        if (pretty === undefined) void message.error(t('sender.invalidJson'));
                        else update({ bodyText: pretty });
                      }}
                    >
                      {t('editor.format')}
                    </Button>
                  )}
                </Space>
                {(state.bodyMode === 'json' || state.bodyMode === 'text') && (
                  <Input.TextArea
                    value={state.bodyText}
                    onChange={(e) => update({ bodyText: e.target.value })}
                    autoSize={{ minRows: 4, maxRows: 16 }}
                    style={{ fontFamily: 'monospace', fontSize: 12 }}
                    status={
                      state.bodyMode === 'json' &&
                      state.bodyText.trim() &&
                      prettyJson(state.bodyText) === undefined
                        ? 'warning'
                        : undefined
                    }
                    spellCheck={false}
                  />
                )}
                {state.bodyMode === 'file' && (
                  <Space wrap>
                    <Upload
                      showUploadList={false}
                      beforeUpload={(file) => {
                        void file.arrayBuffer().then((buf) =>
                          update({
                            file: {
                              name: file.name,
                              type: file.type,
                              size: file.size,
                              base64: bytesToBase64(new Uint8Array(buf)),
                            },
                          }),
                        );
                        return false;
                      }}
                    >
                      <Button size="small" icon={<UploadOutlined />}>
                        {t('sender.chooseFile')}
                      </Button>
                    </Upload>
                    {state.file && (
                      <Tag closable onClose={() => update({ file: undefined })}>
                        {state.file.name} ({formatBytes(state.file.size)})
                      </Tag>
                    )}
                  </Space>
                )}
              </Space>
            ),
          },
        ]}
      />

      {error ? <ApiErrorAlert error={error} /> : null}
      {response ? (
        <Space orientation="vertical" size={4} style={{ width: '100%' }}>
          <Space wrap>
            <Tag color={statusColor(response.status)}>
              {response.status} {response.statusText}
            </Tag>
            <Typography.Text type="secondary">
              {formatDuration(response.durationMs)}
            </Typography.Text>
            <Typography.Text type="secondary">{formatBytes(responseSize)}</Typography.Text>
            {response.traceId && (
              <Typography.Link
                onClick={() =>
                  onOpenTrace ? onOpenTrace(response.traceId!) : setDrawerTrace(response.traceId!)
                }
              >
                {t('sender.showTrace')}
              </Typography.Link>
            )}
          </Space>
          <Tabs
            size="small"
            items={[
              {
                key: 'body',
                label: t('sender.responseBody'),
                children: (
                  <BodyView
                    text={response.body}
                    base64={response.bodyBase64}
                    contentType={contentType}
                  />
                ),
              },
              {
                key: 'headers',
                label: `${t('sender.headers')} (${Object.keys(response.headers ?? {}).length})`,
                children: <HeadersTable headers={response.headers} />,
              },
            ]}
          />
        </Space>
      ) : !error ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('sender.noResponse')} />
      ) : null}
      {!onOpenTrace && <TraceDrawer traceId={drawerTrace} onClose={() => setDrawerTrace(null)} />}
    </Space>
  );
}
