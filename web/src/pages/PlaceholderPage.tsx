import { Empty, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

export type PlaceholderSection = 'functions' | 'tabs' | 'proxy' | 'logs';

export function PlaceholderPage({ section }: { section: PlaceholderSection }) {
  const { t } = useTranslation();
  return (
    <>
      <Typography.Title level={3}>{t(`nav.${section}`)}</Typography.Title>
      <Typography.Paragraph type="secondary">
        {t(`pages.${section}.description`)}
      </Typography.Paragraph>
      <Empty description={t('common.comingSoon')} />
    </>
  );
}
