import { useTranslation } from 'react-i18next';
import type { TabError } from '../../runtime/tabRuntime';

/** What runs behind the tab: a browser tab project or a proxy (changes the `notFound` text). */
export type TabKind = 'project' | 'proxy';

/** Translated text of a tab runtime error. */
export function useTabErrorText(kind: TabKind = 'project') {
  const { t } = useTranslation();
  return (error: TabError | undefined) => {
    if (!error) return '';
    const code = error.code === 'notFound' && kind === 'proxy' ? 'notFoundProxy' : error.code;
    return t(`tabs.error.${code}`, { detail: error.detail ?? '' });
  };
}
