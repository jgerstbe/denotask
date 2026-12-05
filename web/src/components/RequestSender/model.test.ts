import { describe, expect, it } from 'vite-plus/test';
import { buildSendRequest, defaultSenderState, type SenderState } from './model';

const state = (patch: Partial<SenderState>): SenderState => ({ ...defaultSenderState(), ...patch });

describe('buildSendRequest', () => {
  it('builds a minimal GET', () => {
    expect(
      buildSendRequest(state({ path: 'items', query: '?a=1' }), { function: 'hello' }),
    ).toEqual({
      function: 'hello',
      method: 'GET',
      path: '/items',
      query: 'a=1',
    });
  });

  it('skips bodies for GET and disabled/empty headers', () => {
    const req = buildSendRequest(
      state({
        bodyMode: 'json',
        bodyText: '{}',
        headers: [
          { key: 'X-A', value: '1', enabled: true },
          { key: 'X-B', value: '2', enabled: false },
          { key: ' ', value: '3', enabled: true },
        ],
      }),
      { function: 'f' },
    );
    expect(req.body).toBeUndefined();
    expect(req.headers).toEqual({ 'X-A': '1' });
  });

  it('adds JSON body and content type unless set', () => {
    const req = buildSendRequest(state({ method: 'post', bodyMode: 'json', bodyText: '{"a":1}' }), {
      url: 'http://x',
    });
    expect(req).toMatchObject({ url: 'http://x', method: 'POST', body: '{"a":1}' });
    expect(req.headers).toEqual({ 'Content-Type': 'application/json' });

    const custom = buildSendRequest(
      state({
        method: 'PUT',
        bodyMode: 'text',
        bodyText: 'x',
        headers: [{ key: 'content-type', value: 'text/csv', enabled: true }],
      }),
      { function: 'f' },
    );
    expect(custom.headers).toEqual({ 'content-type': 'text/csv' });
  });

  it('sends files as bodyBase64', () => {
    const req = buildSendRequest(
      state({
        method: 'POST',
        bodyMode: 'file',
        file: { name: 'a.png', type: 'image/png', size: 3, base64: 'AAEC' },
      }),
      { function: 'f' },
    );
    expect(req.bodyBase64).toBe('AAEC');
    expect(req.body).toBeUndefined();
    expect(req.headers).toEqual({ 'Content-Type': 'image/png' });
  });
});
