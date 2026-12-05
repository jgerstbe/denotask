import { assertEquals } from '@std/assert';
import { wsUrlWithToken } from '../../client/tabClient.ts';

Deno.test('wsUrlWithToken adds the token as query parameter, also next to others', () => {
  assertEquals(
    wsUrlWithToken('ws://denotask.localhost:4505/ws', 'a b&c'),
    'ws://denotask.localhost:4505/ws?bearerToken=a+b%26c',
  );
  assertEquals(
    wsUrlWithToken('wss://example.com/ws?x=1', 't'),
    'wss://example.com/ws?x=1&bearerToken=t',
  );
  assertEquals(wsUrlWithToken('ws://h/ws?bearerToken=old', 'new'), 'ws://h/ws?bearerToken=new');
});
