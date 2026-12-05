// Loaded lazily (dynamic import) together with the Monaco chunk.
import {
  JsxEmit,
  ModuleKind,
  ModuleResolutionKind,
  ScriptTarget,
  javascriptDefaults,
  typescriptDefaults,
} from 'monaco-editor/languages/features/typescript/register';
import { languageForPath } from '../../lib/paths';
import { monaco } from './monacoSetup';

let configured = false;
let typesLib: { dispose(): void } | undefined;

/** Deno-style imports (`npm:`, `jsr:`, URLs) are typed as `any` instead of erroring. */
const AMBIENT_MODULES = `
declare module 'npm:*';
declare module 'jsr:*';
declare module 'node:*';
declare module 'https://*';
declare module 'http://*';
`;

/** Compiler setup for function code: ESM, `.ts` extension imports, all models synced. */
export function configureTypeScript(): void {
  if (configured) return;
  configured = true;
  for (const defaults of [typescriptDefaults, javascriptDefaults]) {
    defaults.setCompilerOptions({
      target: ScriptTarget.ESNext,
      module: ModuleKind.ESNext,
      moduleResolution: ModuleResolutionKind.NodeJs,
      allowImportingTsExtensions: true,
      allowNonTsExtensions: true,
      allowJs: true,
      checkJs: false,
      noEmit: true,
      strict: true,
      esModuleInterop: true,
      resolveJsonModule: true,
      skipLibCheck: true,
      jsx: JsxEmit.Preserve,
      lib: ['esnext', 'dom', 'dom.iterable'],
    });
    // Make files that are not open in an editor visible to the TS worker (relative imports).
    defaults.setEagerModelSync(true);
  }
  typescriptDefaults.addExtraLib(AMBIENT_MODULES, 'file:///types/ambient-modules.d.ts');
}

/** Registers the `denotask` module declarations from `/api/types` (replaces earlier ones). */
export function setDenotaskTypes(dts: string): void {
  configureTypeScript();
  typesLib?.dispose();
  typesLib = typescriptDefaults.addExtraLib(dts, 'file:///types/denotask.d.ts');
}

function modelsOf(uriRoot: string) {
  const prefix = uriRoot;
  return monaco.editor.getModels().filter((m) => m.uri.toString(true).startsWith(prefix));
}

/**
 * Creates/updates one Monaco model per file of a workspace below `uriRoot` (so relative imports
 * resolve) and disposes models of files that no longer exist.
 */
export function syncWorkspaceModels(uriRoot: string, files: Record<string, string>): void {
  configureTypeScript();
  const wanted = new Set<string>();
  let changedFileSet = false;
  for (const [path, content] of Object.entries(files)) {
    const uri = monaco.Uri.parse(`${uriRoot}${path}`);
    wanted.add(uri.toString(true));
    const model = monaco.editor.getModel(uri);
    if (!model) {
      monaco.editor.createModel(content, languageForPath(path), uri);
      changedFileSet = true;
    } else if (model.getValue() !== content) {
      model.pushEditOperations(
        [],
        [{ range: model.getFullModelRange(), text: content }],
        () => null,
      );
    }
  }
  for (const model of modelsOf(uriRoot)) {
    if (!wanted.has(model.uri.toString(true))) {
      model.dispose();
      changedFileSet = true;
    }
  }
  // Re-validate open files: imports may resolve (or break) now.
  if (changedFileSet) revalidate();
}

let revalidateTimer: ReturnType<typeof setTimeout> | undefined;
function revalidate() {
  clearTimeout(revalidateTimer);
  revalidateTimer = setTimeout(() => {
    for (const defaults of [typescriptDefaults, javascriptDefaults]) {
      defaults.setDiagnosticsOptions(defaults.getDiagnosticsOptions());
    }
  }, 100);
}

export function disposeWorkspaceModels(uriRoot: string): void {
  for (const model of modelsOf(uriRoot)) model.dispose();
}
