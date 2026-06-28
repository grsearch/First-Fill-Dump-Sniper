import { describe, expect, it } from 'vitest';
import type { StrategyConfig } from '../config.js';
import { MemoryStore } from '../infra/store.js';
import { RuntimeState } from './runtime-state.js';

const strategy: StrategyConfig = { minSellSizeSol:10,minImpactPct:10,buyAmountSol:1,takeProfitPct:5,stopLossPct:-25,forceExitAfterSlots:8,maxPoolAgeSlots:1,maxSignalAgeMs:180,maxPipelineLatencyMs:120,minZeroSlotRate:0.6,maxCompetitionScore:0.45 };

describe('RuntimeState', () => {
  it('rejects unsafe hot configuration values and unknown keys', async () => {
    const state = new RuntimeState('PAPER_MODE', strategy, new MemoryStore());
    await expect(state.updateStrategy({ stopLossPct: 25 }, 'test')).rejects.toThrow();
    await expect(state.updateStrategy({ maxCompetitionScore: 99 }, 'test')).rejects.toThrow();
    await expect(state.updateStrategy({ minSellSizeSol: -100 }, 'test')).rejects.toThrow();
    await expect(state.updateStrategy({ unknown: 1 } as never, 'test')).rejects.toThrow();
    expect(state.strategy).toEqual(strategy);
  });

  it('records a valid change and keeps live mode locked', async () => {
    const store = new MemoryStore();
    const state = new RuntimeState('PAPER_MODE', strategy, store);
    await state.updateStrategy({ takeProfitPct: 8 }, 'test');
    expect(state.strategy.takeProfitPct).toBe(8);
    expect(await store.listConfigChanges()).toHaveLength(1);
    expect(() => state.setMode('LIVE_MODE')).toThrow(/unavailable/);
  });
});
