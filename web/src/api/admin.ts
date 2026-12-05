import { fetchJson, fetchText } from '../lib/api';
import { encodeFilePath } from '../lib/paths';
import type {
  AdminConfig,
  FileInfo,
  FunctionInfo,
  SendRequest,
  SendResponse,
} from '../types/admin';

/** Plain admin API calls (see the contract in docs/architecture.md). */

const fn = (name: string) => `/api/functions/${encodeURIComponent(name)}`;
const file = (name: string, path: string) => `${fn(name)}/files/${encodeFilePath(path)}`;

export const adminApi = {
  config: () => fetchJson<AdminConfig>('/api/config'),
  types: () => fetchText('/api/types'),

  listFunctions: () => fetchJson<FunctionInfo[]>('/api/functions'),
  createFunction: (name: string) =>
    fetchJson<{ name: string }>('/api/functions', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),
  deleteFunction: (name: string) => fetchJson<void>(fn(name), { method: 'DELETE' }),

  listFiles: (name: string) => fetchJson<FileInfo[]>(`${fn(name)}/files`),
  readFile: (name: string, path: string) => fetchText(file(name, path)),
  writeFile: (name: string, path: string, content: string) =>
    fetchJson<FileInfo>(file(name, path), {
      method: 'PUT',
      body: content,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    }),
  deleteFile: (name: string, path: string) =>
    fetchJson<void>(file(name, path), { method: 'DELETE' }),
  renameFile: (name: string, path: string, newPath: string) =>
    fetchJson<{ path: string }>(`${file(name, path)}?renameTo=${encodeURIComponent(newPath)}`, {
      method: 'POST',
    }),

  send: (request: SendRequest) =>
    fetchJson<SendResponse>('/api/send', { method: 'POST', body: JSON.stringify(request) }),
};

/** Fills `{name}` in the function URL template from `/api/config`. */
export function functionUrl(config: AdminConfig | undefined, name: string): string | undefined {
  return config?.functionUrlTemplate?.replaceAll('{name}', name);
}
