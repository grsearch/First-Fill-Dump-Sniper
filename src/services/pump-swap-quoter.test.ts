import { describe, expect, it } from 'vitest';
import { PublicKey } from '@solana/web3.js';
import BN from 'bn.js';
import type { PoolState } from '../domain/types.js';
import { PumpSwapQuoter } from './pump-swap-quoter.js';

describe('PumpSwapQuoter', () => {
  it('quotes fee-less PoolState through the official multi-component fee model', () => {
    const quoter = new PumpSwapQuoter('http://127.0.0.1:8899');
    const baseMint = new PublicKey('So11111111111111111111111111111111111111112');
    const coinCreator = new PublicKey('SysvarRent111111111111111111111111111111111');
    const state = {
      globalConfig: {},
      feeConfig: { flatFees:{lpFeeBps:new BN(100),protocolFeeBps:new BN(50),creatorFeeBps:new BN(25)},feeTiers:[] },
      baseMint,
      baseMintAccount: { supply:1000000000000n,decimals:6 },
      pool: { baseMint,creator:PublicKey.default,coinCreator },
    };
    const contexts = (quoter as unknown as { contexts: Map<string, { state: unknown; loadedAtMs: number }> }).contexts;
    contexts.set('pool', { state,loadedAtMs:Date.now() });
    const pool: PoolState = { mint:baseMint.toBase58(),poolAddress:'pool',baseVaultAddress:'base',quoteVaultAddress:'quote',baseReserveAtomic:'1000000000000',quoteReserveLamports:'100000000000',baseDecimals:6,feeBps:null,lastUpdatedSlot:1,lastUpdatedAt:new Date().toISOString(),certain:true,source:'rpc' };
    expect(quoter.isReady(pool)).toBe(true);
    const sell = quoter.projectTokenSell(pool, 100000000000n);
    expect(sell.quote.feeAmount).toBeGreaterThan(0n);
    expect(sell.quote.amountOut).toBeLessThan(10000000000n);
    expect(BigInt(sell.pool.baseReserveAtomic)).toBe(1100000000000n);
    const buy = quoter.projectSolBuy(pool, 1000000000n);
    expect(buy.quote.feeAmount).toBeGreaterThan(0n);
    expect(buy.quote.amountOut).toBeGreaterThan(0n);
  });
});
