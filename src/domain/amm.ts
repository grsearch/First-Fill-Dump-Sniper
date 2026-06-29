import type { PoolState } from './types.js';

const BPS = 10000n;
const LAMPORTS_PER_SOL = 1000000000n;

export interface SwapQuote {
  amountIn: bigint;
  amountInAfterFee: bigint;
  amountOut: bigint;
  feeAmount: bigint;
  priceImpactPct: number;
}

export interface ProjectedSwap {
  quote: SwapQuote;
  pool: PoolState;
}

export interface AmmQuoter {
  isReady(pool: PoolState): boolean;
  projectTokenSell(pool: PoolState, tokenAmountIn: bigint): ProjectedSwap;
  projectSolBuy(pool: PoolState, solLamportsIn: bigint): ProjectedSwap;
}

function assertPositive(value: bigint, name: string): void {
  if (value <= 0n) throw new Error(name + ' must be positive');
}

export function impactPct(beforeIn: bigint, beforeOut: bigint, afterIn: bigint, afterOut: bigint): number {
  assertPositive(beforeIn, 'beforeIn');
  assertPositive(beforeOut, 'beforeOut');
  assertPositive(afterIn, 'afterIn');
  assertPositive(afterOut, 'afterOut');
  const ratioScaled = (afterOut * beforeIn * 1000000n) / (afterIn * beforeOut);
  const impactScaled = 1000000n - ratioScaled;
  return Math.max(0, Number(impactScaled) / 10000);
}

export function poolPriceImpactPct(preBase: bigint, preQuote: bigint, postBase: bigint, postQuote: bigint): number {
  return impactPct(preBase, preQuote, postBase, postQuote);
}

export function quoteExactIn(reserveIn: bigint, reserveOut: bigint, amountIn: bigint, feeBps: number): SwapQuote {
  assertPositive(reserveIn, 'reserveIn');
  assertPositive(reserveOut, 'reserveOut');
  assertPositive(amountIn, 'amountIn');
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps >= 10000) throw new Error('feeBps is invalid');

  const amountInAfterFee = amountIn * (BPS - BigInt(feeBps)) / BPS;
  const feeAmount = amountIn - amountInAfterFee;
  const amountOut = reserveOut * amountInAfterFee / (reserveIn + amountInAfterFee);
  if (amountOut <= 0n || amountOut >= reserveOut) throw new Error('swap output is invalid');

  return {
    amountIn,
    amountInAfterFee,
    amountOut,
    feeAmount,
    priceImpactPct: impactPct(reserveIn, reserveOut, reserveIn + amountInAfterFee, reserveOut - amountOut),
  };
}

export function projectTokenSell(pool: PoolState, tokenAmountIn: bigint): ProjectedSwap {
  if (pool.feeBps === null) throw new Error('pool fee is unknown');
  const tokenReserve = BigInt(pool.baseReserveAtomic);
  const solReserve = BigInt(pool.quoteReserveLamports);
  const quote = quoteExactIn(tokenReserve, solReserve, tokenAmountIn, pool.feeBps);
  return {
    quote,
    pool: {
      ...pool,
      baseReserveAtomic: (tokenReserve + quote.amountInAfterFee).toString(),
      quoteReserveLamports: (solReserve - quote.amountOut).toString(),
    },
  };
}

export function projectSolBuy(pool: PoolState, solLamportsIn: bigint): ProjectedSwap {
  if (pool.feeBps === null) throw new Error('pool fee is unknown');
  const tokenReserve = BigInt(pool.baseReserveAtomic);
  const solReserve = BigInt(pool.quoteReserveLamports);
  const quote = quoteExactIn(solReserve, tokenReserve, solLamportsIn, pool.feeBps);
  return {
    quote,
    pool: {
      ...pool,
      baseReserveAtomic: (tokenReserve - quote.amountOut).toString(),
      quoteReserveLamports: (solReserve + quote.amountInAfterFee).toString(),
    },
  };
}

export const fixedFeeQuoter: AmmQuoter = {
  isReady: (pool) => pool.feeBps !== null,
  projectTokenSell,
  projectSolBuy,
};

export function lamportsToSol(value: bigint): number {
  return Number(value) / Number(LAMPORTS_PER_SOL);
}

export function solToLamports(value: number): bigint {
  if (!Number.isFinite(value) || value <= 0) throw new Error('SOL amount must be positive');
  return BigInt(Math.round(value * Number(LAMPORTS_PER_SOL)));
}

export function atomicToUi(value: bigint, decimals: number): number {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) throw new Error('invalid decimals');
  return Number(value) / 10 ** decimals;
}
