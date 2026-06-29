import { PUMP_AMM_PROGRAM_ID } from '@pump-fun/pump-swap-sdk';
import { Connection, PublicKey, type VersionedTransactionResponse } from '@solana/web3.js';
import type { DumpObservation } from '../domain/types.js';
import { HealthMonitor } from './health.js';

export { PUMP_AMM_PROGRAM_ID };
const WSOL_MINT = 'So11111111111111111111111111111111111111112';
const SELL_DISCRIMINATOR = new Uint8Array([51, 230, 133, 164, 1, 127, 131, 173]);
const MAX_CACHE_SIZE = 50_000;

function samePrefix(data: Uint8Array, expected: Uint8Array): boolean {
  return data.length >= expected.length && expected.every((value, index) => data[index] === value);
}

function u64le(data: Uint8Array, offset: number): bigint {
  if (data.length < offset + 8) return 0n;
  let result = 0n;
  for (let index = 7; index >= 0; index--) result = (result << 8n) + BigInt(data[offset + index]!);
  return result;
}

function rawTokenAmount(response: VersionedTransactionResponse, accountIndex: number, side: 'pre' | 'post'): { mint: string; amount: bigint } | null {
  const balances = side === 'pre' ? response.meta?.preTokenBalances : response.meta?.postTokenBalances;
  const balance = balances?.find((candidate) => candidate.accountIndex === accountIndex);
  if (!balance) return null;
  return { mint: balance.mint, amount: BigInt(balance.uiTokenAmount.amount) };
}

/** Converts confirmed RPC metadata into one exact, direct PumpSwap sell observation. */
export function observationFromTransaction(
  response: VersionedTransactionResponse,
  receivedAtMs: number,
  competitionScore = 0,
): DumpObservation | null {
  const meta = response.meta;
  if (!meta) return null;
  const message = response.transaction.message;
  const keys = message.version === 0
    ? message.getAccountKeys(meta.loadedAddresses ? { accountKeysFromLookups: meta.loadedAddresses } : undefined)
    : message.getAccountKeys();

  for (const instruction of message.compiledInstructions) {
    if (!keys.get(instruction.programIdIndex)?.equals(PUMP_AMM_PROGRAM_ID)) continue;
    const data = new Uint8Array(instruction.data);
    if (!samePrefix(data, SELL_DISCRIMINATOR)) continue;

    const accountIndexes = Array.from(instruction.accountKeyIndexes);
    const poolIndex = accountIndexes[0];
    const mintIndex = accountIndexes[3];
    const quoteMintIndex = accountIndexes[4];
    const baseVaultIndex = accountIndexes[7];
    const quoteVaultIndex = accountIndexes[8];
    if ([poolIndex, mintIndex, quoteMintIndex, baseVaultIndex, quoteVaultIndex].some((value) => value === undefined)) continue;

    const poolAddress = keys.get(poolIndex!)?.toBase58();
    const mint = keys.get(mintIndex!)?.toBase58();
    const quoteMint = keys.get(quoteMintIndex!)?.toBase58();
    const baseVaultAddress = keys.get(baseVaultIndex!)?.toBase58();
    const quoteVaultAddress = keys.get(quoteVaultIndex!)?.toBase58();
    if (!poolAddress || !mint || !baseVaultAddress || !quoteVaultAddress || quoteMint !== WSOL_MINT || mint === WSOL_MINT) continue;

    const common = {
      signature: response.transaction.signatures[0] ?? '',
      slot: response.slot,
      mint,
      poolAddress,
      baseVaultAddress,
      quoteVaultAddress,
      source: 'rpc' as const,
      routeType: 'direct' as const,
      isPumpSwapSell: true,
      receivedAtMs,
      decodedAtMs: Date.now(),
      competitionScore,
    };
    if (!common.signature) return null;

    if (meta.err !== null) {
      return {
        ...common,
        confirmationStatus: 'failed',
        parseCertain: true,
        sellTokenAmountAtomic: u64le(data, 8).toString(),
        preBaseReserveAtomic: null,
        postBaseReserveAtomic: null,
        preQuoteReserveLamports: null,
        postQuoteReserveLamports: null,
      };
    }

    const preBase = rawTokenAmount(response, baseVaultIndex!, 'pre');
    const postBase = rawTokenAmount(response, baseVaultIndex!, 'post');
    const preQuote = rawTokenAmount(response, quoteVaultIndex!, 'pre');
    const postQuote = rawTokenAmount(response, quoteVaultIndex!, 'post');
    const balancesMatch = preBase?.mint === mint && postBase?.mint === mint
      && preQuote?.mint === WSOL_MINT && postQuote?.mint === WSOL_MINT;
    if (!preBase || !postBase || !preQuote || !postQuote || !balancesMatch) return null;
    if (postBase.amount <= preBase.amount || postQuote.amount >= preQuote.amount) return null;

    return {
      ...common,
      confirmationStatus: 'confirmed',
      parseCertain: true,
      sellTokenAmountAtomic: (postBase.amount - preBase.amount).toString(),
      preBaseReserveAtomic: preBase.amount.toString(),
      postBaseReserveAtomic: postBase.amount.toString(),
      preQuoteReserveLamports: preQuote.amount.toString(),
      postQuoteReserveLamports: postQuote.amount.toString(),
    };
  }
  return null;
}

