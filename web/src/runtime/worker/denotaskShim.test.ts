import { describe, expect, it } from 'vite-plus/test';
import {
  createShimRuntime,
  encodeResponse,
  formatConsoleArg,
  rehydrateRequest,
  type DenotaskRequest,
  type FromWorkerMessage,
} from './denotaskShim';

const wire = {
  url: 'http://hello.denotask.localhost:4505/path?name=x',
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-a': '1' },
  body: { a: 1 },
  bodyBase64: 'eyJhIjoxfQ==',
};

function setup() {
  const messages: FromWorkerMessage[] = [];
  const rt = createShimRuntime((m) => messages.push(m));
  const fakeConsole = {
    log() {},
    info() {},
    warn() {},
    error() {},
    debug() {},
  } as unknown as Console;
  rt.patchConsole(fakeConsole);
  return { rt, messages, console: fakeConsole };
}

describe('request and response encoding', () => {
  it('rehydrates url and headers', () => {
    const req = rehydrateRequest(wire);
    expect(req.url).toBeInstanceOf(URL);
    expect(req.url.searchParams.get('name')).toBe('x');
    expect(req.headers).toBeInstanceOf(Headers);
    expect(req.headers.get('X-A')).toBe('1');
    expect(req.body).toEqual({ a: 1 });
    expect(req.bodyBase64).toBe(wire.bodyBase64);
  });

  it('encodes binary payloads as base64', () => {
    expect(encodeResponse({ status: 200, payload: new Uint8Array([104, 105]) })).toEqual({
      status: 200,
      payload: 'aGk=',
      encoding: 'base64',
    });
    expect(
      encodeResponse({ status: 200, payload: new Uint8Array([1, 2, 3]).buffer }),
    ).toMatchObject({ payload: 'AQID', encoding: 'base64' });
    expect(encodeResponse({ status: 201, payload: { ok: true } })).toEqual({
      status: 201,
      payload: { ok: true },
    });
    expect(() => encodeResponse('nope')).toThrow(/status/);
  });

  it('formats console arguments', () => {
    expect(formatConsoleArg('a')).toBe('a');
    expect(formatConsoleArg({ a: [1] })).toBe('{"a":[1]}');
    expect(formatConsoleArg(undefined)).toBe('undefined');
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(formatConsoleArg(circular)).toBe('{"self":"[Circular]"}');
    expect(formatConsoleArg(new Error('boom'))).toContain('boom');
  });
});

describe('createShimRuntime', () => {
  it('calls the handler and posts the response', async () => {
    const { rt, messages } = setup();
    let seen: DenotaskRequest | undefined;
    rt.setHandler((req) => {
      seen = req;
      return { status: 200, payload: new TextEncoder().encode('hi') };
    });
    await rt.handle('r1', wire);
    expect(seen?.url.pathname).toBe('/path');
    expect(messages).toEqual([
      {
        type: 'response',
        requestId: 'r1',
        response: { status: 200, payload: 'aGk=', encoding: 'base64' },
      },
    ]);
  });

  it('answers 500 and logs the error when the handler throws or is missing', async () => {
    const { rt, messages } = setup();
    await rt.handle('r0', wire);
    rt.setHandler(async () => {
      throw new Error('kaputt');
    });
    await rt.handle('r1', wire);
    const responses = messages.filter((m) => m.type === 'response');
    expect(responses.map((m) => m.type === 'response' && m.response.status)).toEqual([500, 500]);
    const errors = messages.filter((m) => m.type === 'console');
    expect(errors).toHaveLength(2);
    expect(errors[1]).toMatchObject({ requestId: 'r1', level: 'error' });
    expect((errors[1] as { args: string[] }).args.join(' ')).toContain('kaputt');
  });

  it('attributes console calls to the running request (best effort for concurrency)', async () => {
    const { rt, messages, console: c } = setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    rt.setHandler(async (req) => {
      c.log('sync', req.url.pathname);
      await gate;
      c.info('after await');
      return { status: 200, payload: 'ok' };
    });
    c.log('outside');
    const one = rt.handle('a', wire);
    const two = rt.handle('b', wire);
    release();
    await Promise.all([one, two]);
    const logs = messages.filter((m) => m.type === 'console');
    expect(logs[0]).toMatchObject({ requestId: undefined, args: ['outside'] });
    expect(logs[1]).toMatchObject({ requestId: 'a', args: ['sync', '/path'] });
    expect(logs[2]).toMatchObject({ requestId: 'b', args: ['sync', '/path'] });
    // Two requests in flight after the await: no reliable attribution.
    expect(logs[3]).toMatchObject({ requestId: undefined, level: 'info' });
    expect(logs[4]).toMatchObject({ requestId: undefined, level: 'info' });
    // A single request in flight keeps its attribution after an await.
    messages.length = 0;
    const gate2 = Promise.resolve();
    rt.setHandler(async () => {
      await gate2;
      c.warn('later');
      return { status: 204, payload: undefined };
    });
    await rt.handle('solo', wire);
    expect(messages[0]).toMatchObject({ type: 'console', requestId: 'solo', args: ['later'] });
  });
});
