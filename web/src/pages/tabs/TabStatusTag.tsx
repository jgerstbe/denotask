import { LoadingOutlined } from '@ant-design/icons';
import { Tag, Tooltip } from 'antd';
import { useTranslation } from 'react-i18next';
import type { TabState } from '../../runtime/tabRuntime';
import { type TabKind, useTabErrorText } from './useTabErrorText';

const COLORS = {
  stopped: 'default',
  bundling: 'processing',
  connecting: 'gold',
  running: 'success',
  error: 'error',
} as const;

/** Status badge of a browser tab or proxy (error text as tooltip). */
export function TabStatusTag({ state, kind }: { state: TabState; kind?: TabKind }) {
  const { t } = useTranslation();
  const errorText = useTabErrorText(kind);
  const busy = state.status === 'bundling' || state.status === 'connecting' || state.reloading;
  const waiting = state.status === 'connecting' && state.error?.code === 'nameBusy';
  const tag = (
    <Tag
      color={state.status === 'running' && state.error ? 'warning' : COLORS[state.status]}
      icon={busy ? <LoadingOutlined /> : undefined}
    >
      {state.reloading
        ? t('tabs.status.reloading')
        : waiting
          ? t('tabs.status.waiting')
          : t(`tabs.status.${state.status}`)}
    </Tag>
  );
  return state.error ? <Tooltip title={errorText(state.error)}>{tag}</Tooltip> : tag;
}
