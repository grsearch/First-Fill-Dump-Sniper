export interface TokenMetrics {
  symbol: string | null;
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
}

type Json = Record<string, unknown>;
const numberOrNull = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;

export class BirdeyeClient {
  constructor(private readonly apiKey: string | undefined) {}
  get configured(): boolean { return Boolean(this.apiKey); }

  async tokenOverview(mint: string): Promise<TokenMetrics> {
    if (!this.apiKey) throw new Error('BIRDEYE_API_KEY is not configured');
    const [d, creation] = await Promise.all([
      this.get('/defi/token_overview', mint),
      this.get('/defi/token_creation_info', mint),
    ]);
    const nestedCreation = [creation, creation.txInfo, creation.transaction]
      .filter((value): value is Json => typeof value === 'object' && value !== null);
    const created = nestedCreation
      .map((value) => numberOrNull(value.blockUnixTime ?? value.block_unix_time ?? value.blockTimestamp ?? value.timestamp ?? value.createdAt))
      .find((value) => value !== null)
      ?? numberOrNull(d.creationTime ?? d.createdAt ?? d.firstTradeUnixTime);
    const createdSeconds = created === null ? null : created > 100000000000 ? created / 1000 : created;
    return {
      symbol: typeof d.symbol === 'string' ? d.symbol : null,
      fdvUsd: numberOrNull(d.fdv ?? d.marketCap),
      liquidityUsd: numberOrNull(d.liquidity),
      priceUsd: numberOrNull(d.price),
      ageSeconds: createdSeconds === null ? null : Math.max(0, Date.now() / 1000 - createdSeconds),
      volume24hUsd: numberOrNull(d.v24hUSD),
      buyVolume24hUsd: numberOrNull(d.vBuy24hUSD),
      sellVolume24hUsd: numberOrNull(d.vSell24hUSD),
      txns24h: numberOrNull(d.trade24h),
      buys24h: numberOrNull(d.buy24h),
      sells24h: numberOrNull(d.sell24h),
      priceChange24h: numberOrNull(d.priceChange24hPercent),
    };
  }

  private async get(path: string, mint: string): Promise<Json> {
    const apiKey = this.apiKey;
    if (!apiKey) throw new Error('BIRDEYE_API_KEY is not configured');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch('https://public-api.birdeye.so' + path + '?address=' + encodeURIComponent(mint), {
        headers: { 'X-API-KEY': apiKey, 'x-chain': 'solana', accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error('Birdeye returned HTTP ' + response.status);
      const body = await response.json() as Json;
      if (body.success !== true || typeof body.data !== 'object' || body.data === null) throw new Error('Birdeye returned an invalid response');
      return body.data as Json;
    } finally { clearTimeout(timeout); }
  }
}
