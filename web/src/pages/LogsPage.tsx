import { useSelector } from '@tanstack/react-store';
import { Alert, Space, Typography } from 'antd';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { LogViewer } from '../components/LogViewer';
import { logConnectionStore } from '../logs/logConnection';
import { MAX_TRACES } from '../logs/logStore';

export function LogsPage() {
  const { t } = useTranslation();
  const status = useSelector(logConnectionStore, (s) => s.status);
  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <div>
        <Typography.Title level={3} style={{ margin: 0 }}>
          {t('nav.logs')}
        </Typography.Title>
        <Typography.Text type="secondary">
          {t('pages.logs.description')} {t('logs.liveOnly', { max: MAX_TRACES })}
        </Typography.Text>
      </div>
      {status === 'noKey' && (
        <Alert
          type="warning"
          showIcon
          title={t('logConnection.noKeyHint')}
          description={<Link to="/settings">{t('errors.openSettings')}</Link>}
        />
      )}
      <LogViewer />
    </Space>
  );
}
