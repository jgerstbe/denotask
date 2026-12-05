import { Store } from '@tanstack/react-store';
import { readJson, writeJson } from '../lib/storage';

export interface EditorPrefs {
  formatOnSave: boolean;
  /** Show the request sender panel on the function page. */
  showSender: boolean;
  /** Show the log panel on the function page. */
  showLogs: boolean;
}

const KEY = 'denotask.editor';

function load(): EditorPrefs {
  const stored = readJson<Partial<EditorPrefs>>(KEY) ?? {};
  return {
    formatOnSave: stored.formatOnSave === true,
    showSender: stored.showSender !== false,
    showLogs: stored.showLogs !== false,
  };
}

export const editorPrefsStore = new Store<EditorPrefs>(load());
editorPrefsStore.subscribe((state) => writeJson(KEY, state));

export function updateEditorPrefs(patch: Partial<EditorPrefs>): void {
  editorPrefsStore.setState((prev) => ({ ...prev, ...patch }));
}
