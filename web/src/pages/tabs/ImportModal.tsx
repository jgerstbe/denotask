import { App, Modal, Select, Table, Tag, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useErrorText } from '../../components/ApiErrorAlert';
import { createProject } from '../../projects/projectDb';
import { planImport, type ConflictAction, type ImportedProject } from '../../projects/zip';

export interface ImportModalProps {
  /** Parsed zip content; `null` closes the modal. */
  projects: ImportedProject[] | null;
  existing: ReadonlySet<string>;
  onClose: () => void;
  /** Names under which projects were stored. */
  onImported: (names: string[]) => void;
}

/** Zip import with a conflict choice (rename / overwrite / skip) per existing project. */
export function ImportModal({ projects, existing, onClose, onImported }: ImportModalProps) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const errorText = useErrorText();
  const [actions, setActions] = useState<Record<string, ConflictAction>>({});
  const [busy, setBusy] = useState(false);
  const list = projects ?? [];
  const steps = planImport(list, existing, actions);
  const targetOf = new Map(steps.map((s) => [s.project, s]));

  const onOk = async () => {
    setBusy(true);
    const stored: string[] = [];
    try {
      for (const step of steps) {
        await createProject(step.targetName, {
          files: step.project.files,
          autostart: step.project.autostart,
          createdAt: step.project.createdAt,
          overwrite: step.overwrite,
        });
        stored.push(step.targetName);
      }
      setActions({});
      onImported(stored);
    } catch (err) {
      void message.error(t('tabs.importFailed', { error: errorText(err) }));
      if (stored.length) onImported(stored);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={projects !== null}
      title={t('tabs.importTitle')}
      okText={t('tabs.importOk', { count: steps.length })}
      okButtonProps={{ disabled: !steps.length }}
      cancelText={t('common.cancel')}
      confirmLoading={busy}
      onOk={() => void onOk()}
      onCancel={() => {
        setActions({});
        onClose();
      }}
      width={640}
      destroyOnHidden
    >
      <Table<ImportedProject>
        size="small"
        pagination={false}
        rowKey={(p) => `${p.name}:${list.indexOf(p)}`}
        dataSource={list}
        columns={[
          { key: 'name', title: t('functions.name'), render: (_, p) => p.name },
          {
            key: 'files',
            title: t('functions.files'),
            render: (_, p) => Object.keys(p.files).length,
          },
          {
            key: 'action',
            title: t('tabs.importAction'),
            render: (_, p) =>
              existing.has(p.name) ? (
                <Select<ConflictAction>
                  size="small"
                  style={{ width: 150 }}
                  value={actions[p.name] ?? 'rename'}
                  onChange={(value) => setActions((prev) => ({ ...prev, [p.name]: value }))}
                  options={(['rename', 'overwrite', 'skip'] as const).map((value) => ({
                    value,
                    label: t(`tabs.conflict.${value}`),
                  }))}
                />
              ) : (
                <Tag color="success">{t('tabs.conflict.new')}</Tag>
              ),
          },
          {
            key: 'target',
            title: t('tabs.importTarget'),
            render: (_, p) => {
              const step = targetOf.get(p);
              if (!step) return <Typography.Text type="secondary">–</Typography.Text>;
              return (
                <Typography.Text type={step.overwrite ? 'warning' : undefined}>
                  {step.targetName}
                </Typography.Text>
              );
            },
          },
        ]}
      />
    </Modal>
  );
}
