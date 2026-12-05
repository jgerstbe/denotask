import { DeleteOutlined, PlusOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { Button, Checkbox, Form, Input, Modal, Space, Switch, Tooltip, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useErrorText } from '../../components/ApiErrorAlert';
import { isValidFunctionName } from '../../lib/paths';
import { isForbiddenRequestHeader } from '../../proxy/forward';
import {
  isValidHeaderName,
  normalizeTarget,
  type ProxyDefinition,
  type ProxyInput,
} from '../../proxy/proxyDb';
import { TestResultAlert } from './CorsHint';
import { testTarget, type TargetTestResult } from './proxyTools';

interface FormValues {
  name: string;
  target: string;
  followRedirects: boolean;
  headers: { name?: string; value?: string }[];
  start: boolean;
}

export interface ProxyFormModalProps {
  open: boolean;
  /** The proxy to edit; create mode without. */
  editing?: ProxyDefinition;
  proxyNames: Set<string>;
  projectNames: Set<string>;
  functionNames: Set<string>;
  saving: boolean;
  onCancel: () => void;
  /** Throws to show the error on the name field. */
  onSubmit: (input: ProxyInput, start: boolean) => Promise<void>;
}

/** Create/edit form of a proxy: name, target (+ test), redirects and header overrides. */
export function ProxyFormModal({
  open,
  editing,
  proxyNames,
  projectNames,
  functionNames,
  saving,
  onCancel,
  onSubmit,
}: ProxyFormModalProps) {
  const { t } = useTranslation();
  const errorText = useErrorText();
  const [form] = Form.useForm<FormValues>();
  const watchedName = Form.useWatch('name', form);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<TargetTestResult>();

  useEffect(() => {
    if (!open) return;
    form.setFieldsValue({
      name: editing?.name ?? '',
      target: editing?.target ?? 'http://localhost:3000',
      followRedirects: editing?.followRedirects ?? true,
      headers: Object.entries(editing?.headers ?? {}).map(([name, value]) => ({ name, value })),
      start: true,
    });
  }, [open, editing, form]);

  const finish = async (values: FormValues) => {
    const headers: Record<string, string> = {};
    for (const h of values.headers ?? []) {
      if (h.name?.trim()) headers[h.name.trim().toLowerCase()] = h.value ?? '';
    }
    try {
      await onSubmit(
        {
          name: values.name,
          target: normalizeTarget(values.target) ?? values.target,
          followRedirects: values.followRedirects,
          headers,
          autostart: editing?.autostart,
        },
        values.start,
      );
    } catch (err) {
      form.setFields([{ name: 'name', errors: [errorText(err)] }]);
    }
  };

  const runTest = async () => {
    const target = normalizeTarget(form.getFieldValue('target') ?? '');
    if (!target) {
      void form.validateFields(['target']);
      return;
    }
    setTesting(true);
    setTest(undefined);
    try {
      setTest(await testTarget(target, { followRedirects: form.getFieldValue('followRedirects') }));
    } finally {
      setTesting(false);
    }
  };

  const nameExtra =
    watchedName && watchedName !== editing?.name && functionNames.has(watchedName) ? (
      <Typography.Text type="warning">{t('tabs.shadowedHint')}</Typography.Text>
    ) : watchedName && projectNames.has(watchedName) ? (
      <Typography.Text type="warning">{t('proxy.projectExists')}</Typography.Text>
    ) : (
      t('proxy.nameHelp')
    );

  return (
    <Modal
      open={open}
      title={editing ? t('proxy.editTitle', { name: editing.name }) : t('proxy.create')}
      okText={editing ? t('common.save') : t('common.create')}
      cancelText={t('common.cancel')}
      confirmLoading={saving}
      onOk={() => form.submit()}
      onCancel={onCancel}
      afterOpenChange={(visible) => {
        if (!visible) setTest(undefined);
      }}
      width={640}
      forceRender
    >
      <Form<FormValues>
        form={form}
        name="proxyForm"
        layout="vertical"
        onFinish={(v) => void finish(v)}
      >
        <Form.Item
          name="name"
          label={t('proxy.name')}
          extra={nameExtra}
          rules={[
            { required: true, message: t('validation.required') },
            {
              validator: (_: unknown, value: string) => {
                if (!value) return Promise.resolve();
                if (!isValidFunctionName(value)) {
                  return Promise.reject(new Error(t('validation.functionName')));
                }
                if (value !== editing?.name && proxyNames.has(value)) {
                  return Promise.reject(new Error(t('proxy.exists')));
                }
                return Promise.resolve();
              },
            },
          ]}
        >
          <Input placeholder="my-app" autoComplete="off" />
        </Form.Item>
        <Form.Item label={t('proxy.target')} extra={t('proxy.targetHelp')} required>
          <Space.Compact style={{ width: '100%' }}>
            <Form.Item
              name="target"
              noStyle
              rules={[
                { required: true, message: t('validation.required') },
                {
                  validator: (_: unknown, value: string) =>
                    !value || normalizeTarget(value)
                      ? Promise.resolve()
                      : Promise.reject(new Error(t('proxy.invalidTarget'))),
                },
              ]}
            >
              <Input placeholder="http://localhost:3000" autoComplete="off" />
            </Form.Item>
            <Button icon={<ThunderboltOutlined />} loading={testing} onClick={() => void runTest()}>
              {t('proxy.test')}
            </Button>
          </Space.Compact>
        </Form.Item>
        {test && (
          <div style={{ marginBottom: 16 }}>
            <TestResultAlert result={test} onClose={() => setTest(undefined)} />
          </div>
        )}
        <Form.Item
          name="followRedirects"
          label={t('proxy.followRedirects')}
          valuePropName="checked"
          extra={t('proxy.followRedirectsHint')}
        >
          <Switch size="small" />
        </Form.Item>
        <Form.Item label={t('proxy.headers')} extra={t('proxy.headersHelp')}>
          <Form.List name="headers">
            {(fields, { add, remove }) => (
              <Space orientation="vertical" style={{ width: '100%' }} size={4}>
                {fields.map((field) => (
                  <Space.Compact key={field.key} style={{ width: '100%' }}>
                    <Form.Item
                      name={[field.name, 'name']}
                      noStyle
                      rules={[
                        {
                          validator: (_: unknown, value: string | undefined) => {
                            const name = value?.trim() ?? '';
                            if (!name) return Promise.resolve();
                            if (!isValidHeaderName(name)) {
                              return Promise.reject(new Error(t('proxy.invalidHeader')));
                            }
                            if (isForbiddenRequestHeader(name)) {
                              return Promise.reject(new Error(t('proxy.forbiddenHeader')));
                            }
                            return Promise.resolve();
                          },
                        },
                      ]}
                    >
                      <Input
                        placeholder={t('proxy.headerName')}
                        style={{ width: '40%' }}
                        autoComplete="off"
                      />
                    </Form.Item>
                    <Form.Item name={[field.name, 'value']} noStyle>
                      <Input placeholder={t('proxy.headerValue')} autoComplete="off" />
                    </Form.Item>
                    <Tooltip title={t('common.delete')}>
                      <Button
                        icon={<DeleteOutlined />}
                        aria-label={t('common.delete')}
                        onClick={() => remove(field.name)}
                      />
                    </Tooltip>
                  </Space.Compact>
                ))}
                <Button
                  type="dashed"
                  size="small"
                  icon={<PlusOutlined />}
                  onClick={() => add({ name: '', value: '' })}
                >
                  {t('proxy.addHeader')}
                </Button>
              </Space>
            )}
          </Form.List>
        </Form.Item>
        {!editing && (
          <Form.Item name="start" valuePropName="checked" style={{ marginBottom: 0 }}>
            <Checkbox>{t('proxy.startAfterSave')}</Checkbox>
          </Form.Item>
        )}
      </Form>
    </Modal>
  );
}
