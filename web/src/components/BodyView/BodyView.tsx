import { Empty, Image, Space, Tag, Typography, theme } from 'antd';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { classifyBody, formatBytes, type BodyInput } from '../../lib/body';

const preStyle = {
  margin: 0,
  padding: 8,
  maxHeight: 360,
  overflow: 'auto',
  fontSize: 12,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-all',
} as const;

/** Renders a body as pretty JSON, text, image preview or hex dump. */
export function BodyView({
  truncated,
  text,
  json,
  base64,
  contentType,
}: BodyInput & { truncated?: boolean }) {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const view = useMemo(
    () => classifyBody({ text, json, base64, contentType }),
    [text, json, base64, contentType],
  );
  const pre = {
    ...preStyle,
    background: token.colorFillTertiary,
    borderRadius: token.borderRadius,
  };
  const truncatedTag = truncated ? <Tag color="warning">{t('body.truncated')}</Tag> : null;

  switch (view.kind) {
    case 'empty':
      return (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('body.empty')}
          style={{ margin: 8 }}
        />
      );
    case 'json':
    case 'text':
      return (
        <Space orientation="vertical" size={4} style={{ width: '100%' }}>
          {(truncated || view.kind === 'json') && (
            <Space size={4}>
              {view.kind === 'json' && <Tag>JSON</Tag>}
              {truncatedTag}
            </Space>
          )}
          <Typography.Paragraph copyable={{ text: view.text }} style={{ margin: 0 }}>
            <pre style={pre}>{view.text}</pre>
          </Typography.Paragraph>
        </Space>
      );
    case 'image':
      return (
        <Space orientation="vertical" size={4}>
          <Space size={4}>
            <Tag>base64</Tag>
            <Tag>{view.mime}</Tag>
            <Tag>{formatBytes(view.bytes)}</Tag>
            {truncatedTag}
          </Space>
          {!truncated && (
            <Image src={view.dataUrl} alt="" style={{ maxWidth: 320, maxHeight: 240 }} />
          )}
        </Space>
      );
    case 'binary':
      return (
        <Space orientation="vertical" size={4} style={{ width: '100%' }}>
          <Space size={4}>
            <Tag>base64</Tag>
            {view.mime && <Tag>{view.mime}</Tag>}
            <Tag>{formatBytes(view.bytes)}</Tag>
            {truncatedTag}
          </Space>
          <pre style={pre}>{view.hex}</pre>
        </Space>
      );
  }
}
