import { assertEquals } from '@std/assert';
import { isErrorWithResponse } from '../../api/handleTab.ts';

Deno.test('isErrorWithResponse returns true for valid error payload', () => {
  const value = {
    status: 500,
    payload: 'Internal Server Error',
  };

  assertEquals(isErrorWithResponse(value), true);
});

Deno.test('isErrorWithResponse returns false for invalid shapes', () => {
  assertEquals(isErrorWithResponse(null), false);
  assertEquals(isErrorWithResponse({}), false);
  assertEquals(isErrorWithResponse({ status: 500 }), false);
  assertEquals(isErrorWithResponse({ payload: 'x' }), false);
  assertEquals(isErrorWithResponse({ status: '500', payload: 'x' }), false);
  assertEquals(isErrorWithResponse({ status: 500, payload: 1 }), false);
});
