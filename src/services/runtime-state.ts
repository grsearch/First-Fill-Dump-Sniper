import { randomUUID } from 'node:crypto';
import { strategyPatchSchema, type StrategyConfig } from '../config.js';
import type { Store } from '../infra/store.js';
import type { TradingMode } from '../domain/types.js';

export class RuntimeState {
  private modeValue: TradingMode;
  private strategyValue: StrategyConfig;
  constructor(initialMode: TradingMode, strategy: StrategyConfig, private readonly store: Store,private readonly liveAvailable=false) { this.modeValue=initialMode; this.strategyValue={...strategy}; }
  get mode(): TradingMode { return this.modeValue; }
  get strategy(): StrategyConfig { return { ...this.strategyValue }; }
  setMode(mode: TradingMode): void {
    if (mode === 'LIVE_MODE'&&!this.liveAvailable) throw new Error('LIVE_MODE is unavailable: live execution is not configured');
    this.modeValue = mode;
  }
  async updateStrategy(patch: Partial<StrategyConfig>, changedBy: string): Promise<StrategyConfig> {
    const validated = strategyPatchSchema.parse(patch);
    const allowed = Object.keys(this.strategyValue) as Array<keyof StrategyConfig>;
    for (const key of Object.keys(validated) as Array<keyof StrategyConfig>) {
      if (!allowed.includes(key)) throw new Error('unknown config key: ' + key);
      const next = validated[key];
      if (typeof next !== 'number' || !Number.isFinite(next)) throw new Error('config values must be finite numbers');
      const old = this.strategyValue[key];
      if (next === old) continue;
      this.strategyValue = { ...this.strategyValue, [key]: next };
      await this.store.addConfigChange({ id:randomUUID(), key, oldValue:old, newValue:next, changedBy, createdAt:new Date().toISOString() });
    }
    return this.strategy;
  }
}
