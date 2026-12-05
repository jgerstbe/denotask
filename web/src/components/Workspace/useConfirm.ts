import { App } from 'antd';

/** Promise-based confirm dialog (resolves `true` on OK). */
export function useConfirm() {
  const { modal } = App.useApp();
  return (title: string, content: string, okText: string) =>
    new Promise<boolean>((resolve) => {
      modal.confirm({
        title,
        content,
        okText,
        okButtonProps: { danger: true },
        onOk: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });
}
