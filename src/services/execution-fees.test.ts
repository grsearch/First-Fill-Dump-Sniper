import { PublicKey } from '@solana/web3.js';
import { describe,expect,it } from 'vitest';
import { loadConfig } from '../config.js';
import { ExecutionFeePlanner,feePlanFromSamples,percentile } from './execution-fees.js';

describe('execution fee models',()=>{
  it('keeps TPU priority and Jito auction scores separate',()=>{
    const config=loadConfig({NODE_ENV:'test'}).execution;
    expect(percentile([100,400,200,300],75)).toBe(300);
    const jito=feePlanFromSamples('JITO',100000,[100,400,200,300],50000,config);
    expect(jito.priorityFeeMicroLamports).toBe(config.minPriorityFeeMicroLamports);
    expect(jito.jitoTipLamports).toBe(50000);
    expect(jito.tpuPriorityScore).toBeGreaterThan(0);
    expect(jito.jitoAuctionScore).toBeGreaterThan(0);
    const rpc=feePlanFromSamples('RPC',100000,[100,400,200,300],50000,config);
    expect(rpc.jitoTipLamports).toBe(0);
    expect(rpc.jitoAuctionScore).toBe(0);
  });

  it('falls back to a valid official Jito tip account when discovery is unavailable',async()=>{
    const config=loadConfig({NODE_ENV:'test'}).execution;
    const connection={getRecentPrioritizationFees:async()=>[]} as never;
    const fetcher=(async()=>{throw new Error('offline');}) as typeof fetch;
    const plan=await new ExecutionFeePlanner(connection,config,fetcher).plan([PublicKey.default],100000);
    expect(plan.jitoTipAccount).toBeInstanceOf(PublicKey);
    expect(new PublicKey(plan.jitoTipAccount!.toBytes()).equals(plan.jitoTipAccount!)).toBe(true);
  });
});
