import { z } from 'zod';

const bool = z.enum(['true', 'false']).default('false').transform((value) => value === 'true');
const optionalUrl = z.preprocess((value) => value === '' ? undefined : value, z.string().url().optional());
const optionalText = z.preprocess((value) => value === '' ? undefined : value, z.string().min(1).optional());

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  API_ADMIN_TOKEN: optionalText,
  DATABASE_URL: optionalUrl,
  REDIS_URL: optionalUrl,
  BIRDEYE_API_KEY: optionalText,
  SOLANA_RPC_URL: optionalUrl,
  SHREDSTREAM_PORT: z.preprocess((value) => value === '' ? undefined : value, z.coerce.number().int().min(1024).max(65535).optional()),
  INITIAL_MODE: z.enum(['TRADING_OFF', 'MONITOR_ONLY', 'PAPER_MODE']).default('PAPER_MODE'),
  ENABLE_DEV_INGEST: bool,
  MIN_FDV_USD: z.coerce.number().positive().default(30000),
  MAX_FDV_USD: z.coerce.number().positive().default(1000000),
  MIN_LIQUIDITY_USD: z.coerce.number().positive().default(10000),
  MAX_TOKEN_AGE_SECONDS: z.coerce.number().int().positive().default(86400),
  MIN_SELL_SIZE_SOL: z.coerce.number().positive().default(5),
  MIN_IMPACT_PCT: z.coerce.number().positive().max(100).default(2),
  BUY_AMOUNT_SOL: z.coerce.number().positive().default(1),
  TAKE_PROFIT_PCT: z.coerce.number().positive().default(5),
  STOP_LOSS_PCT: z.coerce.number().negative().default(-25),
  FORCE_EXIT_AFTER_SLOTS: z.coerce.number().int().positive().default(8),
  MAX_POOL_AGE_SLOTS: z.coerce.number().int().nonnegative().default(4),
  MAX_SIGNAL_AGE_MS: z.coerce.number().int().positive().default(5000),
  MAX_PIPELINE_LATENCY_MS: z.coerce.number().positive().default(3000),
  MIN_ZERO_SLOT_RATE: z.coerce.number().min(0).max(1).default(0.6),
  MAX_COMPETITION_SCORE: z.coerce.number().min(0).max(1).default(0.45),
});

export type AppConfig = ReturnType<typeof loadConfig>;
export type StrategyConfig = AppConfig['strategy'];

export const strategyPatchSchema = z.object({
  minSellSizeSol: z.number().positive().max(100000),
  minImpactPct: z.number().positive().max(100),
  buyAmountSol: z.number().positive().max(1000),
  takeProfitPct: z.number().positive().max(1000),
  stopLossPct: z.number().min(-100).negative(),
  forceExitAfterSlots: z.number().int().min(1).max(10000),
  maxPoolAgeSlots: z.number().int().min(0).max(32),
  maxSignalAgeMs: z.number().int().min(1).max(10000),
  maxPipelineLatencyMs: z.number().positive().max(10000),
  minZeroSlotRate: z.number().min(0).max(1),
  maxCompetitionScore: z.number().min(0).max(1),
}).strict().partial();

export function loadConfig(source: NodeJS.ProcessEnv = process.env) {
  const env = envSchema.parse(source);
  if (env.MIN_FDV_USD >= env.MAX_FDV_USD) throw new Error('MIN_FDV_USD must be lower than MAX_FDV_USD');
  if (env.NODE_ENV === 'production') {
    if (!env.API_ADMIN_TOKEN || env.API_ADMIN_TOKEN.length < 24 || env.API_ADMIN_TOKEN.startsWith('replace-')) throw new Error('a non-placeholder API_ADMIN_TOKEN of at least 24 characters is required in production');
    if (!env.DATABASE_URL) throw new Error('DATABASE_URL is required in production');
    if (!env.SOLANA_RPC_URL) throw new Error('SOLANA_RPC_URL is required in production');
    if (!env.BIRDEYE_API_KEY) throw new Error('BIRDEYE_API_KEY is required in production');
    if (!env.SHREDSTREAM_PORT) throw new Error('SHREDSTREAM_PORT is required in production');
  }

  return {
    env: env.NODE_ENV,
    server: {
      host: env.HOST,
      port: env.PORT,
      logLevel: env.LOG_LEVEL,
      adminToken: env.API_ADMIN_TOKEN,
      enableDevIngest: env.ENABLE_DEV_INGEST,
    },
    services: {
      databaseUrl: env.DATABASE_URL,
      redisUrl: env.REDIS_URL,
      birdeyeApiKey: env.BIRDEYE_API_KEY,
      solanaRpcUrl: env.SOLANA_RPC_URL,
      shredstreamPort: env.SHREDSTREAM_PORT,
    },
    initialMode: env.INITIAL_MODE,
    eligibility: {
      minFdvUsd: env.MIN_FDV_USD,
      maxFdvUsd: env.MAX_FDV_USD,
      minLiquidityUsd: env.MIN_LIQUIDITY_USD,
      maxTokenAgeSeconds: env.MAX_TOKEN_AGE_SECONDS,
    },
    strategy: {
      minSellSizeSol: env.MIN_SELL_SIZE_SOL,
      minImpactPct: env.MIN_IMPACT_PCT,
      buyAmountSol: env.BUY_AMOUNT_SOL,
      takeProfitPct: env.TAKE_PROFIT_PCT,
      stopLossPct: env.STOP_LOSS_PCT,
      forceExitAfterSlots: env.FORCE_EXIT_AFTER_SLOTS,
      maxPoolAgeSlots: env.MAX_POOL_AGE_SLOTS,
      maxSignalAgeMs: env.MAX_SIGNAL_AGE_MS,
      maxPipelineLatencyMs: env.MAX_PIPELINE_LATENCY_MS,
      minZeroSlotRate: env.MIN_ZERO_SLOT_RATE,
      maxCompetitionScore: env.MAX_COMPETITION_SCORE,
    },
  } as const;
}
