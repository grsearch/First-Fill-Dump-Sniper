import { describe, expect, it } from 'vitest';
import { projectSolBuy, projectTokenSell, quoteExactIn, solToLamports } from './amm.js';
import type { PoolState } from './types.js';

const pool: PoolState = {
  mint: 'TokenMint', poolAddress: 'Pool', baseVaultAddress: null, quoteVaultAddress: null, baseReserveAtomic: '1000000000000', quoteReserveLamports: '100000000000',
  baseDecimals: 6, feeBps: 100, lastUpdatedSlot: 10, lastUpdatedAt: new Date(0).toISOString(), certain: true, source: 'manual',
};

describe('AMM math', () => {
  it('keeps exact-in output inside reserves and charges fee', () => {
    const quote = quoteExactIn(1000n, 1000n, 100n, 100);
    expect(quote.amountInAfterFee).toBe(99n);
    expect(quote.feeAmount).toBe(1n);
    expect(quote.amountOut).toBe(90n);
  });

  it('projects a token sell followed by paper buy', () => {
    const dump = projectTokenSell(pool, 200000000000n);
    expect(dump.quote.amountOut).toBeGreaterThan(solToLamports(10));
    expect(dump.quote.priceImpactPct).toBeGreaterThan(10);
    const buy = projectSolBuy(dump.pool, solToLamports(1));
    expect(buy.quote.amountOut).toBeGreaterThan(0n);
    expect(BigInt(buy.pool.quoteReserveLamports)).toBeGreaterThan(BigInt(dump.pool.quoteReserveLamports));
  });
});
