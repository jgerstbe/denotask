import { useSelector } from '@tanstack/react-store';
import { Drawer, Empty, Space, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { logStore } from '../../logs/logStore';
import { TraceDetails } from './TraceDetails';

/** Drawer showing one trace from the live log store (updates as events arrive). */
export function TraceDrawer({ traceId, onClose }: { traceId: string | null; onClose: () => void }) {
  const { t } = useTranslation();
  const trace = useSelector(logStore, (s) =>
    traceId ? s.traces.findLast((tr) => tr.id === traceId) : undefined,
  );
  return (
    <Drawer
      open={traceId !== null}
      onClose={onClose}
      size={640}
      title={
        <Space>
          {t('logs.trace')}
          <Typography.Text code copyable>
            {traceId}
          </Typography.Text>
          {trace && <Tag>{trace.target.name}</Tag>}
        </Space>
      }
    >
      {trace ? <TraceDetails trace={trace} /> : <Empty description={t('logs.traceNotFound')} />}
    </Drawer>
  );
}
