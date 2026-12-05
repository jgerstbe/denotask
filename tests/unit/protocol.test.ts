import { assertEquals, assertRejects } from '@std/assert';
import {
  BodyTooLargeError,
  LOG_BODY_LIMIT,
  requestForLog,
  responseForLog,
  toHttpResponse,
  toWireRequest,
} from '../../api/protocol.ts';

const URL_ = new URL('http://echo.denotask.localhost/path?q=1');

function post(body: BodyInit, contentType?: string) {
  const headers = contentType ? { 'content-type': contentType } : undefined;
  return new Request(URL_, { method: 'POST', body, headers });
}

Deno.test('toWireRequest keeps method, url and headers as plain values', async () => {
  const wire = await toWireRequest(
    new Request(URL_, { method: 'OPTIONS', headers: { 'X-A': 'b' } }),
    URL_,
  );
  assertEquals(wire, { url: URL_.href, method: 'OPTIONS', headers: { 'x-a': 'b' } });
});

Deno.test('toWireRequest parses JSON and falls back to text for invalid JSON', async () => {
  assertEquals((await toWireRequest(post('{"a":1}', 'application/json'), URL_)).body, { a: 1 });
  assertEquals((await toWireRequest(post('{"a":1}', 'application/ld+json'), URL_)).body, {
    a: 1,
  });
  const invalid = await toWireRequest(post('{nope', 'application/json; charset=utf-8'), URL_);
  assertEquals(invalid.body, '{nope');
  assertEquals(invalid.bodyBase64, btoa('{nope'));
});

Deno.test('toWireRequest gives text bodies as string and binary only as base64', async () => {
  assertEquals(
    (await toWireRequest(post('a=1&b=2', 'application/x-www-form-urlencoded'), URL_))
      .body,
    'a=1&b=2',
  );
  const bytes = new Uint8Array([0, 255, 0xc3, 0x28]);
  const binary = await toWireRequest(post(bytes, 'application/octet-stream'), URL_);
  assertEquals(binary.body, undefined);
  assertEquals(Uint8Array.fromBase64(binary.bodyBase64!), bytes);
  // Without content type: JSON if possible, else UTF-8 text, else base64 only.
  // (string bodies would get a text/plain content type from the Request constructor)
  const utf8 = (text: string) => new TextEncoder().encode(text);
  assertEquals((await toWireRequest(post(utf8('[1]')), URL_)).body, [1]);
  assertEquals((await toWireRequest(post(utf8('plain')), URL_)).body, 'plain');
  assertEquals((await toWireRequest(post(bytes), URL_)).body, undefined);
});

Deno.test('toHttpResponse keeps mime/status/payload semantics', async () => {
  const json = toHttpResponse({ status: 201, payload: { a: 1 } }, 'trace', 'text/html');
  assertEquals(json.status, 201);
  assertEquals(json.headers.get('content-type'), 'application/json; charset=utf-8');
  assertEquals(json.headers.get('x-denotask-trace-id'), 'trace');
  assertEquals(await json.text(), '{"a":1}');

  const html = toHttpResponse({ status: 200, payload: '<b>' }, 'trace', 'text/html; charset=utf-8');
  assertEquals(html.headers.get('content-type'), 'text/html; charset=utf-8');
  const plain = toHttpResponse({ status: 200, mime: 'text/csv', payload: 'a' }, 't', 'text/html');
  assertEquals(plain.headers.get('content-type'), 'text/csv');
});

Deno.test('toHttpResponse decodes base64 payloads and applies headers', async () => {
  const response = toHttpResponse(
    {
      status: 200,
      payload: new Uint8Array([1, 2, 3]).toBase64(),
      encoding: 'base64',
      headers: { 'content-type': 'image/png', 'x-custom': 'yes' },
    },
    'trace',
    'text/plain',
  );
  assertEquals(response.headers.get('content-type'), 'image/png');
  assertEquals(response.headers.get('x-custom'), 'yes');
  assertEquals(new Uint8Array(await response.arrayBuffer()), new Uint8Array([1, 2, 3]));
});

Deno.test('toHttpResponse sends array headers once per value and allows no payload', async () => {
  const response = toHttpResponse(
    { status: 302, headers: { 'set-cookie': ['a=1', 'b=2'], location: '/next' } },
    'trace',
    'text/plain',
  );
  assertEquals(response.status, 302);
  assertEquals(response.headers.getSetCookie(), ['a=1', 'b=2']);
  assertEquals(response.headers.get('location'), '/next');
  assertEquals(response.headers.get('content-type'), null);
  assertEquals(await response.text(), '');
});

Deno.test('toHttpResponse answers 502 for invalid responses and drops bodies on 204', async () => {
  const invalid = toHttpResponse(
    { status: 200, payload: 'x', headers: { 'bad header': 'x' } },
    'trace',
    'text/plain',
  );
  assertEquals(invalid.status, 502);
  await invalid.body?.cancel();
  const empty = toHttpResponse({ status: 204, payload: 'ignored' }, 'trace', 'text/plain');
  assertEquals(empty.body, null);
});

Deno.test('log entries truncate large bodies', async () => {
  const big = 'x'.repeat(LOG_BODY_LIMIT + 10);
  const wire = await toWireRequest(post(big, 'text/plain'), URL_);
  const entry = requestForLog(wire);
  assertEquals(entry.size, LOG_BODY_LIMIT + 10);
  assertEquals(entry.truncated, true);
  assertEquals((entry.body as string).length, LOG_BODY_LIMIT);

  const logged = await responseForLog(new Response(new Uint8Array([0, 255])));
  assertEquals(logged.encoding, 'base64');
  assertEquals(logged.payload, new Uint8Array([0, 255]).toBase64());
});

Deno.test('toWireRequest keeps a JSON null body as null', async () => {
  const json = await toWireRequest(post('null', 'application/json'), URL_);
  assertEquals(json.body, null);
  const untyped = await toWireRequest(post(new TextEncoder().encode('null')), URL_);
  assertEquals(untyped.body, null);
  // Invalid JSON still falls back to the text.
  assertEquals((await toWireRequest(post('nul', 'application/json'), URL_)).body, 'nul');
});

Deno.test('toWireRequest rejects bodies above the limit', async () => {
  // By content-length, before reading.
  const declared = new Request(URL_, {
    method: 'POST',
    body: 'x'.repeat(11),
    headers: { 'content-length': '11' },
  });
  await assertRejects(() => toWireRequest(declared, URL_, 10), BodyTooLargeError);
  // While streaming, without content-length.
  const chunks = [new Uint8Array(6), new Uint8Array(6)];
  const streamed = new Request(URL_, {
    method: 'POST',
    body: new ReadableStream({
      pull(controller) {
        const chunk = chunks.shift();
        if (chunk) controller.enqueue(chunk);
        else controller.close();
      },
    }),
  });
  assertEquals(streamed.headers.has('content-length'), false);
  await assertRejects(() => toWireRequest(streamed, URL_, 10), BodyTooLargeError);
  // Exactly at the limit is fine.
  const fits = await toWireRequest(post('x'.repeat(10), 'text/plain'), URL_, 10);
  assertEquals(fits.body, 'x'.repeat(10));
});
