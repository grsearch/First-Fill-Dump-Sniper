import { canonicalPumpPoolPda } from '@pump-fun/pump-swap-sdk';
import { PublicKey, type AccountInfo } from '@solana/web3.js';
import type { DumpObservation, PoolState } from '../domain/types.js';
import type { Store } from '../infra/store.js';
import { HealthMonitor } from './health.js';
import { PumpSwapQuoter } from './pump-swap-quoter.js';

const POLL_MS = 750;
const ERROR_REPORT_INTERVAL_MS = 5_000;

function tokenAmount(account: AccountInfo<Buffer> | null): bigint {
  if (!account || account.data.length < 72) throw new Error('token vault account is missing or malformed');
  return account.data.readBigUInt64LE(64);
}

export class PoolStateSynchronizer {
  private pollTimer: NodeJS.Timeout | null = null;
  private slotListenerId: number | null = null;
  private pollPromise: Promise<void> | null = null;
  private slotWork: Promise<void> = Promise.resolve();
  private stopped = true;
  private lastErrorReportAt = 0;
  private readonly loading = new Map<string, Promise<PoolState | undefined>>();

  constructor(
    private readonly store: Store,
    private readonly health: HealthMonitor,
    readonly quoter: PumpSwapQuoter,
    private readonly onPool: (pool: PoolState) => Promise<void>,
    private readonly onSlot: (slot: number) => Promise<void>,
  ) {}

  async start(): Promise<void> {
    this.stopped = false;
    this.slotListenerId = this.quoter.connection.onSlotChange((info) => {
      this.health.heartbeat('RpcSlotTracker', 'slot ' + info.slot);
      this.slotWork = this.slotWork.then(() => this.onSlot(info.slot)).catch((error: unknown) => this.reportError(error));
    });
    this.pollTimer = setInterval(() => { void this.triggerPoll(); }, POLL_MS);
    this.pollTimer.unref();
    await this.health.report('RpcPoolSync', 'OK', 'RPC pool synchronization started');

    const [pools, tokens] = await Promise.all([this.store.listPools(), this.store.listTokens()]);
    for (const pool of pools) if (pool.source !== 'manual' || pool.feeBps === null) await this.ensureAddress(pool.poolAddress, pool.mint);
    for (const token of tokens) if (token.status === 'ACTIVE') await this.ensureMint(token.mint);
    await this.triggerPoll();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    if (this.pollPromise) await this.pollPromise;
    await this.slotWork;
    if (this.slotListenerId !== null) {
      try { await this.quoter.connection.removeSlotChangeListener(this.slotListenerId); }
      catch (error) { this.health.setStatus('RpcSlotTracker', 'WARN', error instanceof Error ? error.message : 'failed to stop RPC slot listener'); }
    }
    this.slotListenerId = null;
  }

  async ensureMint(mint: string): Promise<PoolState | undefined> {
    try {
      const address = canonicalPumpPoolPda(new PublicKey(mint)).toBase58();
      return await this.ensureAddress(address, mint);
    } catch (error) {
      await this.reportError(error);
      return undefined;
    }
  }

  async ensurePool(observation: DumpObservation): Promise<PoolState | undefined> {
    const existing = await this.store.getPool(observation.poolAddress);
    if (existing && this.quoter.isReady(existing)) {
      const vaultsMatch = (!observation.baseVaultAddress || observation.baseVaultAddress === existing.baseVaultAddress)
        && (!observation.quoteVaultAddress || observation.quoteVaultAddress === existing.quoteVaultAddress);
      if (existing.mint === observation.mint && vaultsMatch) return existing;
      await this.health.report('RpcPoolSync', 'WARN', 'decoded sell accounts do not match the cached on-chain pool');
      return undefined;
    }
    const loaded = await this.ensureAddress(observation.poolAddress, observation.mint);
    if (!loaded) return undefined;
    const vaultsMatch = (!observation.baseVaultAddress || observation.baseVaultAddress === loaded.baseVaultAddress)
      && (!observation.quoteVaultAddress || observation.quoteVaultAddress === loaded.quoteVaultAddress);
    if (loaded.mint !== observation.mint || !vaultsMatch) {
      await this.health.report('RpcPoolSync', 'WARN', 'decoded sell accounts do not match the on-chain pool');
      return undefined;
    }
    return loaded;
  }

  private async ensureAddress(poolAddress: string, expectedMint?: string): Promise<PoolState | undefined> {
    const pending = this.loading.get(poolAddress);
    if (pending) return pending;
    const operation = this.loadAddress(poolAddress, expectedMint).finally(() => this.loading.delete(poolAddress));
    this.loading.set(poolAddress, operation);
    return operation;
  }

  private async loadAddress(poolAddress: string, expectedMint?: string): Promise<PoolState | undefined> {
    try {
      const pool = await this.quoter.loadPool(poolAddress);
      if (expectedMint && pool.mint !== expectedMint) throw new Error('on-chain pool mint mismatch');
      await this.onPool(pool);
      this.health.heartbeat('RpcPoolSync', 'loaded pool ' + poolAddress);
      return pool;
    } catch (error) {
      await this.reportError(error);
      return undefined;
    }
  }

  private async poll(): Promise<void> {
    if (this.stopped) return;
    try {
      let failed = false;
      let pools = await this.store.listPools();
      for (const pool of pools) {
        if (pool.feeBps === null && !this.quoter.isReady(pool)) await this.ensureAddress(pool.poolAddress, pool.mint);
      }
      pools = (await this.store.listPools()).filter((pool) => pool.feeBps === null && pool.baseVaultAddress && pool.quoteVaultAddress);
      for (let offset = 0; offset < pools.length; offset += 50) {
        const batch = pools.slice(offset, offset + 50);
        const keys = batch.flatMap((pool) => [new PublicKey(pool.baseVaultAddress!), new PublicKey(pool.quoteVaultAddress!)]);
        const response = await this.quoter.connection.getMultipleAccountsInfoAndContext(keys, { commitment: 'processed' });
        for (let index = 0; index < batch.length; index++) {
          const pool = batch[index]!;
          try {
            const base = tokenAmount(response.value[index * 2] ?? null);
            const quote = tokenAmount(response.value[index * 2 + 1] ?? null);
            if (base <= 0n || quote <= 0n) throw new Error('pool vault balance is zero');
            await this.onPool({
              ...pool,
              baseReserveAtomic: base.toString(),
              quoteReserveLamports: quote.toString(),
              lastUpdatedSlot: response.context.slot,
              lastUpdatedAt: new Date().toISOString(),
              certain: true,
              source: 'rpc',
            });
          } catch (error) {
            failed = true;
            await this.store.upsertPool({ ...pool, certain:false });
            await this.reportError(error);
          }
        }
      }
      if (!failed) this.health.heartbeat('RpcPoolSync', 'pool state refreshed');
    } catch (error) {
      await this.reportError(error);
    }
  }

  private triggerPoll(): Promise<void> {
    if (this.pollPromise) return this.pollPromise;
    const operation = this.poll().finally(() => { if (this.pollPromise === operation) this.pollPromise = null; });
    this.pollPromise = operation;
    return operation;
  }

  private async reportError(error: unknown): Promise<void> {
    const now = Date.now();
    const message = error instanceof Error ? error.message : 'RPC pool synchronization failed';
    this.health.setStatus('RpcPoolSync', 'WARN', message);
    if (now - this.lastErrorReportAt < ERROR_REPORT_INTERVAL_MS) return;
    this.lastErrorReportAt = now;
    await this.health.report('RpcPoolSync', 'WARN', message);
  }
}
