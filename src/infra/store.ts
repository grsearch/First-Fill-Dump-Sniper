import type { ConfigChange, HealthEvent, PoolState, PositionRecord, SignalRecord, TokenRecord, TradeRecord } from '../domain/types.js';

export interface Store {
  readonly kind: 'memory' | 'postgres';
  initialize(): Promise<void>;
  close(): Promise<void>;
  getToken(mint: string): Promise<TokenRecord | undefined>;
  listTokens(): Promise<TokenRecord[]>;
  upsertToken(token: TokenRecord): Promise<void>;
  getPool(address: string): Promise<PoolState | undefined>;
  getPoolByMint(mint: string): Promise<PoolState | undefined>;
  listPools(): Promise<PoolState[]>;
  upsertPool(pool: PoolState): Promise<void>;
  addSignal(signal: SignalRecord): Promise<boolean>;
  listSignals(limit?: number): Promise<SignalRecord[]>;
  addTrade(trade: TradeRecord): Promise<boolean>;
  updateTrade(trade: TradeRecord): Promise<void>;
  finalizeTradeAndPosition(trade: TradeRecord, position: PositionRecord): Promise<void>;
  listTrades(limit?: number): Promise<TradeRecord[]>;
  getOpenPosition(mint: string,executionMode?:'PAPER'|'LIVE'): Promise<PositionRecord | undefined>;
  getPosition(id: string): Promise<PositionRecord | undefined>;
  upsertPosition(position: PositionRecord): Promise<void>;
  listPositions(status?: 'OPEN' | 'CLOSED'): Promise<PositionRecord[]>;
  addHealthEvent(event: HealthEvent): Promise<void>;
  listHealthEvents(limit?: number): Promise<HealthEvent[]>;
  addConfigChange(change: ConfigChange): Promise<void>;
  listConfigChanges(limit?: number): Promise<ConfigChange[]>;
}

export class MemoryStore implements Store {
  readonly kind = 'memory' as const;
  private readonly tokens = new Map<string, TokenRecord>();
  private readonly pools = new Map<string, PoolState>();
  private readonly signals: SignalRecord[] = [];
  private readonly signalSignatures = new Set<string>();
  private readonly trades: TradeRecord[] = [];
  private readonly positions = new Map<string, PositionRecord>();
  private readonly healthEvents: HealthEvent[] = [];
  private readonly configChanges: ConfigChange[] = [];

  async initialize(): Promise<void> {}
  async close(): Promise<void> {}
  async getToken(mint: string): Promise<TokenRecord | undefined> { return this.tokens.get(mint); }
  async listTokens(): Promise<TokenRecord[]> { return [...this.tokens.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)); }
  async upsertToken(token: TokenRecord): Promise<void> { this.tokens.set(token.mint, token); }
  async getPool(address: string): Promise<PoolState | undefined> { return this.pools.get(address); }
  async getPoolByMint(mint: string): Promise<PoolState | undefined> { return [...this.pools.values()].find((pool) => pool.mint === mint); }
  async listPools(): Promise<PoolState[]> { return [...this.pools.values()]; }
  async upsertPool(pool: PoolState): Promise<void> { this.pools.set(pool.poolAddress, pool); }
  async addSignal(signal: SignalRecord): Promise<boolean> { if (this.signalSignatures.has(signal.dumpSignature)) return false; this.signalSignatures.add(signal.dumpSignature); this.signals.unshift(signal); return true; }
  async listSignals(limit = 100): Promise<SignalRecord[]> { return this.signals.slice(0, limit); }
  async addTrade(trade: TradeRecord): Promise<boolean> { if(this.trades.some((value)=>value.signature===trade.signature))return false;this.trades.unshift(trade);return true; }
  async updateTrade(trade: TradeRecord): Promise<void> { const index=this.trades.findIndex((value)=>value.id===trade.id);if(index<0)throw new Error('trade not found');this.trades[index]=trade; }
  async finalizeTradeAndPosition(trade: TradeRecord, position: PositionRecord): Promise<void> { await this.updateTrade(trade);await this.upsertPosition(position); }
  async listTrades(limit = 100): Promise<TradeRecord[]> { return this.trades.slice(0, limit); }
  async getOpenPosition(mint: string,executionMode?:'PAPER'|'LIVE'): Promise<PositionRecord | undefined> { return [...this.positions.values()].find((value) => value.mint === mint && value.status === 'OPEN'&&(!executionMode||value.executionMode===executionMode)); }
  async getPosition(id: string): Promise<PositionRecord | undefined> { return this.positions.get(id); }
  async upsertPosition(position: PositionRecord): Promise<void> { this.positions.set(position.id, position); }
  async listPositions(status?: 'OPEN' | 'CLOSED'): Promise<PositionRecord[]> {
    return [...this.positions.values()].filter((value) => status ? value.status === status : true).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async addHealthEvent(event: HealthEvent): Promise<void> { this.healthEvents.unshift(event); }
  async listHealthEvents(limit = 100): Promise<HealthEvent[]> { return this.healthEvents.slice(0, limit); }
  async addConfigChange(change: ConfigChange): Promise<void> { this.configChanges.unshift(change); }
  async listConfigChanges(limit = 100): Promise<ConfigChange[]> { return this.configChanges.slice(0, limit); }
}
