import { PauseCircleOutlined, PlayCircleOutlined, ReloadOutlined } from '@ant-design/icons';
import { App, Button, Space, Switch, Tooltip } from 'antd';
import { useTranslation } from 'react-i18next';
import { useErrorText } from '../../components/ApiErrorAlert';
import { useSetAutostart } from '../../projects/hooks';
import { ACTIVE_STATUSES } from '../../runtime/tabRuntime';
import { useTabRuntime } from '../../runtime/tabRuntimeContext';
import { useTabState } from '../../runtime/useTabState';

/** Start/stop (restart on error) button of a tab. */
export function TabStartStopButton({ name, size }: { name: string; size?: 'small' | 'middle' }) {
  const { t } = useTranslation();
  const runtime = useTabRuntime();
  const state = useTabState(name);
  const active = ACTIVE_STATUSES.includes(state.status);
  if (active) {
    return (
      <Button size={size} icon={<PauseCircleOutlined />} onClick={() => runtime.stop(name)}>
        {t('tabs.stop')}
      </Button>
    );
  }
  return (
    <Button
      size={size}
      type="primary"
      icon={state.status === 'error' ? <ReloadOutlined /> : <PlayCircleOutlined />}
      onClick={() => void runtime.start(name)}
    >
      {state.status === 'error' ? t('tabs.restart') : t('tabs.start')}
    </Button>
  );
}

/** Persistent autostart switch of a tab project. */
export function AutostartSwitch({
  name,
  autostart,
  withLabel = false,
}: {
  name: string;
  autostart: boolean;
  withLabel?: boolean;
}) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const errorText = useErrorText();
  const setAutostart = useSetAutostart();
  const control = (
    <Switch
      size="small"
      checked={autostart}
      loading={setAutostart.isPending}
      aria-label={t('tabs.autostart')}
      onChange={(checked) =>
        setAutostart
          .mutateAsync({ name, autostart: checked })
          .catch((err: unknown) => void message.error(errorText(err)))
      }
    />
  );
  return (
    <Tooltip title={t('tabs.autostartHint')}>
      {withLabel ? (
        <Space size={6}>
          {control}
          <span>{t('tabs.autostart')}</span>
        </Space>
      ) : (
        control
      )}
    </Tooltip>
  );
}
