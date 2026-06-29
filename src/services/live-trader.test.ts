import { describe,expect,it } from 'vitest';
import { loadConfig,type StrategyConfig } from '../config.js';
import type { PoolState,PositionRecord,SignalRecord } from '../domain/types.js';
import { MemoryStore } from '../infra/store.js';
import { HealthMonitor } from './health.js';
import { LiveTrader } from './live-trader.js';
import { LiveExecutionError,type SolanaLiveExecutor } from './solana-live-executor.js';

const strategy:StrategyConfig={minSellSizeSol:5,minImpactPct:2,buyAmountSol:0.01,takeProfitPct:5,stopLossPct:-25,forceExitAfterSlots:8,maxPoolAgeSlots:4,maxSignalAgeMs:5000,maxPipelineLatencyMs:3000,minZeroSlotRate:0.6,maxCompetitionScore:0.45};
const pool:PoolState={mint:'mint',poolAddress:'pool',baseVaultAddress:null,quoteVaultAddress:null,baseReserveAtomic:'1000000000',quoteReserveLamports:'1000000000',baseDecimals:6,feeBps:25,lastUpdatedSlot:100,lastUpdatedAt:new Date().toISOString(),certain:true,source:'rpc'};
const signal:SignalRecord={id:'signal',traceId:'00000000-0000-0000-0000-000000000001',mint:'mint',poolAddress:'pool',dumpSignature:'dump',dumpSlot:100,routeType:'direct',sellSizeSol:5,estimatedImpactPct:3,estimatedRank:1,expectedSlotDelta:0,decision:'BUY',skipReason:null,totalLatencyMs:10,createdAt:new Date().toISOString()};
const feePlan={channel:'RPC' as const,computeUnitLimit:100000,priorityFeeMicroLamports:1000,priorityFeeLamports:100,jitoTipLamports:0,tpuPriorityScore:1,jitoAuctionScore:0,jitoTipAccount:null};

describe('LiveTrader',()=>{
  it('ignores historical paper positions and persists real landing slot speed',async()=>{
    const store=new MemoryStore();const health=new HealthMonitor(store);
    const paper:PositionRecord={id:'paper',traceId:'paper',mint:'old',poolAddress:'old',entrySlot:1,triggerSlot:1,entrySlotDelta:0,executionMode:'PAPER',exitSlot:null,entrySol:1,tokenAmountAtomic:'1',entryPriceSol:1,currentExitSol:1,exitSol:null,pnlSol:0,pnlPct:0,status:'OPEN',exitReason:null,createdAt:new Date().toISOString(),closedAt:null};await store.upsertPosition(paper);
    const executor={walletAddress:'wallet',balanceLamports:async()=>1_000_000_000,buy:async(_pool:string,_mint:string,_quote:bigint,onPrepared:(value:unknown)=>Promise<void>)=>{await onPrepared({signature:'live-buy',feePlan});return{signature:'live-buy',feePlan,slot:101,solLamports:10_000_000,tokenAmountAtomic:500_000n};}} as unknown as SolanaLiveExecutor;
    const trader=new LiveTrader(store,()=>strategy,loadConfig({NODE_ENV:'test'}).execution,executor,health);
    const position=await trader.open(signal,pool);
    expect(position.executionMode).toBe('LIVE');expect(position.entrySlotDelta).toBe(1);expect(position.triggerSlot).toBe(100);expect(position.entrySlot).toBe(101);
    expect((await store.listTrades())[0]?.status).toBe('LANDED');
  });

  it('fails closed after an ambiguous submission instead of risking a duplicate buy',async()=>{
    const store=new MemoryStore();const health=new HealthMonitor(store);let buyCalls=0;
    const executor={walletAddress:'wallet',balanceLamports:async()=>1_000_000_000,buy:async(_pool:string,_mint:string,_quote:bigint,onPrepared:(value:unknown)=>Promise<void>)=>{buyCalls++;await onPrepared({signature:'ambiguous-buy',feePlan});throw new LiveExecutionError('confirmation timed out','UNKNOWN');}} as unknown as SolanaLiveExecutor;
    const trader=new LiveTrader(store,()=>strategy,loadConfig({NODE_ENV:'test'}).execution,executor,health);
    await expect(trader.open(signal,pool)).rejects.toThrow('confirmation timed out');
    expect((await store.listTrades())[0]?.status).toBe('UNKNOWN');
    await expect(trader.open({...signal,id:'signal-2'},pool)).rejects.toThrow('unresolved live transaction');
    expect(buyCalls).toBe(1);
  });
});
