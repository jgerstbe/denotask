import { Link } from '@tanstack/react-router';
import { Alert } from 'antd';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { useErrorText } from './useErrorText';
import { ApiError } from '../../lib/api';

/**
 * Shows an API error. 401/403/503 get a hint with a link to the Settings page
 * (missing/wrong API key, or ADMIN_API_KEYS not configured on the server).
 */
export function ApiErrorAlert({ error, style }: { error: unknown; style?: CSSProperties }) {
  const { t } = useTranslation();
  const errorText = useErrorText();
  if (!error) return null;
  const status = error instanceof ApiError ? error.status : undefined;
  const auth = status === 401 || status === 403 || status === 503;
  return (
    <Alert
      type={auth ? 'warning' : 'error'}
      showIcon
      style={style}
      title={errorText(error)}
      description={
        auth ? (
          <>
            {t(`errors.hint${status}`)} <Link to="/settings">{t('errors.openSettings')}</Link>
          </>
        ) : undefined
      }
    />
  );
}
