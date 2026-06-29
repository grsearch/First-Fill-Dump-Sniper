import type { DumpObservation, PoolState, SignalRecord } from '../domain/types.js';
import { SignalEngine } from '../domain/signal-engine.js';
import type { Store } from '../infra/store.js';
import { HealthMonitor, LatencyTracker } from './health.js';
import { LiveTrader } from './live-trader.js';
import { RuntimeState } from './runtime-state.js';

export class TradingService {
  private readonly mintOperations = new Map<string, Promise<void>>();
  constructor(private readonly store: Store, private readonly engine: SignalEngine, private readonly state: RuntimeState, private readonly health: HealthMonitor, private readonly latency: LatencyTracker, private readonly live: LiveTrader|null) {}

  async handleObservation(observation: DumpObservation): Promise<SignalRecord> {
    return this.exclusiveMint(observation.mint, () => this.handleObservationUnlocked(observation));
  }

  private async handleObservationUnlocked(observation: DumpObservation): Promise<SignalRecord> {
    this.health.heartbeat('ShredstreamReceiver', 'received slot ' + observation.slot);
    const token = await this.store.getToken(observation.mint);
    const pool = await this.store.getPool(observation.poolAddress);
    await this.health.report('PoolStateCache', pool?.certain ? 'OK' : 'WARN', pool ? (pool.certain ? 'pool state ready' : 'pool state uncertain') : 'pool not found');
    const open = await this.store.getOpenPosition(observation.mint,'LIVE');
    const evaluation = this.engine.evaluate(observation, { mode:this.state.mode, strategy:this.state.strategy, token, pool, openPositionExists:Boolean(open), healthAllowsOpen:this.health.canOpen(this.state.mode), latency:this.latency.stats(), nowMs:Date.now() });
    const inserted = await this.store.addSignal(evaluation.signal);
    if (!inserted) return { ...evaluation.signal, decision:'SKIP', skipReason:'DUPLICATE_SIGNAL' };
    if (evaluation.signal.decision === 'BUY' && evaluation.poolAfterDump) {
      if(!this.live)throw new Error('live executor is unavailable');
      await this.live.open(evaluation.signal, evaluation.poolAfterDump);
    }
    return evaluation.signal;
  }

  async updatePool(pool: PoolState): Promise<void> {
    await this.store.upsertPool(pool);
    this.health.setStatus('PoolStateCache', pool.certain ? 'OK' : 'WARN', 'pool updated at slot ' + pool.lastUpdatedSlot);
    await this.live?.markToMarket(pool, pool.lastUpdatedSlot);
  }

  private async exclusiveMint<T>(mint: string, action: () => Promise<T>): Promise<T> {
    const previous = this.mintOperations.get(mint) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    this.mintOperations.set(mint, current);
    await previous;
    try { return await action(); }
    finally { release(); if (this.mintOperations.get(mint) === current) this.mintOperations.delete(mint); }
  }
}
