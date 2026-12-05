import { describe, expect, it } from 'vite-plus/test';
import { WS_BEARER_PREFIX, WS_SUBPROTOCOL, wsProtocols, wsUrl } from './ws';

describe('wsUrl', () => {
  it('never puts the API key into the URL', () => {
    expect(wsUrl('/logs')).not.toContain('bearerToken');
    expect(wsUrl('/ws', { x: '1' })).toMatch(/^wss?:\/\/.+\/ws\?x=1$/);
  });
});

describe('wsProtocols', () => {
  it('offers the subprotocol and the key as base64url entry (same as api/protocol.ts)', () => {
    // Vectors from wsAuthProtocols() in api/protocol.ts.
    expect(wsProtocols('2CBF/+x=ä 🙂')).toEqual([
      WS_SUBPROTOCOL,
      `${WS_BEARER_PREFIX}MkNCRi8reD3DpCDwn5mC`,
    ]);
    expect(wsProtocols('??>')[1]).toBe(`${WS_BEARER_PREFIX}Pz8-`);
    expect(wsProtocols('???')[1]).toBe(`${WS_BEARER_PREFIX}Pz8_`);
  });

  it('only uses characters allowed in Sec-WebSocket-Protocol', () => {
    for (const entry of wsProtocols('a/b+c=d ä')) expect(entry).toMatch(/^[A-Za-z0-9._-]+$/);
  });

  it('offers nothing without a key', () => {
    expect(wsProtocols('')).toEqual([]);
  });
});
