import { describe, expect, it } from 'vitest';
import type { StrategyConfig } from '../config.js';
import { SignalEngine } from '../domain/signal-engine.js';
import type { DumpObservation, PoolState, TokenRecord } from '../domain/types.js';
import { MemoryStore } from '../infra/store.js';
import { HealthMonitor, LatencyTracker } from './health.js';
import type { LiveTrader } from './live-trader.js';
import { RuntimeState } from './runtime-state.js';
import { TradingService } from './trading-service.js';

const strategy: StrategyConfig = { minSellSizeSol:10,minImpactPct:10,buyAmountSol:1,takeProfitPct:5,stopLossPct:-25,forceExitAfterSlots:8,maxPoolAgeSlots:1,maxSignalAgeMs:180,maxPipelineLatencyMs:120,minZeroSlotRate:0.6,maxCompetitionScore:0.45 };
const pool: PoolState = { mint:'mint',poolAddress:'pool',baseVaultAddress:null,quoteVaultAddress:null,baseReserveAtomic:'1000000000000',quoteReserveLamports:'100000000000',baseDecimals:6,feeBps:100,lastUpdatedSlot:9,lastUpdatedAt:new Date().toISOString(),certain:true,source:'manual' };
const token: TokenRecord = { id:'1',mint:'mint',symbol:'T',source:'manual',status:'ACTIVE',fdvUsd:1,liquidityUsd:1,priceUsd:1,ageSeconds:1,volume24hUsd:null,buyVolume24hUsd:null,sellVolume24hUsd:null,txns24h:null,buys24h:null,sells24h:null,priceChange24h:null,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),removedAt:null,removeReason:null };
const observation = (signature: string): DumpObservation => ({ signature,slot:10,mint:'mint',poolAddress:'pool',baseVaultAddress:null,quoteVaultAddress:null,source:'dev',confirmationStatus:'confirmed',routeType:'direct',isPumpSwapSell:true,parseCertain:true,sellTokenAmountAtomic:'200000000000',preBaseReserveAtomic:null,postBaseReserveAtomic:null,preQuoteReserveLamports:null,postQuoteReserveLamports:null,receivedAtMs:Date.now(),decodedAtMs:Date.now(),competitionScore:0 });

async function setup() {
  const store = new MemoryStore();
  await store.upsertToken(token); await store.upsertPool(pool);
  const health = new HealthMonitor(store);
  for (const name of ['DBWriter','ShredstreamReceiver','PoolStateCache','Executor']) health.heartbeat(name,'ready');
  const state = new RuntimeState('LIVE_MODE',strategy,store,true);
  const live={open:async(signal:{traceId:string;mint:string;poolAddress:string;dumpSlot:number})=>{const now=new Date().toISOString();const position={id:signal.traceId,traceId:signal.traceId,mint:signal.mint,poolAddress:signal.poolAddress,entrySlot:signal.dumpSlot,triggerSlot:signal.dumpSlot,entrySlotDelta:0,executionMode:'LIVE' as const,exitSlot:null,entrySol:1,tokenAmountAtomic:'1',entryPriceSol:1,currentExitSol:1,exitSol:null,pnlSol:0,pnlPct:0,status:'OPEN' as const,exitReason:null,createdAt:now,closedAt:null};await store.upsertPosition(position);return position;},markToMarket:async()=>[]} as unknown as LiveTrader;
  const service = new TradingService(store,new SignalEngine(),state,health,new LatencyTracker(),live);
  return { store,service };
}

describe('TradingService concurrency and idempotency', () => {
  it('allows only one concurrent open per mint', async () => {
    const { store,service } = await setup();
    const results = await Promise.all([service.handleObservation(observation('a')),service.handleObservation(observation('b'))]);
    expect(results.filter(x=>x.decision==='BUY')).toHaveLength(1);
    expect(results.some(x=>x.skipReason==='OPEN_POSITION_EXISTS')).toBe(true);
    expect(await store.listPositions('OPEN')).toHaveLength(1);
  });

  it('does not execute a signature that was already persisted', async () => {
    const { store,service } = await setup();
    const duplicate = observation('persisted');
    const prior = new SignalEngine().evaluate(duplicate,{mode:'MONITOR_ONLY',strategy,token,pool,openPositionExists:false,healthAllowsOpen:false,latency:{samples:0,zeroSlotRate:0,p95PipelineMs:0},nowMs:Date.now()}).signal;
    expect(await store.addSignal(prior)).toBe(true);
    const result = await service.handleObservation(duplicate);
    expect(result.skipReason).toBe('DUPLICATE_SIGNAL');
    expect(await store.listPositions('OPEN')).toHaveLength(0);
  });
});
