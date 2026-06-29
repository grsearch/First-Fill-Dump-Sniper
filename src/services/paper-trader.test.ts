import { describe,expect,it } from 'vitest';
import { MemoryStore } from '../infra/store.js';
import type { PoolState,SignalRecord } from '../domain/types.js';
import type { StrategyConfig } from '../config.js';
import { PaperTrader } from './paper-trader.js';

const strategy:StrategyConfig={minSellSizeSol:10,minImpactPct:10,buyAmountSol:1,takeProfitPct:5,stopLossPct:-25,forceExitAfterSlots:8,maxPoolAgeSlots:1,maxSignalAgeMs:180,maxPipelineLatencyMs:120,minZeroSlotRate:0.6,maxCompetitionScore:0.45};
const pool:PoolState={mint:'mint',poolAddress:'pool',baseVaultAddress:null,quoteVaultAddress:null,baseReserveAtomic:'1200000000000',quoteReserveLamports:'80000000000',baseDecimals:6,feeBps:100,lastUpdatedSlot:10,lastUpdatedAt:new Date().toISOString(),certain:true,source:'shred'};
const signal:SignalRecord={id:'s',traceId:'00000000-0000-0000-0000-000000000001',mint:'mint',poolAddress:'pool',dumpSignature:'d',dumpSlot:10,routeType:'direct',sellSizeSol:20,estimatedImpactPct:20,estimatedRank:1,expectedSlotDelta:0,decision:'BUY',skipReason:null,totalLatencyMs:20,createdAt:new Date().toISOString()};

describe('PaperTrader',()=>{
  it('opens and force-exits after configured slots',async()=>{const store=new MemoryStore();await store.initialize();const trader=new PaperTrader(store,()=>strategy);const opened=await trader.open(signal,pool);expect(opened.status).toBe('OPEN');await trader.markToMarket(pool,18);const closed=await store.getPosition(opened.id);expect(closed?.status).toBe('CLOSED');expect(closed?.exitReason).toBe('FORCE_EXIT_SLOTS');expect((await store.listTrades()).length).toBe(2);});
  it('closes from slot heartbeats and cannot create duplicate exit trades',async()=>{const store=new MemoryStore();await store.initialize();const trader=new PaperTrader(store,()=>strategy);const opened=await trader.open(signal,pool);await store.upsertPool({...pool,lastUpdatedSlot:18});await Promise.all([trader.onSlot(18),trader.onSlot(18)]);expect((await store.getPosition(opened.id))?.status).toBe('CLOSED');expect((await store.listTrades()).length).toBe(2);});
  it('still force-exits when the latest pool snapshot is stale or uncertain',async()=>{const store=new MemoryStore();await store.initialize();const trader=new PaperTrader(store,()=>strategy);const opened=await trader.open(signal,pool);await store.upsertPool({...pool,lastUpdatedSlot:10,certain:false});await trader.onSlot(18);const closed=await store.getPosition(opened.id);expect(closed?.status).toBe('CLOSED');expect(closed?.exitReason).toBe('FORCE_EXIT_SLOTS');expect(closed?.exitSol).toBe(opened.currentExitSol);});
  it('serializes concurrent opens for the same mint',async()=>{const store=new MemoryStore();await store.initialize();const trader=new PaperTrader(store,()=>strategy);const results=await Promise.allSettled([trader.open(signal,pool),trader.open({...signal,id:'s2',dumpSignature:'d2'},pool)]);expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);expect(results.filter(x=>x.status==='rejected')).toHaveLength(1);expect(await store.listPositions('OPEN')).toHaveLength(1);expect(await store.listTrades()).toHaveLength(1);});
});
