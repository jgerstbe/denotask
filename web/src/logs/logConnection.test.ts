import { describe, expect, it } from 'vite-plus/test';
import { backoffDelay } from './logConnection';

describe('backoffDelay', () => {
  it('grows exponentially and is capped', () => {
    expect([1, 2, 3, 4].map(backoffDelay)).toEqual([1000, 2000, 4000, 8000]);
    expect(backoffDelay(20)).toBe(30_000);
  });
});
