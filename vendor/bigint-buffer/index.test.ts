import { describe, expect, it } from 'vitest';
import { toBigIntBE, toBigIntLE, toBufferBE, toBufferLE } from './index.mjs';

describe('safe bigint-buffer compatibility package', () => {
  it('round-trips both byte orders', () => {
    const value = 0x0102030405060708n;
    expect(toBigIntLE(toBufferLE(value,8))).toBe(value);
    expect(toBigIntBE(toBufferBE(value,8))).toBe(value);
    expect([...toBufferLE(value,8)]).toEqual([8,7,6,5,4,3,2,1]);
    expect([...toBufferBE(value,8)]).toEqual([1,2,3,4,5,6,7,8]);
  });

  it('rejects values that exceed the output buffer', () => {
    expect(() => toBufferLE(256n,1)).toThrow(/fit/);
    expect(() => toBufferBE(-1n,8)).toThrow(/non-negative/);
  });
});
