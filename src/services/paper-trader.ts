import { randomUUID } from 'node:crypto';
import type { StrategyConfig } from '../config.js';
import { atomicToUi, fixedFeeQuoter, lamportsToSol, solToLamports, type AmmQuoter } from '../domain/amm.js';
import type { ExitReason, PoolState, PositionRecord, SignalRecord, TradeRecord } from '../domain/types.js';
import type { Store } from '../infra/store.js';

export class PaperTrader {
  private operation: Promise<void> = Promise.resolve();
  constructor(private readonly store: Store, private readonly strategy: () => StrategyConfig, private readonly quoter: AmmQuoter = fixedFeeQuoter) {}

  async open(signal: SignalRecord, poolAfterDump: PoolState): Promise<PositionRecord> {
    return this.exclusive(() => this.openUnlocked(signal, poolAfterDump));
  }

  private async openUnlocked(signal: SignalRecord, poolAfterDump: PoolState): Promise<PositionRecord> {
    if (signal.decision !== 'BUY') throw new Error('cannot open from a skipped signal');
    if (await this.store.getOpenPosition(signal.mint)) throw new Error('an open position already exists');
    const config = this.strategy();
    const entrySol = config.buyAmountSol;
    const buy = this.quoter.projectSolBuy(poolAfterDump, solToLamports(entrySol));
    const tokenAmount = buy.quote.amountOut;
    const tokenUi = atomicToUi(tokenAmount, poolAfterDump.baseDecimals);
    const exitQuote = this.quoter.projectTokenSell(buy.pool, tokenAmount);
    const currentExitSol = lamportsToSol(exitQuote.quote.amountOut);
    const now = new Date().toISOString();
    const position: PositionRecord = { id:randomUUID(), traceId:signal.traceId, mint:signal.mint, poolAddress:signal.poolAddress, entrySlot:signal.dumpSlot, exitSlot:null, entrySol, tokenAmountAtomic:tokenAmount.toString(), entryPriceSol:entrySol/tokenUi, currentExitSol, exitSol:null, pnlSol:currentExitSol-entrySol, pnlPct:(currentExitSol/entrySol-1)*100, status:'OPEN', exitReason:null, createdAt:now, closedAt:null };
    const trade: TradeRecord = { id:randomUUID(), traceId:signal.traceId, mint:signal.mint, side:'BUY', signature:'paper:' + randomUUID(), slot:signal.dumpSlot, amountSol:entrySol, amountToken:tokenUi, priceSol:position.entryPriceSol, status:'PAPER_FILLED', exitReason:null, createdAt:now };
    await this.store.upsertPosition(position);
    await this.store.addTrade(trade);
    return position;
  }

  async markToMarket(pool: PoolState, currentSlot: number): Promise<PositionRecord[]> {
    return this.exclusive(() => this.markToMarketUnlocked(pool, currentSlot));
  }

  private async markToMarketUnlocked(pool: PoolState, currentSlot: number): Promise<PositionRecord[]> {
    const changed: PositionRecord[] = [];
    for (const position of await this.store.listPositions('OPEN')) {
      if (position.poolAddress !== pool.poolAddress || !pool.certain || !this.quoter.isReady(pool)) continue;
      const quote = this.quoter.projectTokenSell(pool, BigInt(position.tokenAmountAtomic));
      const exitSol = lamportsToSol(quote.quote.amountOut);
      const pnlSol = exitSol - position.entrySol;
      const pnlPct = (exitSol / position.entrySol - 1) * 100;
      const config = this.strategy();
      let reason: ExitReason | null = null;
      if (pnlPct >= config.takeProfitPct) reason = 'TAKE_PROFIT';
      else if (pnlPct <= config.stopLossPct) reason = 'STOP_LOSS';
      else if (currentSlot >= position.entrySlot + config.forceExitAfterSlots) reason = 'FORCE_EXIT_SLOTS';
      const updated: PositionRecord = { ...position, currentExitSol:exitSol, pnlSol, pnlPct };
      if (reason) await this.finish(updated, currentSlot, exitSol, reason, pool.baseDecimals);
      else await this.store.upsertPosition(updated);
      changed.push(reason ? { ...updated, status:'CLOSED', exitSlot:currentSlot, exitSol, exitReason:reason, closedAt:new Date().toISOString() } : updated);
    }
    return changed;
  }

  async closeManually(positionId: string, pool: PoolState, currentSlot: number): Promise<PositionRecord> {
    return this.exclusive(() => this.closeManuallyUnlocked(positionId, pool, currentSlot));
  }

  private async closeManuallyUnlocked(positionId: string, pool: PoolState, currentSlot: number): Promise<PositionRecord> {
    const position = await this.store.getPosition(positionId);
    if (!position || position.status !== 'OPEN') throw new Error('open position not found');
    if (position.poolAddress !== pool.poolAddress || !pool.certain || !this.quoter.isReady(pool)) throw new Error('fresh and certain pool state is required');
    const quote = this.quoter.projectTokenSell(pool, BigInt(position.tokenAmountAtomic));
    const exitSol = lamportsToSol(quote.quote.amountOut);
    const marked = { ...position, currentExitSol:exitSol, pnlSol:exitSol-position.entrySol, pnlPct:(exitSol/position.entrySol-1)*100 };
    return this.finish(marked, currentSlot, exitSol, 'MANUAL', pool.baseDecimals);
  }

  async onSlot(currentSlot: number): Promise<void> {
    await this.exclusive(async () => {
      const config = this.strategy();
      const poolsToMark = new Map<string, PoolState>();
      for (const position of await this.store.listPositions('OPEN')) {
        const pool = await this.store.getPool(position.poolAddress);
        if (!pool) continue;
        const age = currentSlot - pool.lastUpdatedSlot;
        const fresh = age >= 0 && age <= config.maxPoolAgeSlots && pool.certain && this.quoter.isReady(pool);
        const forceExitDue = currentSlot >= position.entrySlot + config.forceExitAfterSlots;
        if (forceExitDue && !fresh) {
          await this.finish(position, currentSlot, position.currentExitSol, 'FORCE_EXIT_SLOTS', pool.baseDecimals);
        } else if (fresh) {
          poolsToMark.set(pool.poolAddress, pool);
        }
      }
      for (const pool of poolsToMark.values()) await this.markToMarketUnlocked(pool, currentSlot);
    });
  }

  private async finish(position: PositionRecord, slot: number, exitSol: number, reason: ExitReason, decimals: number): Promise<PositionRecord> {
    const now = new Date().toISOString();
    const closed: PositionRecord = { ...position, exitSlot:slot, exitSol, currentExitSol:exitSol, status:'CLOSED', exitReason:reason, closedAt:now };
    const amountToken = atomicToUi(BigInt(position.tokenAmountAtomic), decimals);
    const trade: TradeRecord = { id:randomUUID(), traceId:position.traceId, mint:position.mint, side:'SELL', signature:'paper:' + randomUUID(), slot, amountSol:exitSol, amountToken, priceSol:exitSol/amountToken, status:'PAPER_FILLED', exitReason:reason, createdAt:now };
    await this.store.upsertPosition(closed);
    await this.store.addTrade(trade);
    return closed;
  }

  private async exclusive<T>(action: () => Promise<T>): Promise<T> {
    const previous = this.operation;
    let release!: () => void;
    this.operation = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try { return await action(); }
    finally { release(); }
  }
}
