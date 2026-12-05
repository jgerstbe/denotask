import { DeleteOutlined, ExportOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { Link, useNavigate } from '@tanstack/react-router';
import { App, Button, Form, Input, Modal, Popconfirm, Space, Table, Tag, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { functionUrl } from '../../api/admin';
import {
  useAdminConfig,
  useCreateFunction,
  useDeleteFunction,
  useFunctions,
} from '../../api/hooks';
import { ApiErrorAlert, useErrorText } from '../../components/ApiErrorAlert';
import { isValidFunctionName } from '../../lib/paths';
import type { FunctionInfo } from '../../types/admin';
import { formatMtime } from './format';

export function FunctionsPage() {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const errorText = useErrorText();
  const navigate = useNavigate();
  const functions = useFunctions();
  const config = useAdminConfig();
  const create = useCreateFunction();
  const remove = useDeleteFunction();
  const [createOpen, setCreateOpen] = useState(false);
  const [form] = Form.useForm<{ name: string }>();

  const onCreate = async ({ name }: { name: string }) => {
    try {
      await create.mutateAsync(name);
      setCreateOpen(false);
      form.resetFields();
      void message.success(t('functions.created', { name }));
      void navigate({ to: '/functions/$name', params: { name } });
    } catch (err) {
      form.setFields([{ name: 'name', errors: [errorText(err)] }]);
    }
  };

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space style={{ width: '100%', justifyContent: 'space-between' }} wrap>
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>
            {t('nav.functions')}
          </Typography.Title>
          <Typography.Text type="secondary">
            {t('pages.functions.description')}
            {config.data?.functionsDir ? (
              <>
                {' '}
                <Typography.Text code>{config.data.functionsDir}</Typography.Text>
              </>
            ) : null}
          </Typography.Text>
        </div>
        <Space>
          <Button
            icon={<ReloadOutlined />}
            onClick={() => void functions.refetch()}
            loading={functions.isFetching}
          >
            {t('common.refresh')}
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
            {t('functions.create')}
          </Button>
        </Space>
      </Space>

      {functions.error ? <ApiErrorAlert error={functions.error} /> : null}

      <Table<FunctionInfo>
        rowKey="name"
        loading={functions.isLoading}
        dataSource={functions.data ?? []}
        pagination={false}
        locale={{ emptyText: t('functions.empty') }}
        columns={[
          {
            key: 'name',
            title: t('functions.name'),
            render: (_, f) => (
              <Link to="/functions/$name" params={{ name: f.name }}>
                {f.name}
              </Link>
            ),
          },
          {
            key: 'entry',
            title: t('functions.entry'),
            render: (_, f) =>
              f.entry ? <Tag>{f.entry}</Tag> : <Tag color="warning">{t('functions.noEntry')}</Tag>,
          },
          { key: 'files', title: t('functions.files'), dataIndex: 'fileCount', width: 90 },
          {
            key: 'mtime',
            title: t('functions.modified'),
            render: (_, f) => formatMtime(f.mtime),
          },
          {
            key: 'url',
            title: 'URL',
            render: (_, f) => {
              const url = functionUrl(config.data, f.name);
              return url ? (
                <Typography.Text copyable={{ text: url }} style={{ fontSize: 12 }}>
                  <a href={url} target="_blank" rel="noreferrer">
                    {url} <ExportOutlined />
                  </a>
                </Typography.Text>
              ) : null;
            },
          },
          {
            key: 'actions',
            width: 60,
            render: (_, f) => (
              <Popconfirm
                title={t('functions.deleteConfirm', { name: f.name })}
                description={t('functions.deleteHint')}
                okText={t('common.delete')}
                okButtonProps={{ danger: true }}
                cancelText={t('common.cancel')}
                onConfirm={async () => {
                  try {
                    await remove.mutateAsync(f.name);
                    void message.success(t('functions.deleted', { name: f.name }));
                  } catch (err) {
                    void message.error(errorText(err));
                  }
                }}
              >
                <Button
                  type="text"
                  danger
                  icon={<DeleteOutlined />}
                  aria-label={t('common.delete')}
                />
              </Popconfirm>
            ),
          },
        ]}
      />

      <Modal
        open={createOpen}
        title={t('functions.create')}
        okText={t('common.create')}
        cancelText={t('common.cancel')}
        confirmLoading={create.isPending}
        onOk={() => form.submit()}
        onCancel={() => setCreateOpen(false)}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" onFinish={(v) => void onCreate(v)} preserve={false}>
          <Form.Item
            name="name"
            label={t('functions.name')}
            extra={t('functions.nameHelp')}
            rules={[
              { required: true, message: t('validation.required') },
              {
                validator: (_, value: string) =>
                  !value || isValidFunctionName(value)
                    ? Promise.resolve()
                    : Promise.reject(new Error(t('validation.functionName'))),
              },
            ]}
          >
            <Input autoFocus placeholder="my-function" autoComplete="off" />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}
