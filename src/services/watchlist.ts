import { randomUUID } from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import type { AppConfig } from '../config.js';
import type { TokenRecord } from '../domain/types.js';
import type { Store } from '../infra/store.js';
import { BirdeyeClient } from './birdeye.js';
import { HealthMonitor } from './health.js';

export class WatchlistService {
  constructor(private readonly store: Store, private readonly birdeye: BirdeyeClient, private readonly config: AppConfig['eligibility'], private readonly health: HealthMonitor) {}

  async add(network: string, address: string, symbol = '', source: 'webhook' | 'manual' = 'webhook'): Promise<TokenRecord> {
    if (network.toLowerCase() !== 'solana') throw new Error('network must be solana');
    const mint = new PublicKey(address).toBase58();
    const existing = await this.store.getToken(mint);
    if (existing && existing.status !== 'REMOVED') return existing;
    const now = new Date().toISOString();
    const token: TokenRecord = { id: existing?.id ?? randomUUID(), mint, symbol: symbol.trim() || this.shortMint(mint), source, status: 'PENDING_ELIGIBILITY', fdvUsd:null, liquidityUsd:null, priceUsd:null, ageSeconds:null, volume24hUsd:null, buyVolume24hUsd:null, sellVolume24hUsd:null, txns24h:null, buys24h:null, sells24h:null, priceChange24h:null, createdAt:existing?.createdAt ?? now, updatedAt:now, removedAt:null, removeReason:null };
    await this.store.upsertToken(token);
    if (!this.birdeye.configured) return token;
    return this.refresh(token);
  }

  async refresh(token: TokenRecord): Promise<TokenRecord> {
    try {
      const m = await this.birdeye.tokenOverview(token.mint);
      const missing = m.fdvUsd === null || m.liquidityUsd === null || m.ageSeconds === null;
      let reason: string | null = null;
      if (missing) reason = 'MISSING_REQUIRED_METRICS';
      else if (m.fdvUsd! <= this.config.minFdvUsd) reason = 'FDV_TOO_LOW';
      else if (m.fdvUsd! >= this.config.maxFdvUsd) reason = 'FDV_TOO_HIGH';
      else if (m.liquidityUsd! <= this.config.minLiquidityUsd) reason = 'LIQUIDITY_TOO_LOW';
      else if (m.ageSeconds! > this.config.maxTokenAgeSeconds) reason = 'TOKEN_TOO_OLD';
      const updated: TokenRecord = { ...token, symbol: m.symbol || token.symbol, status: reason ? 'REJECTED' : 'ACTIVE', fdvUsd:m.fdvUsd, liquidityUsd:m.liquidityUsd, priceUsd:m.priceUsd, ageSeconds:m.ageSeconds, volume24hUsd:m.volume24hUsd, buyVolume24hUsd:m.buyVolume24hUsd, sellVolume24hUsd:m.sellVolume24hUsd, txns24h:m.txns24h, buys24h:m.buys24h, sells24h:m.sells24h, priceChange24h:m.priceChange24h, updatedAt:new Date().toISOString(), removeReason:reason };
      await this.store.upsertToken(updated);
      await this.health.report('TokenWatchdog', 'OK', 'eligibility refreshed for ' + token.mint);
      return updated;
    } catch (error) {
      await this.health.report('TokenWatchdog', 'WARN', error instanceof Error ? error.message : 'Birdeye refresh failed');
      return token;
    }
  }

  async remove(mint: string, reason = 'MANUAL'): Promise<TokenRecord | undefined> {
    const token = await this.store.getToken(mint);
    if (!token) return undefined;
    const now = new Date().toISOString();
    const removed: TokenRecord = { ...token, status:'REMOVED', removedAt:now, updatedAt:now, removeReason:reason };
    await this.store.upsertToken(removed);
    return removed;
  }

  async expireOld(): Promise<number> {
    let count = 0;
    for (const token of await this.store.listTokens()) {
      if (token.status !== 'ACTIVE' || token.ageSeconds === null) continue;
      const elapsedSeconds = Math.max(0, (Date.now() - Date.parse(token.updatedAt)) / 1000);
      const effectiveAge = token.ageSeconds + elapsedSeconds;
      if (effectiveAge > this.config.maxTokenAgeSeconds) {
        await this.remove(token.mint, 'TOKEN_TOO_OLD');
        count++;
      } else if (elapsedSeconds >= 30) {
        await this.store.upsertToken({ ...token, ageSeconds: effectiveAge, updatedAt: new Date().toISOString() });
      }
    }
    return count;
  }

  private shortMint(mint: string): string { return mint.slice(0, 4) + '...' + mint.slice(-4); }
}
