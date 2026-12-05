// Admin API contract (admin server, `admin/`). See docs/architecture.md.

export interface AdminConfig {
  functionsSubdomain: string;
  coreUrl: string;
  /** e.g. `http://{name}.fn.localhost:8000` */
  functionUrlTemplate: string;
  timeoutMs: number;
  functionsDir: string;
}

export interface FunctionInfo {
  name: string;
  entry: 'index.ts' | 'index.js' | null;
  fileCount: number;
  mtime: number | string | null;
}

export interface FileInfo {
  path: string;
  size: number;
  mtime: number | string | null;
}

export interface SendRequest {
  function?: string;
  url?: string;
  method: string;
  path?: string;
  query?: string;
  headers?: Record<string, string>;
  body?: string;
  bodyBase64?: string;
}

export interface SendResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body?: string;
  bodyBase64?: string;
  durationMs: number;
  traceId?: string;
}
