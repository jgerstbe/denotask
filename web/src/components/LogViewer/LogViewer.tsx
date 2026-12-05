import {
  ClearOutlined,
  CodeOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
} from '@ant-design/icons';
import { useSelector } from '@tanstack/react-store';
import { Badge, Button, Input, Select, Space, Table, Tag, Tooltip, Typography, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDuration, statusColor } from '../../lib/body';
import { selectTraces, type LogFilter, type StatusFilter } from '../../logs/logFilter';
import { clearLogs, logStore, tracePath, type TraceEntry } from '../../logs/logStore';
import { formatTime } from './format';
import { TraceDetails } from './TraceDetails';

export interface LogViewerProps {
  /** Fixed filter (e.g. the current function); the matching filter controls are hidden. */
  fixedFilter?: Pick<LogFilter, 'name' | 'kind'>;
  /** Smaller layout for embedded panels. */
  compact?: boolean;
  /** Table body height (scroll); defaults to auto. */
  scrollY?: number | string;
}

const STATUS_OPTIONS: StatusFilter[] = ['2xx', '3xx', '4xx', '5xx', 'pending', 'console'];

/** Live log table (grouped by trace) with filters, pause/clear and expandable details. */
export function LogViewer({ fixedFilter, compact = false, scrollY }: LogViewerProps) {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const live = useSelector(logStore, (s) => s.traces);
  const [frozen, setFrozen] = useState<TraceEntry[] | null>(null);
  const [name, setName] = useState<string>();
  const [kind, setKind] = useState<'task' | 'tab'>();
  const [status, setStatus] = useState<StatusFilter[]>([]);
  const [text, setText] = useState('');
  const [expanded, setExpanded] = useState<string[]>([]);

  const traces = frozen ?? live;
  const filterName = fixedFilter?.name ?? name;
  const filterKind = fixedFilter?.kind ?? kind;
  const rows = useMemo(
    () => selectTraces(traces, { name: filterName, kind: filterKind, status, text }),
    [traces, filterName, filterKind, status, text],
  );
  const names = useMemo(() => [...new Set(live.map((tr) => tr.target.name))].sort(), [live]);
  const newWhilePaused = frozen ? Math.max(0, live.length - frozen.length) : 0;

  const columns: ColumnsType<TraceEntry> = [
    {
      key: 'time',
      title: t('logs.time'),
      width: 110,
      render: (_, tr) => (
        <Typography.Text style={{ fontFamily: 'monospace', fontSize: 12 }}>
          {formatTime(tr.ts)}
        </Typography.Text>
      ),
    },
    ...(fixedFilter?.name
      ? []
      : [
          {
            key: 'target',
            title: t('logs.target'),
            width: 180,
            ellipsis: true,
            render: (_: unknown, tr: TraceEntry) => (
              <Space size={4}>
                <Tag color={tr.target.kind === 'task' ? 'blue' : 'purple'}>
                  {t(`logs.kind.${tr.target.kind}`)}
                </Tag>
                <span>{tr.target.name}</span>
              </Space>
            ),
          },
        ]),
    {
      key: 'method',
      title: t('logs.method'),
      width: 90,
      render: (_, tr) =>
        tr.standalone ? (
          <Tag icon={<CodeOutlined />}>{t('logs.consoleShort')}</Tag>
        ) : (
          <Typography.Text strong style={{ fontSize: 12 }}>
            {tr.request?.method ?? '–'}
          </Typography.Text>
        ),
    },
    {
      key: 'path',
      title: t('logs.path'),
      ellipsis: true,
      render: (_, tr) =>
        tr.standalone ? (
          <Typography.Text type="secondary" style={{ fontFamily: 'monospace', fontSize: 12 }}>
            {tr.console[tr.console.length - 1]?.args.join(' ')}
          </Typography.Text>
        ) : (
          <Typography.Text style={{ fontFamily: 'monospace', fontSize: 12 }}>
            {tracePath(tr) ?? tr.traceId}
          </Typography.Text>
        ),
    },
    {
      key: 'status',
      title: t('logs.status'),
      width: 80,
      render: (_, tr) =>
        tr.standalone ? null : tr.response ? (
          <Tag color={statusColor(tr.response.status)}>{tr.response.status}</Tag>
        ) : (
          <Tag>{t('logs.pendingShort')}</Tag>
        ),
    },
    {
      key: 'duration',
      title: t('logs.duration'),
      width: 90,
      align: 'right',
      render: (_, tr) => (tr.standalone ? null : formatDuration(tr.response?.durationMs)),
    },
    {
      key: 'console',
      width: 56,
      align: 'right',
      render: (_, tr) => {
        if (tr.standalone || !tr.console.length) return null;
        const hasError = tr.console.some((l) => l.level === 'error');
        const hasWarn = tr.console.some((l) => l.level === 'warn');
        return (
          <Tooltip title={t('logs.consoleLines', { count: tr.console.length })}>
            <Badge
              count={tr.console.length}
              size="small"
              color={
                hasError ? token.colorError : hasWarn ? token.colorWarning : token.colorTextTertiary
              }
            />
          </Tooltip>
        );
      },
    },
  ];

  return (
    <Space orientation="vertical" size={compact ? 4 : 8} style={{ width: '100%' }}>
      <Space wrap size={compact ? 4 : 8}>
        {!fixedFilter?.name && (
          <Select
            allowClear
            showSearch
            size={compact ? 'small' : 'middle'}
            placeholder={t('logs.filterTarget')}
            style={{ minWidth: 160 }}
            value={name}
            onChange={setName}
            options={names.map((n) => ({ value: n, label: n }))}
          />
        )}
        {!fixedFilter?.kind && !fixedFilter?.name && (
          <Select
            allowClear
            size={compact ? 'small' : 'middle'}
            placeholder={t('logs.filterKind')}
            style={{ minWidth: 120 }}
            value={kind}
            onChange={setKind}
            options={[
              { value: 'task', label: t('logs.kind.task') },
              { value: 'tab', label: t('logs.kind.tab') },
            ]}
          />
        )}
        <Select
          mode="multiple"
          allowClear
          size={compact ? 'small' : 'middle'}
          placeholder={t('logs.filterStatus')}
          style={{ minWidth: 160 }}
          value={status}
          onChange={setStatus}
          options={STATUS_OPTIONS.map((s) => ({
            value: s,
            label:
              s === 'pending'
                ? t('logs.pendingShort')
                : s === 'console'
                  ? t('logs.consoleShort')
                  : s,
          }))}
        />
        <Input.Search
          allowClear
          size={compact ? 'small' : 'middle'}
          placeholder={t('logs.search')}
          style={{ width: 200 }}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <Badge count={newWhilePaused} size="small" overflowCount={999}>
          <Button
            size={compact ? 'small' : 'middle'}
            icon={frozen ? <PlayCircleOutlined /> : <PauseCircleOutlined />}
            onClick={() => setFrozen(frozen ? null : live)}
          >
            {frozen ? t('logs.resume') : t('logs.pause')}
          </Button>
        </Badge>
        <Button
          size={compact ? 'small' : 'middle'}
          icon={<ClearOutlined />}
          onClick={() => {
            const fixed = fixedFilter;
            clearLogs(
              fixed?.name || fixed?.kind
                ? (tr) =>
                    (!fixed.name || tr.target.name === fixed.name) &&
                    (!fixed.kind || tr.target.kind === fixed.kind)
                : undefined,
            );
            setFrozen(null);
            setExpanded([]);
          }}
        >
          {t('logs.clear')}
        </Button>
        <Typography.Text type="secondary">
          {t('logs.count', { count: rows.length })}
        </Typography.Text>
      </Space>
      <Table<TraceEntry>
        size="small"
        rowKey="id"
        columns={columns}
        dataSource={rows}
        scroll={{ x: compact ? 640 : undefined, y: scrollY }}
        pagination={{
          defaultPageSize: compact ? 20 : 50,
          size: 'small',
          showSizeChanger: !compact,
          hideOnSinglePage: true,
        }}
        locale={{ emptyText: t('logs.empty') }}
        expandable={{
          expandedRowKeys: expanded,
          onExpandedRowsChange: (keys) => setExpanded(keys as string[]),
          expandedRowRender: (tr) => <TraceDetails trace={tr} />,
          expandRowByClick: true,
        }}
      />
    </Space>
  );
}
