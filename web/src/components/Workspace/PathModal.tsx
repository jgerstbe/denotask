import { Form, Input, Modal } from 'antd';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { normalizeFilePath, validateFilePath } from '../../lib/paths';

export interface PathModalProps {
  open: boolean;
  title: string;
  initial: string;
  /** Returns an error message when the (normalized) path is not acceptable, e.g. already taken. */
  conflict?: (path: string) => string | undefined;
  /** Accept hidden (`.`-prefixed) segments (see `WorkspaceStorage.allowHiddenPaths`). */
  allowHidden?: boolean;
  onSubmit: (path: string) => Promise<void> | void;
  onCancel: () => void;
}

/** Asks for a relative file/folder path with validation. */
export function PathModal({
  open,
  title,
  initial,
  conflict,
  allowHidden,
  onSubmit,
  onCancel,
}: PathModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<{ path: string }>();

  // The form instance outlives the dialog (it is reused for new file, new folder and rename), and
  // its store keeps the previous value across `destroyOnHidden`, so `initialValues` alone would show
  // the path of the previous dialog. Set the value (and clear old errors) whenever it opens.
  useEffect(() => {
    if (open) form.setFields([{ name: 'path', value: initial, errors: [] }]);
  }, [open, initial, form]);

  return (
    <Modal
      open={open}
      title={title}
      okText={t('common.ok')}
      cancelText={t('common.cancel')}
      onOk={() => form.submit()}
      onCancel={onCancel}
      destroyOnHidden
    >
      <Form
        form={form}
        layout="vertical"
        preserve={false}
        initialValues={{ path: initial }}
        onFinish={async ({ path }) => {
          try {
            await onSubmit(normalizeFilePath(path));
          } catch (err) {
            form.setFields([
              { name: 'path', errors: [err instanceof Error ? err.message : String(err)] },
            ]);
          }
        }}
      >
        <Form.Item
          name="path"
          label={t('files.path')}
          extra={t('files.pathHelp')}
          rules={[
            {
              validator: (_, value: string = '') => {
                const path = normalizeFilePath(value);
                const error = validateFilePath(path, { allowHidden });
                if (error) return Promise.reject(new Error(t(`validation.path.${error}`)));
                const taken = conflict?.(path);
                return taken ? Promise.reject(new Error(taken)) : Promise.resolve();
              },
            },
          ]}
        >
          <Input autoFocus autoComplete="off" spellCheck={false} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
