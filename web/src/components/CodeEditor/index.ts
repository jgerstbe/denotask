import { lazy } from 'react';

export type { CodeEditorProps } from './CodeEditor';

/** Lazily loaded so Monaco lands in its own chunk. Wrap usages in <Suspense>. */
export const CodeEditor = lazy(() => import('./CodeEditor'));

export { functionFileUri, workspaceUriRoot } from './uri';

/** Loads the Monaco project helpers (models, compiler options, extra libs) lazily. */
export const loadMonacoProject = () => import('./monacoProject');
