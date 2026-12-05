import { Alert, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { corsHeaderExample } from '../../proxy/forward';
import type { TargetTestResult } from './proxyTools';

function pageOrigin() {
  return globalThis.location?.origin ?? 'http://127.0.0.1:4506';
}

/** What a target has to send so this page can proxy to it. */
export function CorsHint() {
  const { t } = useTranslation();
  const origin = pageOrigin();
  const example = corsHeaderExample(origin);
  return (
    <div>
      <Typography.Paragraph style={{ marginBottom: 8 }}>
        {t('proxy.corsText', { origin })}
      </Typography.Paragraph>
      <Typography.Paragraph copyable={{ text: example }} style={{ marginBottom: 8 }}>
        <pre style={{ margin: 0, fontSize: 12 }}>{example}</pre>
      </Typography.Paragraph>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 4, fontSize: 12 }}>
        {t('proxy.corsPna')}
      </Typography.Paragraph>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 0, fontSize: 12 }}>
        {t('proxy.corsAuth')}
      </Typography.Paragraph>
    </div>
  );
}

/** Result of the "test target" check. */
export function TestResultAlert({
  result,
  onClose,
}: {
  result: TargetTestResult;
  onClose?: () => void;
}) {
  const { t } = useTranslation();
  const headersLine =
    'headers' in result
      ? result.headers.length
        ? t('proxy.readableHeaders', { headers: result.headers.join(', ') })
        : t('proxy.noReadableHeaders')
      : undefined;
  const common = { showIcon: true, closable: onClose ? { onClose } : undefined } as const;
  switch (result.kind) {
    case 'ok':
      return (
        <Alert
          {...common}
          type="success"
          title={t('proxy.testOk', { status: result.status })}
          description={headersLine}
        />
      );
    case 'preflight':
      return (
        <Alert
          {...common}
          type="warning"
          title={t('proxy.testPreflightFailed', { status: result.status })}
          description={<CorsHint />}
        />
      );
    case 'redirect':
      return <Alert {...common} type="warning" title={t('proxy.testRedirect')} />;
    case 'failed':
      return (
        <Alert
          {...common}
          type="error"
          title={t('proxy.testFailed', { detail: result.detail })}
          description={<CorsHint />}
        />
      );
  }
}
