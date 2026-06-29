import type { StrategyConfig } from '../config.js';

export type TradingMode = 'TRADING_OFF' | 'MONITOR_ONLY' | 'LIVE_MODE';
export type ExecutionChannel = 'RPC' | 'JITO';
export type HealthStatus = 'OK' | 'WARN' | 'ERROR';
export type TokenStatus = 'PENDING_ELIGIBILITY' | 'ACTIVE' | 'REJECTED' | 'REMOVED';
export type RouteType = 'direct' | 'jupiter' | 'router' | 'unknown';
export type Decision = 'BUY' | 'SKIP';
export type SkipReason =
  | 'NOT_WATCHED'
  | 'TOKEN_NOT_ACTIVE'
  | 'NOT_PUMPSWAP_SELL'
  | 'FAILED_TRANSACTION'
  | 'UNCONFIRMED_TRANSACTION'
  | 'UNSUPPORTED_ROUTE'
  | 'UNCERTAIN_PARSE'
  | 'POOL_NOT_FOUND'
  | 'STALE_POOL_STATE'
  | 'UNCERTAIN_POOL_STATE'
  | 'SELL_TOO_SMALL'
  | 'IMPACT_TOO_SMALL'
  | 'TRADING_DISABLED'
  | 'SYSTEM_UNHEALTHY'
  | 'OPEN_POSITION_EXISTS'
  | 'INSUFFICIENT_LATENCY_HISTORY'
  | 'NOT_FIRST_FILL'
  | 'EXPECTED_NEXT_SLOT'
  | 'COMPETITION_TOO_HIGH'
  | 'LATENCY_TOO_HIGH'
  | 'DUPLICATE_SIGNAL';

export interface TokenRecord {
  id: string;
  mint: string;
  symbol: string;
  source: 'webhook' | 'manual';
  status: TokenStatus;
  fdvUsd: number | null;
  liquidityUsd: number | null;
  priceUsd: number | null;
  ageSeconds: number | null;
  volume24hUsd: number | null;
  buyVolume24hUsd: number | null;
  sellVolume24hUsd: number | null;
  txns24h: number | null;
  buys24h: number | null;
  sells24h: number | null;
  priceChange24h: number | null;
  createdAt: string;
  updatedAt: string;
  removedAt: string | null;
  removeReason: string | null;
}

export interface PoolState {
  mint: string;
  poolAddress: string;
  baseVaultAddress: string | null;
  quoteVaultAddress: string | null;
  baseReserveAtomic: string;
  quoteReserveLamports: string;
  baseDecimals: number;
  feeBps: number | null;
  lastUpdatedSlot: number;
  lastUpdatedAt: string;
  certain: boolean;
  source: 'rpc' | 'shred' | 'manual';
}

export interface DumpObservation {
  signature: string;
  slot: number;
  mint: string;
  poolAddress: string;
  baseVaultAddress: string | null;
  quoteVaultAddress: string | null;
  source: 'shred' | 'rpc' | 'dev';
  confirmationStatus: 'unknown' | 'confirmed' | 'failed';
  routeType: RouteType;
  isPumpSwapSell: boolean;
  parseCertain: boolean;
  sellTokenAmountAtomic: string;
  preBaseReserveAtomic: string | null;
  postBaseReserveAtomic: string | null;
  preQuoteReserveLamports: string | null;
  postQuoteReserveLamports: string | null;
  receivedAtMs: number;
  decodedAtMs: number;
  competitionScore: number;
}

export interface LatencyStats {
  samples: number;
  zeroSlotRate: number;
  p95PipelineMs: number;
}

export interface SignalRecord {
  id: string;
  traceId: string;
  mint: string;
  poolAddress: string;
  dumpSignature: string;
  dumpSlot: number;
  routeType: RouteType;
  sellSizeSol: number;
  estimatedImpactPct: number;
  estimatedRank: number | null;
  expectedSlotDelta: number | null;
  decision: Decision;
  skipReason: SkipReason | null;
  totalLatencyMs: number;
  createdAt: string;
}

export interface TradeRecord {
  id: string;
  traceId: string;
  mint: string;
  side: 'BUY' | 'SELL';
  signature: string;
  slot: number;
  amountSol: number;
  amountToken: number;
  priceSol: number;
  status: 'PENDING' | 'UNKNOWN' | 'LANDED' | 'FAILED' | 'PAPER_FILLED';
  executionChannel: ExecutionChannel | null;
  computeUnitLimit: number | null;
  priorityFeeMicroLamports: number | null;
  priorityFeeLamports: number | null;
  jitoTipLamports: number | null;
  tpuPriorityScore: number | null;
  jitoAuctionScore: number | null;
  exitReason: ExitReason | null;
  createdAt: string;
}

export type ExitReason = 'TAKE_PROFIT' | 'STOP_LOSS' | 'FORCE_EXIT_SLOTS' | 'MANUAL';

export interface PositionRecord {
  id: string;
  traceId: string;
  mint: string;
  poolAddress: string;
  entrySlot: number;
  triggerSlot: number;
  entrySlotDelta: number;
  executionMode: 'PAPER' | 'LIVE';
  exitSlot: number | null;
  entrySol: number;
  tokenAmountAtomic: string;
  entryPriceSol: number;
  currentExitSol: number;
  exitSol: number | null;
  pnlSol: number;
  pnlPct: number;
  status: 'OPEN' | 'CLOSED';
  exitReason: ExitReason | null;
  createdAt: string;
  closedAt: string | null;
}

export interface HealthEvent {
  module: string;
  status: HealthStatus;
  message: string;
  latencyMs: number | null;
  createdAt: string;
}

export interface ConfigChange {
  id: string;
  key: keyof StrategyConfig;
  oldValue: number;
  newValue: number;
  changedBy: string;
  createdAt: string;
}
