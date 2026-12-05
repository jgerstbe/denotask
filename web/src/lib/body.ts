/** Helpers to classify and render HTTP bodies (request sender responses, log entries). */

export type BodyView =
  | { kind: 'empty' }
  | { kind: 'json'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'image'; dataUrl: string; bytes: number; mime: string }
  | { kind: 'binary'; bytes: number; hex: string; mime?: string };

export interface BodyInput {
  /** Text body (may be JSON text). */
  text?: string;
  /** Already parsed JSON value (log request bodies). */
  json?: unknown;
  /** Raw bytes as base64. */
  base64?: string;
  contentType?: string;
}

/** Case-insensitive header lookup. */
export function headerValue(
  headers: Record<string, string> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

export function mimeOf(contentType: string | undefined): string {
  return (contentType ?? '').split(';')[0]!.trim().toLowerCase();
}

export function isJsonMime(mime: string): boolean {
  return mime === 'application/json' || mime.endsWith('+json');
}

export function isTextMime(mime: string): boolean {
  return (
    mime.startsWith('text/') ||
    isJsonMime(mime) ||
    mime.endsWith('+xml') ||
    ['application/xml', 'application/javascript', 'application/x-www-form-urlencoded'].includes(
      mime,
    )
  );
}

/** Byte length of base64 data without decoding it. */
export function base64ByteLength(b64: string): number {
  const clean = b64.replace(/[\s]/g, '');
  if (!clean) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.floor((clean.length * 3) / 4) - padding;
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64.replace(/\s/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/** Classic hex dump: offset, 16 hex bytes, ASCII column. Cut after `max` bytes. */
export function hexDump(bytes: Uint8Array, max = 512): string {
  const lines: string[] = [];
  const end = Math.min(bytes.length, max);
  for (let offset = 0; offset < end; offset += 16) {
    const row = bytes.subarray(offset, Math.min(offset + 16, end));
    const hex = [...row].map((b) => b.toString(16).padStart(2, '0')).join(' ');
    const ascii = [...row].map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.'));
    lines.push(`${offset.toString(16).padStart(8, '0')}  ${hex.padEnd(47)}  ${ascii.join('')}`);
  }
  if (bytes.length > end) lines.push(`… ${bytes.length - end} more bytes`);
  return lines.join('\n');
}

/** Pretty prints JSON text; returns `undefined` when it is not JSON. */
export function prettyJson(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed || !/^[[{"\d-]|^(true|false|null)$/.test(trimmed)) return undefined;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return undefined;
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Decodes base64 as UTF-8 text, or `undefined` if the bytes are not valid UTF-8. */
export function tryDecodeUtf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** Decides how to show a body: pretty JSON, text, image preview or hex dump. */
export function classifyBody(input: BodyInput): BodyView {
  const mime = mimeOf(input.contentType);
  if (input.json !== undefined && typeof input.json !== 'string') {
    return { kind: 'json', text: JSON.stringify(input.json, null, 2) };
  }
  const text = typeof input.json === 'string' ? input.json : input.text;
  if (text !== undefined) {
    if (text === '') return { kind: 'empty' };
    const pretty = prettyJson(text);
    if (pretty !== undefined && (!mime || isJsonMime(mime) || mime === 'text/plain')) {
      return { kind: 'json', text: pretty };
    }
    return { kind: 'text', text };
  }
  if (input.base64 !== undefined) {
    const bytes = base64ByteLength(input.base64);
    if (bytes === 0) return { kind: 'empty' };
    if (mime.startsWith('image/')) {
      return { kind: 'image', dataUrl: `data:${mime};base64,${input.base64}`, bytes, mime };
    }
    const raw = base64ToBytes(input.base64);
    if (isTextMime(mime)) {
      const decoded = tryDecodeUtf8(raw);
      if (decoded !== undefined) return classifyBody({ text: decoded, contentType: mime });
    }
    return { kind: 'binary', bytes, hex: hexDump(raw), mime: mime || undefined };
  }
  return { kind: 'empty' };
}

export type StatusClass = '1xx' | '2xx' | '3xx' | '4xx' | '5xx';

export function statusClass(status: number): StatusClass {
  if (status >= 500) return '5xx';
  if (status >= 400) return '4xx';
  if (status >= 300) return '3xx';
  if (status >= 200) return '2xx';
  return '1xx';
}

/** antd Tag color per status class. */
export function statusColor(status: number | undefined): string {
  if (status === undefined) return 'default';
  switch (statusClass(status)) {
    case '2xx':
      return 'success';
    case '3xx':
      return 'processing';
    case '4xx':
      return 'warning';
    case '5xx':
      return 'error';
    default:
      return 'default';
  }
}

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined) return '–';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}
