import Editor, { type EditorProps, type OnMount } from '@monaco-editor/react';
import { Spin } from 'antd';
import { useResolvedTheme } from '../../theme/useResolvedTheme';
import './monacoSetup';

export interface CodeEditorProps {
  value: string;
  onChange?: (value: string) => void;
  /** Used for the model URI and language detection (defaults to TypeScript). */
  path?: string;
  language?: string;
  height?: string | number;
  readOnly?: boolean;
  onMount?: OnMount;
  options?: EditorProps['options'];
  /** Keep the model alive on unmount / path change (models managed by the caller). */
  keepCurrentModel?: boolean;
}

/** Monaco editor wrapper (bundled locally), following the app theme. */
export default function CodeEditor({
  value,
  onChange,
  path,
  language = 'typescript',
  height = '100%',
  readOnly = false,
  onMount,
  options,
  keepCurrentModel = false,
}: CodeEditorProps) {
  const theme = useResolvedTheme();
  return (
    <Editor
      value={value}
      path={path}
      language={language}
      height={height}
      theme={theme === 'dark' ? 'vs-dark' : 'light'}
      loading={<Spin />}
      onChange={(v) => onChange?.(v ?? '')}
      onMount={onMount}
      keepCurrentModel={keepCurrentModel}
      options={{
        readOnly,
        minimap: { enabled: false },
        fontSize: 13,
        tabSize: 2,
        automaticLayout: true,
        scrollBeyondLastLine: false,
        ...options,
      }}
    />
  );
}
