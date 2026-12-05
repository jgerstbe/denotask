import { describe, expect, it } from 'vite-plus/test';
import {
  base64ByteLength,
  bytesToBase64,
  classifyBody,
  formatBytes,
  headerValue,
  hexDump,
  prettyJson,
  statusClass,
  statusColor,
} from './body';

const b64 = (s: string) => bytesToBase64(new TextEncoder().encode(s));

describe('body helpers', () => {
  it('computes base64 byte length', () => {
    expect(base64ByteLength('')).toBe(0);
    expect(base64ByteLength(b64('a'))).toBe(1);
    expect(base64ByteLength(b64('ab'))).toBe(2);
    expect(base64ByteLength(b64('abc'))).toBe(3);
    expect(base64ByteLength(bytesToBase64(new Uint8Array(1000)))).toBe(1000);
  });

  it('looks up headers case-insensitively', () => {
    expect(headerValue({ 'Content-Type': 'text/html' }, 'content-type')).toBe('text/html');
    expect(headerValue(undefined, 'x')).toBeUndefined();
  });

  it('pretty prints JSON only for JSON', () => {
    expect(prettyJson('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(prettyJson('hello')).toBeUndefined();
    expect(prettyJson('{broken')).toBeUndefined();
  });

  it('classifies bodies', () => {
    expect(classifyBody({})).toEqual({ kind: 'empty' });
    expect(classifyBody({ text: '' })).toEqual({ kind: 'empty' });
    expect(
      classifyBody({ text: '{"a":1}', contentType: 'application/json; charset=utf-8' }),
    ).toEqual({
      kind: 'json',
      text: '{\n  "a": 1\n}',
    });
    expect(classifyBody({ text: '{"a":1}', contentType: 'text/html' }).kind).toBe('text');
    expect(classifyBody({ text: 'plain', contentType: 'text/plain' })).toEqual({
      kind: 'text',
      text: 'plain',
    });
    expect(classifyBody({ json: { a: [1] } })).toEqual({
      kind: 'json',
      text: '{\n  "a": [\n    1\n  ]\n}',
    });
    expect(classifyBody({ json: 'just text' })).toEqual({ kind: 'text', text: 'just text' });
  });

  it('classifies base64 bodies as image, text or binary', () => {
    const img = classifyBody({ base64: 'iVBORw0KGgo=', contentType: 'image/png' });
    expect(img).toEqual({
      kind: 'image',
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      bytes: 8,
      mime: 'image/png',
    });
    expect(classifyBody({ base64: b64('hello'), contentType: 'text/plain' })).toEqual({
      kind: 'text',
      text: 'hello',
    });
    const bin = classifyBody({ base64: bytesToBase64(new Uint8Array([0, 1, 255])) });
    expect(bin.kind).toBe('binary');
    if (bin.kind === 'binary') {
      expect(bin.bytes).toBe(3);
      expect(bin.hex).toContain('00 01 ff');
    }
  });

  it('hex dumps with ascii column and cut-off note', () => {
    const dump = hexDump(new TextEncoder().encode('ABCDEFGHIJKLMNOPQ'), 16);
    expect(dump.split('\n')[0]).toBe(
      '00000000  41 42 43 44 45 46 47 48 49 4a 4b 4c 4d 4e 4f 50  ABCDEFGHIJKLMNOP',
    );
    expect(dump).toContain('1 more bytes');
  });

  it('maps statuses', () => {
    expect(statusClass(204)).toBe('2xx');
    expect(statusClass(302)).toBe('3xx');
    expect(statusClass(404)).toBe('4xx');
    expect(statusClass(504)).toBe('5xx');
    expect(statusColor(500)).toBe('error');
    expect(statusColor(undefined)).toBe('default');
    expect(formatBytes(2048)).toBe('2.0 KB');
  });
});
