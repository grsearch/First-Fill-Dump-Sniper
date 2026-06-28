import { describe, expect, it, vi } from 'vitest';
import { BirdeyeClient } from './birdeye.js';
import { HealthMonitor } from './health.js';
import { WatchlistService } from './watchlist.js';
import { MemoryStore } from '../infra/store.js';
import type { TokenRecord } from '../domain/types.js';

describe('WatchlistService', () => {
  it('advances token age with wall time and expires old entries', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:02:00Z'));
    const store = new MemoryStore();
    const token: TokenRecord = { id:'1',mint:'mint',symbol:'T',source:'manual',status:'ACTIVE',fdvUsd:1,liquidityUsd:1,priceUsd:1,ageSeconds:50,volume24hUsd:null,buyVolume24hUsd:null,sellVolume24hUsd:null,txns24h:null,buys24h:null,sells24h:null,priceChange24h:null,createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:01:00Z',removedAt:null,removeReason:null };
    await store.upsertToken(token);
    const service = new WatchlistService(store, new BirdeyeClient(undefined), { minFdvUsd:1,maxFdvUsd:100,minLiquidityUsd:1,maxTokenAgeSeconds:100 }, new HealthMonitor(store));
    expect(await service.expireOld()).toBe(1);
    expect((await store.getToken('mint'))?.status).toBe('REMOVED');
    vi.useRealTimers();
  });
});