export class RpcSellObserver {
  private readonly subscriptions = new Map<string, number>();
  private stopped = true;
  private handler: ((observation: DumpObservation) => Promise<void>) | null = null;
  private readonly inFlight = new Map<string, Promise<DumpObservation | null>>();
  private readonly cache = new Map<string, DumpObservation | null>();
  private readonly pending = new Set<Promise<void>>();
  private lastErrorReportAt = 0;

  constructor(readonly connection: Connection, private readonly health: HealthMonitor) {}

  async start(handler: (observation: DumpObservation) => Promise<void>): Promise<void> {
    this.stopped = false;
    this.handler = handler;
    await this.health.report('RpcSellObserver', 'OK', 'confirmed sell observer ready');
  }

  async observePool(poolAddress: string): Promise<void> {
    if (this.stopped || this.subscriptions.has(poolAddress)) return;
    const subscriptionId = this.connection.onLogs(new PublicKey(poolAddress), (logs, context) => {
      if (!logs.logs.some((line) => line === 'Program log: Instruction: Sell')) return;
      const task = this.onLogs(logs.signature, context.slot).catch((error: unknown) => this.reportError(error));
      this.pending.add(task);
      void task.finally(() => this.pending.delete(task));
    }, 'confirmed');
    this.subscriptions.set(poolAddress, subscriptionId);
    this.health.heartbeat('RpcSellObserver', 'watching ' + this.subscriptions.size + ' active pools');
  }

  async unobservePool(poolAddress: string): Promise<void> {
    const subscriptionId = this.subscriptions.get(poolAddress);
    if (subscriptionId === undefined) return;
    this.subscriptions.delete(poolAddress);
    await this.connection.removeOnLogsListener(subscriptionId);
  }

  async reconcilePools(poolAddresses: Iterable<string>): Promise<void> {
    const desired = new Set(poolAddresses);
    for (const poolAddress of [...this.subscriptions.keys()]) if (!desired.has(poolAddress)) await this.unobservePool(poolAddress);
    for (const poolAddress of desired) await this.observePool(poolAddress);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const subscriptionId of this.subscriptions.values()) {
      try { await this.connection.removeOnLogsListener(subscriptionId); }
      catch (error) { this.health.setStatus('RpcSellObserver', 'WARN', error instanceof Error ? error.message : 'failed to stop log subscription'); }
    }
    this.subscriptions.clear();
    await Promise.all(this.pending);
  }

  async resolve(seed: Pick<DumpObservation, 'signature' | 'receivedAtMs' | 'competitionScore'>, attempts = 8): Promise<DumpObservation | null> {
    if (this.cache.has(seed.signature)) return this.cache.get(seed.signature) ?? null;
    const current = this.inFlight.get(seed.signature);
    if (current) return current;
    const operation = this.fetch(seed, attempts).finally(() => this.inFlight.delete(seed.signature));
    this.inFlight.set(seed.signature, operation);
    return operation;
  }

  private async onLogs(signature: string, _slot: number): Promise<void> {
    if (this.stopped || !this.handler) return;
    const observation = await this.resolve({ signature, receivedAtMs: Date.now(), competitionScore: 0 });
    this.health.heartbeat('RpcSellObserver', 'confirmed transaction checked at slot ' + _slot);
    if (!observation || this.stopped) return;
    this.health.heartbeat('RpcSellObserver', 'confirmed sell at slot ' + observation.slot);
    await this.handler(observation);
  }

  private async fetch(seed: Pick<DumpObservation, 'signature' | 'receivedAtMs' | 'competitionScore'>, attempts: number): Promise<DumpObservation | null> {
    for (let attempt = 1; attempt <= Math.max(1, attempts); attempt++) {
      try {
        const response = await this.connection.getTransaction(seed.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
        if (response) {
          const observation = observationFromTransaction(response, seed.receivedAtMs, seed.competitionScore);
          this.remember(seed.signature, observation);
          this.health.heartbeat('RpcSellObserver', 'confirmed transaction resolved');
          return observation;
        }
      } catch (error) {
        if (attempt >= attempts) throw error;
      }
      if (attempt < attempts) await new Promise<void>((resolve) => setTimeout(resolve, 75 * attempt));
    }
    return null;
  }

  private remember(signature: string, observation: DumpObservation | null): void {
    this.cache.set(signature, observation);
    if (this.cache.size > MAX_CACHE_SIZE) this.cache.delete(this.cache.keys().next().value ?? '');
  }

  private async reportError(error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : 'confirmed transaction lookup failed';
    this.health.setStatus('RpcSellObserver', 'WARN', message);
    const now = Date.now();
    if (now - this.lastErrorReportAt < 5_000) return;
    this.lastErrorReportAt = now;
    await this.health.report('RpcSellObserver', 'WARN', message);
  }
}
