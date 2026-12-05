import { assertEquals } from '@std/assert';
import { wsAuthOptions } from '../../client/tabClient.ts';

Deno.test('wsAuthOptions sends the token as Authorization header, not in the URL', () => {
  assertEquals(wsAuthOptions('a b&c'), { headers: { authorization: 'Bearer a b&c' } });
});
