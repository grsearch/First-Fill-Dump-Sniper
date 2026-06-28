import { OnlinePumpAmmSdk, PUMP_AMM_PROGRAM_ID, buyQuoteInput, sellBaseInput, type SwapSolanaState } from '@pump-fun/pump-swap-sdk';
import { Connection, PublicKey } from '@solana/web3.js';
import BN from 'bn.js';
import { fixedFeeQuoter, impactPct, type AmmQuoter, type ProjectedSwap } from '../domain/amm.js';
import type { PoolState } from '../domain/types.js';

const WSOL = 'So11111111111111111111111111111111111111112';
const MAX_CONTEXT_AGE_MS = 120_000;

interface QuoteContext {
  state: SwapSolanaState;
  loadedAtMs: number;
}

export class PumpSwapQuoter implements AmmQuoter {
  readonly connection: Connection;
  private readonly sdk: OnlinePumpAmmSdk;
  private readonly contexts = new Map<string, QuoteContext>();

  constructor(rpcUrl: string) {
    this.connection = new Connection(rpcUrl, 'processed');
    this.sdk = new OnlinePumpAmmSdk(this.connection);
  }

  async loadPool(poolAddress: string): Promise<PoolState> {
    const state = await this.sdk.swapSolanaStateNoPool(new PublicKey(poolAddress), PublicKey.default);
    if (!state.poolAccountInfo?.owner.equals(PUMP_AMM_PROGRAM_ID)) throw new Error('pool account is not owned by PumpSwap');
    if (state.pool.quoteMint.toBase58() !== WSOL) throw new Error('PumpSwap pool quote mint is not WSOL');
    const vaults = await this.connection.getMultipleAccountsInfoAndContext([
      state.pool.poolBaseTokenAccount,
      state.pool.poolQuoteTokenAccount,
    ], { commitment: 'processed' });
    const baseReserve = vaults.value[0]?.data.readBigUInt64LE(64);
    const quoteReserve = vaults.value[1]?.data.readBigUInt64LE(64);
    if (!baseReserve || !quoteReserve) throw new Error('PumpSwap vault state is unavailable');
    this.contexts.set(poolAddress, { state, loadedAtMs: Date.now() });
    return {
      mint: state.pool.baseMint.toBase58(),
      poolAddress,
      baseVaultAddress: state.pool.poolBaseTokenAccount.toBase58(),
      quoteVaultAddress: state.pool.poolQuoteTokenAccount.toBase58(),
      baseReserveAtomic: baseReserve.toString(),
      quoteReserveLamports: quoteReserve.toString(),
      baseDecimals: state.baseMintAccount.decimals,
      feeBps: null,
      lastUpdatedSlot: vaults.context.slot,
      lastUpdatedAt: new Date().toISOString(),
      certain: true,
      source: 'rpc',
    };
  }

  isReady(pool: PoolState): boolean {
    if (pool.feeBps !== null) return fixedFeeQuoter.isReady(pool);
    const context = this.contexts.get(pool.poolAddress);
    return context !== undefined && Date.now() - context.loadedAtMs <= MAX_CONTEXT_AGE_MS;
  }

  projectTokenSell(pool: PoolState, tokenAmountIn: bigint): ProjectedSwap {
    if (pool.feeBps !== null) return fixedFeeQuoter.projectTokenSell(pool, tokenAmountIn);
    const state = this.context(pool.poolAddress);
    const baseReserve = new BN(pool.baseReserveAtomic);
    const quoteReserve = new BN(pool.quoteReserveLamports);
    const result = sellBaseInput({
      base: new BN(tokenAmountIn.toString()), slippage: 0, baseReserve, quoteReserve,
      globalConfig: state.globalConfig, baseMintAccount: state.baseMintAccount,
      baseMint: state.baseMint, coinCreator: state.pool.coinCreator, creator: state.pool.creator,
      feeConfig: state.feeConfig,
    });
    const grossOut = BigInt(result.internalQuoteAmountOut.toString());
    const userOut = BigInt(result.uiQuote.toString());
    const tokenReserve = BigInt(pool.baseReserveAtomic);
    const solReserve = BigInt(pool.quoteReserveLamports);
    return {
      quote: {
        amountIn: tokenAmountIn,
        amountInAfterFee: tokenAmountIn,
        amountOut: userOut,
        feeAmount: grossOut - userOut,
        priceImpactPct: impactPct(tokenReserve, solReserve, tokenReserve + tokenAmountIn, solReserve - grossOut),
      },
      pool: {
        ...pool,
        baseReserveAtomic: (tokenReserve + tokenAmountIn).toString(),
        quoteReserveLamports: (solReserve - grossOut).toString(),
      },
    };
  }

  projectSolBuy(pool: PoolState, solLamportsIn: bigint): ProjectedSwap {
    if (pool.feeBps !== null) return fixedFeeQuoter.projectSolBuy(pool, solLamportsIn);
    const state = this.context(pool.poolAddress);
    const baseReserve = new BN(pool.baseReserveAtomic);
    const quoteReserve = new BN(pool.quoteReserveLamports);
    const result = buyQuoteInput({
      quote: new BN(solLamportsIn.toString()), slippage: 0, baseReserve, quoteReserve,
      globalConfig: state.globalConfig, baseMintAccount: state.baseMintAccount,
      baseMint: state.baseMint, coinCreator: state.pool.coinCreator, creator: state.pool.creator,
      feeConfig: state.feeConfig,
    });
    const effectiveIn = BigInt(result.internalQuoteWithoutFees.toString());
    const tokenOut = BigInt(result.base.toString());
    const tokenReserve = BigInt(pool.baseReserveAtomic);
    const solReserve = BigInt(pool.quoteReserveLamports);
    return {
      quote: {
        amountIn: solLamportsIn,
        amountInAfterFee: effectiveIn,
        amountOut: tokenOut,
        feeAmount: solLamportsIn - effectiveIn,
        priceImpactPct: impactPct(solReserve, tokenReserve, solReserve + effectiveIn, tokenReserve - tokenOut),
      },
      pool: {
        ...pool,
        baseReserveAtomic: (tokenReserve - tokenOut).toString(),
        quoteReserveLamports: (solReserve + effectiveIn).toString(),
      },
    };
  }

  private context(poolAddress: string): SwapSolanaState {
    const context = this.contexts.get(poolAddress);
    if (!context || Date.now() - context.loadedAtMs > MAX_CONTEXT_AGE_MS) throw new Error('official PumpSwap quote context is unavailable or stale');
    return context.state;
  }
}
