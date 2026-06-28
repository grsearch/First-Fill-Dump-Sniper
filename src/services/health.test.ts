import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryStore } from '../infra/store.js';
import { HealthMonitor } from './health.js';

afterEach(() => vi.useRealTimers());

describe('HealthMonitor', () => {
  it('fails closed on warnings and stale heartbeats', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const health = new HealthMonitor(new MemoryStore());
    for (const name of ['DBWriter', 'ShredstreamReceiver', 'PoolStateCache', 'Executor']) health.heartbeat(name, 'ready');
    expect(health.canOpen('PAPER_MODE')).toBe(true);
    await health.report('PoolStateCache', 'WARN', 'stale');
    expect(health.canOpen('PAPER_MODE')).toBe(false);
    health.heartbeat('PoolStateCache', 'ready');
    vi.advanceTimersByTime(5001);
    expect(health.canOpen('PAPER_MODE')).toBe(false);
  });

  it('requires fresh RPC slot health whenever RPC synchronization is enabled', () => {
    const health = new HealthMonitor(new MemoryStore());
    for (const name of ['DBWriter', 'ShredstreamReceiver', 'PoolStateCache', 'Executor', 'RpcPoolSync']) health.heartbeat(name, 'ready');
    expect(health.canOpen('PAPER_MODE')).toBe(false);
    health.heartbeat('RpcSlotTracker', 'ready');
    expect(health.canOpen('PAPER_MODE')).toBe(true);
  });
});
