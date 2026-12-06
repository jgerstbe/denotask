import { assertEquals, assertMatch } from '@std/assert';
import {
  bearerToken,
  safeEqual,
  WS_BEARER_PREFIX,
  WS_SUBPROTOCOL,
  wsAuthProtocols,
  wsUpgradeOptions,
} from '../../api/protocol.ts';

const request = (headers: Record<string, string>, url = 'http://denotask.localhost/ws') =>
  new Request(url, { headers });

Deno.test('wsAuthProtocols offers the subprotocol and a base64url bearer entry', () => {
  const [protocol, bearer] = wsAuthProtocols('2CBF/+x=ä');
  assertEquals(protocol, WS_SUBPROTOCOL);
  // Only RFC 7230 token characters are allowed in Sec-WebSocket-Protocol.
  assertMatch(bearer, /^[A-Za-z0-9._-]+$/);
  assertEquals(bearer.startsWith(WS_BEARER_PREFIX), true);
});

Deno.test('bearerToken round-trips the Sec-WebSocket-Protocol entry', () => {
  for (const token of ['t', 'ab', 'abc', '2CBF/+x==', 'äöü 🙂']) {
    const header = wsAuthProtocols(token).join(', ');
    assertEquals(bearerToken(request({ 'sec-websocket-protocol': header })), token);
  }
});

Deno.test('bearerToken prefers the Authorization header', () => {
  const header = wsAuthProtocols('from-protocol').join(', ');
  assertEquals(
    bearerToken(request({ authorization: 'Bearer from-header', 'sec-websocket-protocol': header })),
    'from-header',
  );
});

Deno.test('bearerToken ignores the URL and broken entries', () => {
  assertEquals(bearerToken(request({}, 'http://denotask.localhost/ws?bearerToken=t')), undefined);
  assertEquals(
    bearerToken(request({ 'sec-websocket-protocol': `${WS_BEARER_PREFIX}!!!` })),
    undefined,
  );
  assertEquals(bearerToken(request({ 'sec-websocket-protocol': WS_BEARER_PREFIX })), undefined);
  assertEquals(bearerToken(request({ authorization: 'Basic abc' })), undefined);
});

Deno.test('wsUpgradeOptions selects the subprotocol only when offered, never the token', () => {
  const header = wsAuthProtocols('secret').join(', ');
  assertEquals(wsUpgradeOptions(request({ 'sec-websocket-protocol': header })), {
    protocol: WS_SUBPROTOCOL,
  });
  assertEquals(wsUpgradeOptions(request({})), {});
  assertEquals(wsUpgradeOptions(request({ 'sec-websocket-protocol': 'other' })), {});
});

Deno.test('wsUpgradeOptions never selects a protocol Deno.upgradeWebSocket rejects', () => {
  const upgradeRequest = (protocols: string) =>
    request({
      upgrade: 'websocket',
      connection: 'Upgrade',
      'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      'sec-websocket-version': '13',
      'sec-websocket-protocol': protocols,
    });
  const [protocol, bearer] = wsAuthProtocols('secret');
  for (
    const header of [`${protocol}, ${bearer}`, `${protocol},${bearer}`, `${bearer} ,${protocol}`]
  ) {
    const r = upgradeRequest(header);
    // Throws `Protocol ... not in the request's protocol list` on a mismatch.
    Deno.upgradeWebSocket(r, wsUpgradeOptions(r));
    // The token is still found with the lenient split.
    assertEquals(bearerToken(r), 'secret');
  }
  assertEquals(wsUpgradeOptions(upgradeRequest(`${protocol},${bearer}`)), {});
});

Deno.test('safeEqual', () => {
  assertEquals(safeEqual('abc', 'abc'), true);
  assertEquals(safeEqual('abc', 'abd'), false);
  assertEquals(safeEqual('abc', 'ab'), false);
});
