import { describe,expect,it } from 'vitest';
import { SignalEngine } from './signal-engine.js';
import type { DumpObservation,PoolState,TokenRecord } from './types.js';
import type { StrategyConfig } from '../config.js';

const strategy:StrategyConfig={minSellSizeSol:10,minImpactPct:10,buyAmountSol:1,takeProfitPct:5,stopLossPct:-25,forceExitAfterSlots:8,maxPoolAgeSlots:1,maxSignalAgeMs:180,maxPipelineLatencyMs:120,minZeroSlotRate:0.6,maxCompetitionScore:0.45};
const now=1000000;
const token:TokenRecord={id:'1',mint:'mint',symbol:'T',source:'manual',status:'ACTIVE',fdvUsd:1,liquidityUsd:1,priceUsd:1,ageSeconds:1,volume24hUsd:null,buyVolume24hUsd:null,sellVolume24hUsd:null,txns24h:null,buys24h:null,sells24h:null,priceChange24h:null,createdAt:new Date(0).toISOString(),updatedAt:new Date(0).toISOString(),removedAt:null,removeReason:null};
const pool:PoolState={mint:'mint',poolAddress:'pool',baseVaultAddress:null,quoteVaultAddress:null,baseReserveAtomic:'1000000000000',quoteReserveLamports:'100000000000',baseDecimals:6,feeBps:100,lastUpdatedSlot:9,lastUpdatedAt:new Date(0).toISOString(),certain:true,source:'manual'};
const observation:DumpObservation={signature:'sig-1',slot:10,mint:'mint',poolAddress:'pool',baseVaultAddress:null,quoteVaultAddress:null,routeType:'direct',isPumpSwapSell:true,parseCertain:true,sellTokenAmountAtomic:'200000000000',receivedAtMs:now-20,decodedAtMs:now-10,competitionScore:0.1};

describe('SignalEngine',()=>{
  it('opens a paper signal only when hard gates pass',()=>{const result=new SignalEngine().evaluate(observation,{mode:'PAPER_MODE',strategy,token,pool,openPositionExists:false,healthAllowsOpen:true,latency:{samples:0,zeroSlotRate:0,p95PipelineMs:0},nowMs:now});expect(result.signal.decision).toBe('BUY');expect(result.signal.sellSizeSol).toBeGreaterThan(10);expect(result.poolAfterDump).not.toBeNull();});
  it('rejects stale pool state',()=>{const result=new SignalEngine().evaluate({...observation,signature:'sig-2',slot:13},{mode:'PAPER_MODE',strategy,token,pool,openPositionExists:false,healthAllowsOpen:true,latency:{samples:50,zeroSlotRate:1,p95PipelineMs:20},nowMs:now});expect(result.signal.skipReason).toBe('STALE_POOL_STATE');});
  it('rejects routed transactions that cannot expose pre-execution CPI certainty',()=>{const result=new SignalEngine().evaluate({...observation,signature:'sig-3',routeType:'jupiter'},{mode:'PAPER_MODE',strategy,token,pool,openPositionExists:false,healthAllowsOpen:true,latency:{samples:50,zeroSlotRate:1,p95PipelineMs:20},nowMs:now});expect(result.signal.skipReason).toBe('UNSUPPORTED_ROUTE');});
  it('rejects a same-slot pool snapshot because it may already include the sell',()=>{const result=new SignalEngine().evaluate({...observation,signature:'sig-4'},{mode:'PAPER_MODE',strategy,token,pool:{...pool,lastUpdatedSlot:10},openPositionExists:false,healthAllowsOpen:true,latency:{samples:50,zeroSlotRate:1,p95PipelineMs:20},nowMs:now});expect(result.signal.skipReason).toBe('UNCERTAIN_POOL_STATE');});
  it('rejects a pool whose mint does not match the observation',()=>{const result=new SignalEngine().evaluate({...observation,signature:'sig-5'},{mode:'PAPER_MODE',strategy,token,pool:{...pool,mint:'other'},openPositionExists:false,healthAllowsOpen:true,latency:{samples:50,zeroSlotRate:1,p95PipelineMs:20},nowMs:now});expect(result.signal.skipReason).toBe('POOL_NOT_FOUND');});
});
