import { randomUUID } from 'node:crypto';
import type { StrategyConfig } from '../config.js';
import { fixedFeeQuoter, lamportsToSol, poolPriceImpactPct, type AmmQuoter } from './amm.js';
import type { DumpObservation, LatencyStats, PoolState, SignalRecord, SkipReason, TokenRecord, TradingMode } from './types.js';

export interface SignalContext {
  mode: TradingMode;
  strategy: StrategyConfig;
  token: TokenRecord | undefined;
  pool: PoolState | undefined;
  openPositionExists: boolean;
  healthAllowsOpen: boolean;
  latency: LatencyStats;
  nowMs: number;
}

export interface SignalEvaluation {
  signal: SignalRecord;
  poolAfterDump: PoolState | null;
}

export class SignalEngine {
  constructor(private readonly quoter: AmmQuoter = fixedFeeQuoter) {}

  evaluate(observation: DumpObservation, context: SignalContext): SignalEvaluation {
    const traceId = randomUUID();
    const totalLatencyMs = Math.max(0, context.nowMs - observation.receivedAtMs);
    let sellSizeSol = 0;
    let estimatedImpactPct = 0;
    let estimatedRank: number | null = null;
    let expectedSlotDelta: number | null = null;
    let poolAfterDump: PoolState | null = null;

    const finish = (skipReason: SkipReason | null): SignalEvaluation => ({
      signal: {
        id: randomUUID(),
        traceId,
        mint: observation.mint,
        poolAddress: observation.poolAddress,
        dumpSignature: observation.signature,
        dumpSlot: observation.slot,
        routeType: observation.routeType,
        sellSizeSol,
        estimatedImpactPct,
        estimatedRank,
        expectedSlotDelta,
        decision: skipReason === null ? 'BUY' : 'SKIP',
        skipReason,
        totalLatencyMs,
        createdAt: new Date(context.nowMs).toISOString(),
      },
      poolAfterDump,
    });

    if (!context.token) return finish('NOT_WATCHED');
    if (context.token.status !== 'ACTIVE') return finish('TOKEN_NOT_ACTIVE');
    if (observation.confirmationStatus === 'failed') return finish('FAILED_TRANSACTION');
    if (observation.confirmationStatus !== 'confirmed') return finish('UNCONFIRMED_TRANSACTION');
    if (!observation.isPumpSwapSell) return finish('NOT_PUMPSWAP_SELL');
    if (observation.routeType !== 'direct') return finish('UNSUPPORTED_ROUTE');
    if (!observation.parseCertain) return finish('UNCERTAIN_PARSE');
    if (!context.pool || context.pool.poolAddress !== observation.poolAddress || context.pool.mint !== observation.mint) return finish('POOL_NOT_FOUND');
    if ((observation.baseVaultAddress && context.pool.baseVaultAddress !== observation.baseVaultAddress)
      || (observation.quoteVaultAddress && context.pool.quoteVaultAddress !== observation.quoteVaultAddress)) return finish('POOL_NOT_FOUND');
    const exactReserves = [observation.preBaseReserveAtomic, observation.postBaseReserveAtomic, observation.preQuoteReserveLamports, observation.postQuoteReserveLamports].every((value) => value !== null);
    try {
      if (exactReserves) {
        const preBase = BigInt(observation.preBaseReserveAtomic!);
        const postBase = BigInt(observation.postBaseReserveAtomic!);
        const preQuote = BigInt(observation.preQuoteReserveLamports!);
        const postQuote = BigInt(observation.postQuoteReserveLamports!);
        if (postBase <= preBase || postQuote >= preQuote) return finish('NOT_PUMPSWAP_SELL');
        sellSizeSol = lamportsToSol(preQuote - postQuote);
        estimatedImpactPct = poolPriceImpactPct(preBase, preQuote, postBase, postQuote);
        poolAfterDump = { ...context.pool, baseReserveAtomic:postBase.toString(), quoteReserveLamports:postQuote.toString(), lastUpdatedSlot:observation.slot, lastUpdatedAt:new Date(context.nowMs).toISOString(), certain:true, source:'rpc' };
      } else {
        if (context.pool.lastUpdatedSlot >= observation.slot) return finish('UNCERTAIN_POOL_STATE');
        if (observation.slot - context.pool.lastUpdatedSlot > context.strategy.maxPoolAgeSlots) return finish('STALE_POOL_STATE');
        const projected = this.quoter.projectTokenSell(context.pool, BigInt(observation.sellTokenAmountAtomic));
        poolAfterDump = { ...projected.pool, lastUpdatedSlot: observation.slot, lastUpdatedAt: new Date(context.nowMs).toISOString(), source: 'shred' };
        sellSizeSol = lamportsToSol(projected.quote.amountOut);
        estimatedImpactPct = projected.quote.priceImpactPct;
      }
    } catch { return finish('UNCERTAIN_PARSE'); }

    if (!this.quoter.isReady(context.pool) || (!exactReserves && !context.pool.certain)) return finish('UNCERTAIN_POOL_STATE');

    if (sellSizeSol < context.strategy.minSellSizeSol) return finish('SELL_TOO_SMALL');
    if (estimatedImpactPct < context.strategy.minImpactPct) return finish('IMPACT_TOO_SMALL');
    if (context.mode === 'TRADING_OFF' || context.mode === 'MONITOR_ONLY') return finish('TRADING_DISABLED');
    if (context.mode === 'LIVE_MODE') return finish('SYSTEM_UNHEALTHY');
    if (!context.healthAllowsOpen) return finish('SYSTEM_UNHEALTHY');
    if (context.openPositionExists) return finish('OPEN_POSITION_EXISTS');
    if (totalLatencyMs > context.strategy.maxSignalAgeMs) return finish('LATENCY_TOO_HIGH');
    if (observation.competitionScore > context.strategy.maxCompetitionScore) return finish('COMPETITION_TOO_HIGH');
    if (context.latency.samples < 20 && context.mode !== 'PAPER_MODE') return finish('INSUFFICIENT_LATENCY_HISTORY');

    expectedSlotDelta = context.latency.p95PipelineMs > context.strategy.maxPipelineLatencyMs ? 1 : 0;
    if (expectedSlotDelta > 0) return finish('EXPECTED_NEXT_SLOT');
    estimatedRank = context.latency.samples < 20 || context.latency.zeroSlotRate >= context.strategy.minZeroSlotRate ? 1 : 2;
    if (estimatedRank > 1) return finish('NOT_FIRST_FILL');
    return finish(null);
  }
}
