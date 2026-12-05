import { useTranslation } from 'react-i18next';
import { ApiError } from '../../lib/api';

/** Returns a function that turns any error into a user-facing message. */
export function useErrorText() {
  const { t } = useTranslation();
  return (error: unknown): string => {
    if (error instanceof ApiError) {
      if (error.status === 401) return t('errors.unauthorized');
      if (error.status === 403) return t('errors.forbidden');
      if (error.status === 503 && /ADMIN_API_KEYS/i.test(error.message)) {
        return t('errors.notConfigured');
      }
      return `${error.status}: ${error.message}`;
    }
    if (error instanceof TypeError) return t('errors.network');
    return error instanceof Error ? error.message : String(error);
  };
}
