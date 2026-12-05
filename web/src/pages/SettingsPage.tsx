import { useSelector } from '@tanstack/react-store';
import { App, Button, Card, Form, Input, Radio, Select, Space, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import {
  settingsStore,
  updateSettings,
  type Language,
  type ThemeMode,
} from '../stores/settingsStore';

interface ConnectionForm {
  apiKey: string;
  baseUrl: string;
}

export function SettingsPage() {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const settings = useSelector(settingsStore);
  const [form] = Form.useForm<ConnectionForm>();

  return (
    <Space orientation="vertical" size="large" style={{ width: '100%', maxWidth: 640 }}>
      <Typography.Title level={3} style={{ margin: 0 }}>
        {t('settings.title')}
      </Typography.Title>

      <Card>
        <Form<ConnectionForm>
          form={form}
          layout="vertical"
          initialValues={{ apiKey: settings.apiKey, baseUrl: settings.baseUrl }}
          onFinish={(values) => {
            updateSettings({ apiKey: values.apiKey.trim(), baseUrl: values.baseUrl.trim() });
            void message.success(t('common.saved'));
          }}
        >
          <Form.Item name="apiKey" label={t('settings.apiKey')} extra={t('settings.apiKeyHelp')}>
            <Input.Password autoComplete="off" />
          </Form.Item>
          <Form.Item
            name="baseUrl"
            label={t('settings.baseUrl')}
            extra={t('settings.baseUrlHelp')}
            rules={[{ type: 'url', warningOnly: true }]}
          >
            <Input placeholder={globalThis.location?.origin} allowClear />
          </Form.Item>
          <Space>
            <Button type="primary" htmlType="submit">
              {t('common.save')}
            </Button>
            <Button onClick={() => form.resetFields()}>{t('common.reset')}</Button>
          </Space>
        </Form>
      </Card>

      <Card>
        <Form layout="vertical">
          <Form.Item label={t('settings.language')}>
            <Select<Language>
              value={settings.language}
              onChange={(language) => updateSettings({ language })}
              options={[
                { value: 'en', label: 'English' },
                { value: 'de', label: 'Deutsch' },
              ]}
            />
          </Form.Item>
          <Form.Item label={t('settings.theme')} style={{ marginBottom: 0 }}>
            <Radio.Group
              optionType="button"
              value={settings.theme}
              onChange={(e) => updateSettings({ theme: e.target.value as ThemeMode })}
              options={[
                { value: 'system', label: t('settings.themeSystem') },
                { value: 'light', label: t('settings.themeLight') },
                { value: 'dark', label: t('settings.themeDark') },
              ]}
            />
          </Form.Item>
        </Form>
      </Card>
    </Space>
  );
}
