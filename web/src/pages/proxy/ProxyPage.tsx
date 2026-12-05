import {
  CodeOutlined,
  DeleteOutlined,
  EditOutlined,
  ExportOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import {
  Alert,
  App,
  Button,
  Card,
  Col,
  Collapse,
  Empty,
  Popconfirm,
  Radio,
  Row,
  Space,
  Switch,
  Table,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { functionUrl } from '../../api/admin';
import { useAdminConfig, useFunctions } from '../../api/hooks';
import { useErrorText } from '../../components/ApiErrorAlert';
import { LogViewer } from '../../components/LogViewer';
import { RequestSender } from '../../components/RequestSender';
import { useProjects } from '../../projects/hooks';
import {
  useCreateProxy,
  useDeleteProxy,
  useProxies,
  useProxyState,
  useSetProxyAutostart,
  useUpdateProxy,
} from '../../proxy/hooks';
import type { ProxyDefinition, ProxyInput } from '../../proxy/proxyDb';
import { useProxyRuntime } from '../../proxy/proxyRuntimeContext';
import { ACTIVE_STATUSES } from '../../runtime/tabConnection';
import { TabStatusTag } from '../tabs/TabStatusTag';
import { CorsHint, TestResultAlert } from './CorsHint';
import { ProxyFormModal } from './ProxyFormModal';
import { cliCommand, coreWsUrl, testTarget, type TargetTestResult } from './proxyTools';

function StatusCell({ name }: { name: string }) {
  const { t } = useTranslation();
  const state = useProxyState(name);
  return (
    <Space size={4}>
      <TabStatusTag state={state} kind="proxy" />
      {state.forwardError && (
        <Tooltip title={`${t('proxy.lastError')}: ${state.forwardError.message}`}>
          <WarningOutlined style={{ color: 'var(--ant-color-warning)' }} />
        </Tooltip>
      )}
    </Space>
  );
}

function StartStopButton({ name }: { name: string }) {
  const { t } = useTranslation();
  const runtime = useProxyRuntime();
  const state = useProxyState(name);
  if (ACTIVE_STATUSES.includes(state.status)) {
    return (
      <Button size="small" icon={<PauseCircleOutlined />} onClick={() => runtime.stop(name)}>
        {t('tabs.stop')}
      </Button>
    );
  }
  return (
    <Button
      size="small"
      type="primary"
      icon={state.status === 'error' ? <ReloadOutlined /> : <PlayCircleOutlined />}
      onClick={() => void runtime.start(name)}
    >
      {state.status === 'error' ? t('tabs.restart') : t('tabs.start')}
    </Button>
  );
}

function AutostartCell({ proxy }: { proxy: ProxyDefinition }) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const errorText = useErrorText();
  const setAutostart = useSetProxyAutostart();
  return (
    <Tooltip title={t('tabs.autostartHint')}>
      <Switch
        size="small"
        checked={proxy.autostart}
        loading={setAutostart.isPending}
        aria-label={t('tabs.autostart')}
        onChange={(autostart) =>
          setAutostart
            .mutateAsync({ name: proxy.name, autostart })
            .catch((err: unknown) => void message.error(errorText(err)))
        }
      />
    </Tooltip>
  );
}

/** Last failed forward of the selected proxy (with the CORS hint for network errors). */
function ForwardErrorAlert({ name }: { name: string }) {
  const { t } = useTranslation();
  const error = useProxyState(name).forwardError;
  if (!error) return null;
  return (
    <Alert
      type="warning"
      showIcon
      title={`${t('proxy.lastError')} (${new Date(error.at).toLocaleTimeString()})`}
      description={
        <>
          <pre style={{ margin: '0 0 8px', whiteSpace: 'pre-wrap', fontSize: 12 }}>
            {error.message}
          </pre>
          {error.network && <CorsHint />}
        </>
      }
    />
  );
}

export function ProxyPage() {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const errorText = useErrorText();
  const runtime = useProxyRuntime();
  const proxies = useProxies();
  const projects = useProjects();
  const functions = useFunctions();
  const config = useAdminConfig();
  const create = useCreateProxy();
  const update = useUpdateProxy();
  const remove = useDeleteProxy();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ProxyDefinition>();
  const [selectedName, setSelectedName] = useState<string>();
  const [test, setTest] = useState<{ name: string; result?: TargetTestResult }>();

  const list = proxies.data ?? [];
  const selected = list.find((p) => p.name === selectedName) ?? list[0];
  const wsUrl = coreWsUrl(config.data);

  const onSubmit = async (input: ProxyInput, start: boolean) => {
    if (editing) {
      const wasActive = runtime.isActive(editing.name);
      const saved = await update.mutateAsync({ name: editing.name, input });
      if (saved.name !== editing.name) {
        if (wasActive) {
          runtime.stop(editing.name);
          void runtime.start(saved.name, { persistAutostart: false });
        }
      } else if (wasActive) runtime.refresh(saved.name);
      void message.success(t('proxy.updated', { name: saved.name }));
      setSelectedName(saved.name);
    } else {
      const saved = await create.mutateAsync({ ...input, autostart: start });
      void message.success(t('proxy.created', { name: saved.name }));
      if (start) void runtime.start(saved.name, { persistAutostart: false });
      setSelectedName(saved.name);
    }
    setFormOpen(false);
    setEditing(undefined);
  };

  const onDelete = async (name: string) => {
    try {
      runtime.stop(name);
      await remove.mutateAsync(name);
      void message.success(t('proxy.deleted', { name }));
    } catch (err) {
      void message.error(errorText(err));
    }
  };

  const runTest = async (proxy: ProxyDefinition) => {
    setSelectedName(proxy.name);
    setTest({ name: proxy.name });
    const result = await testTarget(proxy.target, { followRedirects: proxy.followRedirects });
    setTest((current) => (current?.name === proxy.name ? { name: proxy.name, result } : current));
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      void message.success(text);
    } catch {
      void message.info(text);
    }
  };

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space style={{ width: '100%', justifyContent: 'space-between' }} wrap>
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>
            {t('nav.proxy')}
          </Typography.Title>
          <Typography.Text type="secondary">{t('pages.proxy.description')}</Typography.Text>
        </div>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => {
            setEditing(undefined);
            setFormOpen(true);
          }}
        >
          {t('proxy.create')}
        </Button>
      </Space>

      <Collapse
        size="small"
        items={[
          {
            key: 'limits',
            label: t('proxy.limitsTitle'),
            children: (
              <Typography.Paragraph style={{ marginBottom: 0 }}>
                {t('proxy.limits')}
              </Typography.Paragraph>
            ),
          },
          { key: 'cors', label: t('proxy.corsTitle'), children: <CorsHint /> },
          {
            key: 'cli',
            label: t('proxy.cliTitle'),
            children: (
              <>
                <Typography.Paragraph>{t('proxy.cliHint')}</Typography.Paragraph>
                <Typography.Text code copyable>
                  {cliCommand('my-app', 'http://localhost:3000', wsUrl)}
                </Typography.Text>
              </>
            ),
          },
        ]}
      />

      <Table<ProxyDefinition>
        rowKey="name"
        loading={proxies.isLoading}
        dataSource={list}
        pagination={false}
        locale={{ emptyText: t('proxy.empty') }}
        scroll={{ x: 'max-content' }}
        onRow={(p) => ({ onClick: () => setSelectedName(p.name), style: { cursor: 'pointer' } })}
        columns={[
          {
            key: 'select',
            width: 32,
            render: (_, p) => (
              <Radio
                checked={selected?.name === p.name}
                onChange={() => setSelectedName(p.name)}
                aria-label={p.name}
              />
            ),
          },
          {
            key: 'name',
            title: t('proxy.name'),
            render: (_, p) => <Typography.Text strong>{p.name}</Typography.Text>,
          },
          {
            key: 'status',
            title: t('tabs.statusLabel'),
            render: (_, p) => <StatusCell name={p.name} />,
          },
          {
            key: 'url',
            title: t('proxy.url'),
            render: (_, p) => {
              const url = functionUrl(config.data, p.name);
              return url ? (
                <Typography.Text copyable={{ text: url }} style={{ fontSize: 12 }}>
                  <a
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {url} <ExportOutlined />
                  </a>
                </Typography.Text>
              ) : null;
            },
          },
          {
            key: 'target',
            title: t('proxy.target'),
            render: (_, p) => (
              <Typography.Text code style={{ fontSize: 12 }}>
                {p.target}
              </Typography.Text>
            ),
          },
          {
            key: 'autostart',
            title: t('tabs.autostart'),
            render: (_, p) => <AutostartCell proxy={p} />,
          },
          {
            key: 'actions',
            render: (_, p) => (
              <Space size={4} onClick={(e) => e.stopPropagation()}>
                <StartStopButton name={p.name} />
                <Tooltip title={t('proxy.test')}>
                  <Button
                    type="text"
                    size="small"
                    icon={<ThunderboltOutlined />}
                    aria-label={t('proxy.test')}
                    loading={test?.name === p.name && !test.result}
                    onClick={() => void runTest(p)}
                  />
                </Tooltip>
                <Tooltip title={t('proxy.copyCli')}>
                  <Button
                    type="text"
                    size="small"
                    icon={<CodeOutlined />}
                    aria-label={t('proxy.copyCli')}
                    onClick={() => void copy(cliCommand(p.name, p.target, wsUrl))}
                  />
                </Tooltip>
                <Tooltip title={t('proxy.edit')}>
                  <Button
                    type="text"
                    size="small"
                    icon={<EditOutlined />}
                    aria-label={t('proxy.edit')}
                    onClick={() => {
                      setEditing(p);
                      setFormOpen(true);
                    }}
                  />
                </Tooltip>
                <Popconfirm
                  title={t('proxy.deleteConfirm', { name: p.name })}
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

      {selected ? (
        <Card
          size="small"
          title={
            <Space wrap>
              <span>{t('proxy.selected')}</span>
              <Typography.Text strong>{selected.name}</Typography.Text>
              <Typography.Text type="secondary" style={{ fontWeight: 'normal' }}>
                → {selected.target}
              </Typography.Text>
            </Space>
          }
          extra={
            <Typography.Text code copyable style={{ fontSize: 12 }}>
              {cliCommand(selected.name, selected.target, wsUrl)}
            </Typography.Text>
          }
        >
          <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
            {test?.name === selected.name && test.result && (
              <TestResultAlert result={test.result} onClose={() => setTest(undefined)} />
            )}
            <ForwardErrorAlert name={selected.name} />
            <Row gutter={[16, 16]}>
              <Col xs={24} xl={14}>
                <div
                  style={{
                    border: `1px solid ${token.colorBorderSecondary}`,
                    borderRadius: token.borderRadius,
                    padding: 8,
                  }}
                >
                  <LogViewer fixedFilter={{ name: selected.name, kind: 'tab' }} compact />
                </div>
              </Col>
              <Col xs={24} xl={10}>
                <RequestSender target={selected.name} storageKey={`proxy:${selected.name}`} />
              </Col>
            </Row>
          </Space>
        </Card>
      ) : (
        !proxies.isLoading && <Empty description={t('proxy.selectHint')} />
      )}

      <ProxyFormModal
        open={formOpen}
        editing={editing}
        proxyNames={new Set(list.map((p) => p.name))}
        projectNames={new Set((projects.data ?? []).map((p) => p.name))}
        functionNames={new Set((functions.data ?? []).map((f) => f.name))}
        saving={create.isPending || update.isPending}
        onCancel={() => {
          setFormOpen(false);
          setEditing(undefined);
        }}
        onSubmit={onSubmit}
      />
    </Space>
  );
}
