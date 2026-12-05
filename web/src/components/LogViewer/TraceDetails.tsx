import { Descriptions, Empty, Space, Tabs, Tag, Typography, theme } from 'antd';
import { useTranslation } from 'react-i18next';
import { formatBytes, formatDuration, headerValue, statusColor } from '../../lib/body';
import type { ConsoleLine, TraceEntry } from '../../logs/logStore';
import type { ConsoleLevel } from '../../types/wire';
import { BodyView, HeadersTable } from '../BodyView';
import { formatTime } from './format';

export function ConsoleLines({ lines }: { lines: ConsoleLine[] }) {
  const { token } = theme.useToken();
  const { t } = useTranslation();
  const color: Record<ConsoleLevel, string> = {
    log: token.colorText,
    info: token.colorInfo,
    warn: token.colorWarning,
    error: token.colorError,
    debug: token.colorTextTertiary,
  };
  if (!lines.length) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('logs.noConsole')} />;
  }
  return (
    <div
      style={{
        fontFamily: 'monospace',
        fontSize: 12,
        maxHeight: 360,
        overflow: 'auto',
        background: token.colorFillTertiary,
        borderRadius: token.borderRadius,
        padding: 8,
      }}
    >
      {lines.map((line, i) => (
        <div
          key={i}
          style={{ color: color[line.level], whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}
        >
          <span style={{ color: token.colorTextTertiary }}>{formatTime(line.ts)} </span>
          <span style={{ textTransform: 'uppercase', fontWeight: 600 }}>
            {line.level.padEnd(5)}
          </span>{' '}
          {line.args.join(' ')}
        </div>
      ))}
    </div>
  );
}

/** Request / response / console details of one trace. */
export function TraceDetails({ trace }: { trace: TraceEntry }) {
  const { t } = useTranslation();
  const { request, response } = trace;

  if (trace.standalone) return <ConsoleLines lines={trace.console} />;

  const requestBodyIsJson =
    request && request.body !== undefined && typeof request.body !== 'string';
  return (
    <Tabs
      size="small"
      defaultActiveKey={
        response && response.status >= 400 && trace.console.length ? 'console' : 'request'
      }
      items={[
        {
          key: 'request',
          label: t('logs.request'),
          children: request ? (
            <Space orientation="vertical" style={{ width: '100%' }}>
              <Descriptions size="small" column={1}>
                <Descriptions.Item label="URL">
                  <Typography.Text code copyable>
                    {request.method} {request.url}
                  </Typography.Text>
                </Descriptions.Item>
                <Descriptions.Item label={t('logs.size')}>
                  {formatBytes(request.size)}
                </Descriptions.Item>
              </Descriptions>
              <Typography.Text strong>{t('logs.headers')}</Typography.Text>
              <HeadersTable headers={request.headers} />
              <Typography.Text strong>{t('logs.body')}</Typography.Text>
              <BodyView
                json={requestBodyIsJson ? request.body : undefined}
                text={typeof request.body === 'string' ? request.body : undefined}
                base64={request.bodyBase64}
                contentType={headerValue(request.headers, 'content-type')}
                truncated={request.truncated}
              />
            </Space>
          ) : (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('logs.noRequest')} />
          ),
        },
        {
          key: 'response',
          label: t('logs.response'),
          children: response ? (
            <Space orientation="vertical" style={{ width: '100%' }}>
              <Space wrap>
                <Tag color={statusColor(response.status)}>{response.status}</Tag>
                <Typography.Text type="secondary">
                  {formatDuration(response.durationMs)}
                </Typography.Text>
                <Typography.Text type="secondary">{formatBytes(response.size)}</Typography.Text>
              </Space>
              <Typography.Text strong>{t('logs.headers')}</Typography.Text>
              <HeadersTable headers={response.headers} />
              <Typography.Text strong>{t('logs.payload')}</Typography.Text>
              <BodyView
                text={response.encoding === 'base64' ? undefined : response.payload}
                base64={response.encoding === 'base64' ? response.payload : undefined}
                contentType={headerValue(response.headers, 'content-type')}
                truncated={response.truncated}
              />
            </Space>
          ) : (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('logs.pending')} />
          ),
        },
        {
          key: 'console',
          label: `${t('logs.console')} (${trace.console.length})`,
          children: <ConsoleLines lines={trace.console} />,
        },
      ]}
    />
  );
}
