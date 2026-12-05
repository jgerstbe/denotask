import {
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  ExportOutlined,
  PlusOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  App,
  Button,
  Checkbox,
  Form,
  Input,
  Modal,
  Popconfirm,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  Upload,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { functionUrl } from '../../api/admin';
import { useAdminConfig, useFunctions } from '../../api/hooks';
import { useErrorText } from '../../components/ApiErrorAlert';
import { isValidFunctionName } from '../../lib/paths';
import {
  useCreateProject,
  useDeleteProject,
  useProjects,
  useRenameProject,
} from '../../projects/hooks';
import { listProjects, type ProjectSummary } from '../../projects/projectDb';
import {
  downloadBytes,
  exportProjectsZip,
  parseProjectsZip,
  type ImportedProject,
} from '../../projects/zip';
import { useTabRuntime } from '../../runtime/tabRuntimeContext';
import { useTabState } from '../../runtime/useTabState';
import { formatMtime } from '../functions/format';
import { ImportModal } from './ImportModal';
import { AutostartSwitch, TabStartStopButton } from './TabControls';
import { TabStatusTag } from './TabStatusTag';

function StatusCell({ name }: { name: string }) {
  return <TabStatusTag state={useTabState(name)} />;
}

function StartStopCell({ name }: { name: string }) {
  return <TabStartStopButton name={name} size="small" />;
}

async function exportZip(names?: string[]) {
  const all = await listProjects();
  const projects = names ? all.filter((p) => names.includes(p.name)) : all;
  const stamp = new Date().toISOString().slice(0, 10);
  const fileName =
    projects.length === 1 ? `${projects[0]!.name}.zip` : `denotask-tabs-${stamp}.zip`;
  downloadBytes(exportProjectsZip(projects), fileName);
}

export function TabsPage() {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const errorText = useErrorText();
  const navigate = useNavigate();
  const runtime = useTabRuntime();
  const projects = useProjects();
  const config = useAdminConfig();
  const functions = useFunctions();
  const create = useCreateProject();
  const remove = useDeleteProject();
  const rename = useRenameProject();
  const [createOpen, setCreateOpen] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [imported, setImported] = useState<ImportedProject[] | null>(null);
  const [form] = Form.useForm<{ name: string; start: boolean }>();
  const [renameForm] = Form.useForm<{ name: string }>();
  const watchedName = Form.useWatch('name', form);

  const names = new Set((projects.data ?? []).map((p) => p.name));
  const functionNames = new Set((functions.data ?? []).map((f) => f.name));

  const nameRules = (current?: string) => [
    { required: true, message: t('validation.required') },
    {
      validator: (_: unknown, value: string) => {
        if (!value) return Promise.resolve();
        if (!isValidFunctionName(value)) {
          return Promise.reject(new Error(t('validation.functionName')));
        }
        if (value !== current && names.has(value)) {
          return Promise.reject(new Error(t('tabs.exists')));
        }
        return Promise.resolve();
      },
    },
  ];

  const onCreate = async ({ name, start }: { name: string; start: boolean }) => {
    try {
      await create.mutateAsync({ name });
      setCreateOpen(false);
      form.resetFields();
      void message.success(t('tabs.created', { name }));
      if (start) void runtime.start(name);
      void navigate({ to: '/tabs/$name', params: { name } });
    } catch (err) {
      form.setFields([{ name: 'name', errors: [errorText(err)] }]);
    }
  };

  const onRename = async ({ name: newName }: { name: string }) => {
    const name = renaming;
    if (!name) return;
    try {
      const wasActive = runtime.isActive(name);
      if (wasActive) runtime.stop(name);
      await rename.mutateAsync({ name, newName });
      if (wasActive) void runtime.start(newName);
      setRenaming(null);
    } catch (err) {
      renameForm.setFields([{ name: 'name', errors: [errorText(err)] }]);
    }
  };

  const onDelete = async (name: string) => {
    try {
      runtime.stop(name);
      await remove.mutateAsync(name);
      void message.success(t('tabs.deleted', { name }));
    } catch (err) {
      void message.error(errorText(err));
    }
  };

  const onImportFile = async (file: File) => {
    try {
      const parsed = parseProjectsZip(new Uint8Array(await file.arrayBuffer()), file.name);
      if (!parsed.length) {
        void message.warning(t('tabs.importEmpty'));
        return;
      }
      setImported(parsed);
    } catch (err) {
      void message.error(t('tabs.importFailed', { error: errorText(err) }));
    }
  };

  const onExport = (names?: string[]) =>
    exportZip(names).catch((err: unknown) => void message.error(errorText(err)));

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space style={{ width: '100%', justifyContent: 'space-between' }} wrap>
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>
            {t('nav.tabs')}
          </Typography.Title>
          <Typography.Text type="secondary">{t('pages.tabs.description')}</Typography.Text>
        </div>
        <Space wrap>
          <Upload
            accept=".zip,application/zip"
            showUploadList={false}
            beforeUpload={(file) => {
              void onImportFile(file);
              return false;
            }}
          >
            <Button icon={<UploadOutlined />}>{t('tabs.import')}</Button>
          </Upload>
          <Button
            icon={<DownloadOutlined />}
            disabled={!projects.data?.length}
            onClick={() => void onExport()}
          >
            {t('tabs.exportAll')}
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
            {t('tabs.create')}
          </Button>
        </Space>
      </Space>

      <Table<ProjectSummary>
        rowKey="name"
        loading={projects.isLoading}
        dataSource={projects.data ?? []}
        pagination={false}
        locale={{ emptyText: t('tabs.empty') }}
        scroll={{ x: 'max-content' }}
        columns={[
          {
            key: 'name',
            title: t('functions.name'),
            render: (_, p) => (
              <Space size={4}>
                <Link to="/tabs/$name" params={{ name: p.name }}>
                  {p.name}
                </Link>
                {!p.entry && <Tag color="warning">{t('functions.noEntry')}</Tag>}
                {functionNames.has(p.name) && (
                  <Tooltip title={t('tabs.shadowedHint')}>
                    <Tag color="error">{t('tabs.shadowed')}</Tag>
                  </Tooltip>
                )}
              </Space>
            ),
          },
          {
            key: 'status',
            title: t('tabs.statusLabel'),
            render: (_, p) => <StatusCell name={p.name} />,
          },
          {
            key: 'url',
            title: 'URL',
            render: (_, p) => {
              const url = functionUrl(config.data, p.name);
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
            key: 'autostart',
            title: t('tabs.autostart'),
            render: (_, p) => <AutostartSwitch name={p.name} autostart={p.autostart} />,
          },
          { key: 'files', title: t('functions.files'), dataIndex: 'fileCount', width: 80 },
          {
            key: 'mtime',
            title: t('functions.modified'),
            render: (_, p) => formatMtime(p.updatedAt),
          },
          {
            key: 'actions',
            render: (_, p) => (
              <Space size={4}>
                <StartStopCell name={p.name} />
                <Tooltip title={t('tabs.rename')}>
                  <Button
                    type="text"
                    size="small"
                    icon={<EditOutlined />}
                    aria-label={t('tabs.rename')}
                    onClick={() => {
                      setRenaming(p.name);
                      renameForm.setFieldsValue({ name: p.name });
                    }}
                  />
                </Tooltip>
                <Tooltip title={t('tabs.export')}>
                  <Button
                    type="text"
                    size="small"
                    icon={<DownloadOutlined />}
                    aria-label={t('tabs.export')}
                    onClick={() => void onExport([p.name])}
                  />
                </Tooltip>
                <Popconfirm
                  title={t('tabs.deleteConfirm', { name: p.name })}
                  description={t('tabs.deleteHint')}
                  okText={t('common.delete')}
                  okButtonProps={{ danger: true }}
                  cancelText={t('common.cancel')}
                  onConfirm={() => onDelete(p.name)}
                >
                  <Button
                    type="text"
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    aria-label={t('common.delete')}
                  />
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />

      <Modal
        open={createOpen}
        title={t('tabs.create')}
        okText={t('common.create')}
        cancelText={t('common.cancel')}
        confirmLoading={create.isPending}
        onOk={() => form.submit()}
        onCancel={() => setCreateOpen(false)}
        destroyOnHidden
      >
        <Form
          form={form}
          name="createTab"
          layout="vertical"
          initialValues={{ start: true }}
          onFinish={(v) => void onCreate(v)}
          preserve={false}
        >
          <Form.Item
            name="name"
            label={t('functions.name')}
            extra={
              watchedName && functionNames.has(watchedName) ? (
                <Typography.Text type="warning">{t('tabs.shadowedHint')}</Typography.Text>
              ) : (
                t('tabs.nameHelp')
              )
            }
            rules={nameRules()}
          >
            <Input autoFocus placeholder="my-tab" autoComplete="off" />
          </Form.Item>
          <Form.Item name="start" valuePropName="checked" style={{ marginBottom: 0 }}>
            <Checkbox>{t('tabs.startAfterCreate')}</Checkbox>
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        open={renaming !== null}
        title={t('tabs.renameTitle', { name: renaming ?? '' })}
        okText={t('common.ok')}
        cancelText={t('common.cancel')}
        confirmLoading={rename.isPending}
        onOk={() => renameForm.submit()}
        onCancel={() => setRenaming(null)}
        forceRender
      >
        <Form
          form={renameForm}
          name="renameTab"
          layout="vertical"
          onFinish={(v) => void onRename(v)}
        >
          <Form.Item
            name="name"
            label={t('functions.name')}
            extra={t('tabs.nameHelp')}
            rules={nameRules(renaming ?? undefined)}
          >
            <Input autoComplete="off" />
          </Form.Item>
        </Form>
      </Modal>

      <ImportModal
        projects={imported}
        existing={names}
        onClose={() => setImported(null)}
        onImported={(stored) => {
          setImported(null);
          void message.success(t('tabs.imported', { count: stored.length }));
          for (const name of stored) runtime.reload(name);
        }}
      />
    </Space>
  );
}
