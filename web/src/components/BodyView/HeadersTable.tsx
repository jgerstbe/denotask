import { Typography } from 'antd';
import { useTranslation } from 'react-i18next';

/** Compact key/value list of HTTP headers. */
export function HeadersTable({ headers }: { headers: Record<string, string> | undefined }) {
  const { t } = useTranslation();
  const entries = Object.entries(headers ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (!entries.length)
    return <Typography.Text type="secondary">{t('body.noHeaders')}</Typography.Text>;
  return (
    <table style={{ fontSize: 12, borderCollapse: 'collapse', width: '100%' }}>
      <tbody>
        {entries.map(([k, v]) => (
          <tr key={k}>
            <td
              style={{
                fontFamily: 'monospace',
                paddingRight: 12,
                verticalAlign: 'top',
                whiteSpace: 'nowrap',
              }}
            >
              <Typography.Text type="secondary">{k}</Typography.Text>
            </td>
            <td style={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
