import { afterEach, describe, expect, it, vi } from 'vitest';
import { BirdeyeClient } from './birdeye.js';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('BirdeyeClient', () => {
  it('uses token creation info for age instead of overview guesses', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:10:00Z'));
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      const data = url.includes('token_creation_info') ? { blockUnixTime: Date.now() / 1000 - 90 } : { symbol:'T',fdv:50000,liquidity:20000,creationTime:Date.now()/1000-9999 };
      return new Response(JSON.stringify({ success:true,data }), { status:200,headers:{'content-type':'application/json'} });
    }));
    const metrics = await new BirdeyeClient('key').tokenOverview('mint');
    expect(metrics.ageSeconds).toBe(90);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
