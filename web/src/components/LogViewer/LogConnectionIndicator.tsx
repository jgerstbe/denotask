import { useSelector } from '@tanstack/react-store';
import { Badge, Button, Tooltip } from 'antd';
import { useTranslation } from 'react-i18next';
import { logConnectionStore, reconnectLogs } from '../../logs/logConnection';

const BADGE = {
  open: 'success',
  connecting: 'processing',
  reconnecting: 'warning',
  noKey: 'default',
} as const;

/** Header indicator for the `/logs` stream; click reconnects. */
export function LogConnectionIndicator() {
  const { t } = useTranslation();
  const status = useSelector(logConnectionStore, (s) => s.status);
  return (
    <Tooltip title={t(`logConnection.${status}Hint`)}>
      <Button type="text" size="small" onClick={reconnectLogs}>
        <Badge status={BADGE[status]} text={t(`logConnection.${status}`)} />
      </Button>
    </Tooltip>
  );
}
