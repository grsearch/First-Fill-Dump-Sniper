import { randomInt } from 'node:crypto';
import { PublicKey, type Connection } from '@solana/web3.js';
import type { AppConfig } from '../config.js';
import type { ExecutionChannel } from '../domain/types.js';

const STATIC_JITO_TIP_ACCOUNTS = [
  '96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5',
  'HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe',
  'Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY',
  'ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49',
  'DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh',
  'ADuUkR4vqLUMWXx9gh6D6L8pMSawimctcNZ5pGwDcEt',
  'DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL',
  '3AVi9Tg9Uo68tZfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT',
];

export interface FeePlan {
  channel: ExecutionChannel;
  computeUnitLimit: number;
  priorityFeeMicroLamports: number;
  priorityFeeLamports: number;
  jitoTipLamports: number;
  tpuPriorityScore: number;
  jitoAuctionScore: number;
  jitoTipAccount: PublicKey | null;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

export function percentile(values: number[], target: number): number {
  if (values.length === 0) return 0;
  const sorted = values.filter(Number.isFinite).sort((a,b)=>a-b);
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * target / 100) - 1));
  return sorted[index] ?? 0;
}

export function feePlanFromSamples(
  channel: ExecutionChannel,
  unitsConsumed: number,
  prioritySamples: number[],
  tipLamports: number,
  config: AppConfig['execution'],
): Omit<FeePlan,'jitoTipAccount'> {
  const computeUnitLimit = clamp(Math.ceil((unitsConsumed + 5_000) * 1.15), 50_000, 1_400_000);
  const sampledPrice = percentile(prioritySamples, config.priorityFeePercentile);
  const budgetPriceCap = Math.floor(config.maxPriorityFeeLamports * 1_000_000 / computeUnitLimit);
  const priorityFeeMicroLamports = Math.floor(clamp(sampledPrice || config.minPriorityFeeMicroLamports, config.minPriorityFeeMicroLamports, Math.min(config.maxPriorityFeeMicroLamports, budgetPriceCap)));
  const priorityFeeLamports = Math.ceil(priorityFeeMicroLamports * computeUnitLimit / 1_000_000);
  const actualTip = channel === 'JITO' ? Math.floor(clamp(tipLamports, config.minJitoTipLamports, config.maxJitoTipLamports)) : 0;
  return {
    channel,
    computeUnitLimit,
    priorityFeeMicroLamports,
    priorityFeeLamports,
    jitoTipLamports:actualTip,
    tpuPriorityScore:(priorityFeeLamports + 2_500) * 1_000_000 / (computeUnitLimit + 1),
    jitoAuctionScore:channel === 'JITO' ? actualTip / computeUnitLimit : 0,
  };
}

export class ExecutionFeePlanner {
  private tipAccounts: PublicKey[] = [];
  private tipAccountsLoadedAt = 0;

  constructor(private readonly connection:Connection,private readonly config:AppConfig['execution'],private readonly fetcher:typeof fetch=fetch) {}

  async plan(writableAccounts:PublicKey[],unitsConsumed:number):Promise<FeePlan>{
    const [prioritySamples,tipLamports,tipAccount]=await Promise.all([
      this.prioritySamples(writableAccounts),
      this.config.channel==='JITO'?this.tipFloorLamports():Promise.resolve(0),
      this.config.channel==='JITO'?this.tipAccount():Promise.resolve(null),
    ]);
    return {...feePlanFromSamples(this.config.channel,unitsConsumed,prioritySamples,tipLamports,this.config),jitoTipAccount:tipAccount};
  }

  private async prioritySamples(writableAccounts:PublicKey[]):Promise<number[]>{
    try {
      const fees=await this.connection.getRecentPrioritizationFees({lockedWritableAccounts:writableAccounts.slice(0,128)});
      return fees.map((value)=>value.prioritizationFee).filter((value)=>value>=0);
    } catch { return []; }
  }

  private async tipFloorLamports():Promise<number>{
    try {
      const response=await this.fetcher(this.config.jitoTipFloorUrl,{headers:{accept:'application/json'},signal:AbortSignal.timeout(1500)});
      if(!response.ok)throw new Error('tip floor request failed');
      const rows=await response.json() as Array<Record<string,unknown>>;
      const sol=Number(rows[0]?.[`landed_tips_${this.config.jitoTipPercentile}th_percentile`]??0);
      return Number.isFinite(sol)&&sol>0?Math.round(sol*1_000_000_000):this.config.minJitoTipLamports;
    } catch { return this.config.minJitoTipLamports; }
  }

  private async tipAccount():Promise<PublicKey>{
    if(Date.now()-this.tipAccountsLoadedAt>60_000||this.tipAccounts.length===0){
      this.tipAccounts=STATIC_JITO_TIP_ACCOUNTS.map((value)=>new PublicKey(value));
      this.tipAccountsLoadedAt=Date.now();
    }
    return this.tipAccounts[randomInt(this.tipAccounts.length)]!;
  }
}
