import type { Store } from '../infra/store.js';
import type { HealthEvent, HealthStatus, TradingMode } from '../domain/types.js';

export interface ModuleHealth extends HealthEvent { lastHeartbeatAt: string; }

export class HealthMonitor {
  private readonly modules = new Map<string, ModuleHealth>();
  constructor(private readonly store: Store) {}

  async report(module: string, status: HealthStatus, message: string, latencyMs: number | null = null): Promise<void> {
    const createdAt = new Date().toISOString();
    const event: HealthEvent = { module, status, message, latencyMs, createdAt };
    this.modules.set(module, { ...event, lastHeartbeatAt: createdAt });
    await this.store.addHealthEvent(event);
  }

  heartbeat(module: string, message: string): void {
    this.setStatus(module, 'OK', message);
  }

  setStatus(module: string, status: HealthStatus, message: string, latencyMs: number | null = null): void {
    const createdAt = new Date().toISOString();
    this.modules.set(module, { module, status, message, latencyMs, createdAt, lastHeartbeatAt: createdAt });
  }

  get(module: string): ModuleHealth | undefined { return this.modules.get(module); }
  snapshot(): ModuleHealth[] { return [...this.modules.values()].sort((a, b) => a.module.localeCompare(b.module)); }

  canOpen(mode: TradingMode): boolean {
    if (mode !== 'PAPER_MODE') return false;
    const required = ['DBWriter', 'ShredstreamReceiver', 'PoolStateCache', 'Executor'];
    if (this.modules.has('RpcPoolSync')) required.push('RpcPoolSync', 'RpcSlotTracker');
    if (this.modules.has('RpcSellObserver')) required.push('RpcSellObserver');
    return required.every((name) => {
      const state = this.modules.get(name);
      if (state === undefined || state.status !== 'OK') return false;
      if (['ShredstreamReceiver', 'RpcPoolSync', 'RpcSlotTracker'].includes(name) && Date.now() - Date.parse(state.lastHeartbeatAt) > 5000) return false;
      return true;
    });
  }
}

export class LatencyTracker {
  private readonly samples: Array<{ pipelineMs: number; slotDelta: number }> = [];
  add(pipelineMs: number, slotDelta: number): void {
    if (!Number.isFinite(pipelineMs) || pipelineMs < 0 || !Number.isInteger(slotDelta) || slotDelta < 0) return;
    this.samples.push({ pipelineMs, slotDelta });
    if (this.samples.length > 1000) this.samples.shift();
  }
  stats() {
    const sorted = this.samples.map((x) => x.pipelineMs).sort((a, b) => a - b);
    const p95 = sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? 0 : 0;
    const zero = this.samples.filter((x) => x.slotDelta === 0).length;
    return { samples: this.samples.length, zeroSlotRate: this.samples.length ? zero / this.samples.length : 0, p95PipelineMs: p95 };
  }
}
