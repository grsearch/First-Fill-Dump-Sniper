import { randomUUID } from 'node:crypto';
import type { AppConfig, StrategyConfig } from '../config.js';
import { atomicToUi, fixedFeeQuoter, lamportsToSol, solToLamports, type AmmQuoter } from '../domain/amm.js';
import type { ExitReason, PoolState, PositionRecord, SignalRecord, TradeRecord } from '../domain/types.js';
import type { Store } from '../infra/store.js';
import type { FeePlan } from './execution-fees.js';
import { HealthMonitor } from './health.js';
import { LiveExecutionError, SolanaLiveExecutor, type LiveExecutionResult, type PreparedLiveTransaction } from './solana-live-executor.js';

const DAY_MS=86_400_000;

function feeFields(plan:FeePlan){return {executionChannel:plan.channel,computeUnitLimit:plan.computeUnitLimit,priorityFeeMicroLamports:plan.priorityFeeMicroLamports,priorityFeeLamports:plan.priorityFeeLamports,jitoTipLamports:plan.jitoTipLamports,tpuPriorityScore:plan.tpuPriorityScore,jitoAuctionScore:plan.jitoAuctionScore};}
function planFromTrade(trade:TradeRecord):FeePlan{return {channel:trade.executionChannel??'RPC',computeUnitLimit:trade.computeUnitLimit??0,priorityFeeMicroLamports:trade.priorityFeeMicroLamports??0,priorityFeeLamports:trade.priorityFeeLamports??0,jitoTipLamports:trade.jitoTipLamports??0,tpuPriorityScore:trade.tpuPriorityScore??0,jitoAuctionScore:trade.jitoAuctionScore??0,jitoTipAccount:null};}

export class LiveTrader {
  private operation:Promise<void>=Promise.resolve();
  constructor(private readonly store:Store,private readonly strategy:()=>StrategyConfig,private readonly config:AppConfig['execution'],private readonly executor:SolanaLiveExecutor,private readonly health:HealthMonitor,private readonly quoter:AmmQuoter=fixedFeeQuoter){}

  get walletAddress(){return this.executor.walletAddress;}

  async start():Promise<void>{await this.reconcilePending();const balance=lamportsToSol(BigInt(await this.executor.balanceLamports()));await this.health.report('Executor','OK',`live wallet ${this.walletAddress}; balance ${balance.toFixed(6)} SOL`);}

  async open(signal:SignalRecord,poolAfterDump:PoolState):Promise<PositionRecord>{return this.exclusive(()=>this.openUnlocked(signal,poolAfterDump));}

  private async openUnlocked(signal:SignalRecord,poolAfterDump:PoolState):Promise<PositionRecord>{
    if(signal.decision!=='BUY')throw new Error('cannot open from a skipped signal');
    await this.assertRiskLimits();
    let pending:TradeRecord|undefined;
    const onPrepared=async(prepared:PreparedLiveTransaction)=>{
      const now=new Date().toISOString();
      const candidate:TradeRecord={id:randomUUID(),traceId:signal.traceId,mint:signal.mint,side:'BUY',signature:prepared.signature,slot:signal.dumpSlot,amountSol:this.strategy().buyAmountSol,amountToken:0,priceSol:0,status:'PENDING',...feeFields(prepared.feePlan),exitReason:null,createdAt:now};
      if(!await this.store.addTrade(candidate))throw new Error('prepared transaction signature already exists');pending=candidate;
    };
    let confirmed:LiveExecutionResult|undefined;
    try{
      const result=await this.executor.buy(signal.poolAddress,signal.mint,solToLamports(this.strategy().buyAmountSol),onPrepared);confirmed=result;
      if(!pending)throw new Error('pending trade was not persisted before submission');
      const position=this.openPositionFromResult(signal,result,poolAfterDump.baseDecimals);
      const trade=this.landedTrade(pending,result,position.entrySol,atomicToUi(result.tokenAmountAtomic,poolAfterDump.baseDecimals));
      await this.store.finalizeTradeAndPosition(trade,position);
      await this.health.report('Executor','OK',`live BUY landed in slot ${result.slot} (${position.entrySlotDelta>=0?'+':''}${position.entrySlotDelta} slots)`);
      return position;
    }catch(error){await this.recordFailure(pending,confirmed?new LiveExecutionError('BUY landed but persistence finalization failed: '+(error instanceof Error?error.message:'database failure'),'UNKNOWN'):error);throw error;}
  }

  async markToMarket(pool:PoolState,currentSlot:number):Promise<PositionRecord[]>{return this.exclusive(()=>this.markToMarketUnlocked(pool,currentSlot));}

  private async markToMarketUnlocked(pool:PoolState,currentSlot:number):Promise<PositionRecord[]>{
    const changed:PositionRecord[]=[];
    for(const position of (await this.store.listPositions('OPEN')).filter((value)=>value.executionMode==='LIVE')){
      if(position.poolAddress!==pool.poolAddress||!pool.certain||!this.quoter.isReady(pool))continue;
      const quote=this.quoter.projectTokenSell(pool,BigInt(position.tokenAmountAtomic));
      const grossExitSol=lamportsToSol(quote.quote.amountOut);const estimatedExecutionCost=(5_000+this.config.maxPriorityFeeLamports+(this.config.channel==='JITO'?this.config.maxJitoTipLamports:0))/1_000_000_000;const exitSol=Math.max(0,grossExitSol-estimatedExecutionCost);const pnlSol=exitSol-position.entrySol;const pnlPct=(exitSol/position.entrySol-1)*100;
      const config=this.strategy();let reason:ExitReason|null=null;
      if(pnlPct>=config.takeProfitPct)reason='TAKE_PROFIT';else if(pnlPct<=config.stopLossPct)reason='STOP_LOSS';else if(currentSlot>=position.entrySlot+config.forceExitAfterSlots)reason='FORCE_EXIT_SLOTS';
      const updated={...position,currentExitSol:exitSol,pnlSol,pnlPct};
      if(reason&&(await this.unresolvedTrades(position.mint)).length===0)changed.push(await this.closeUnlocked(updated,pool,reason));else{await this.store.upsertPosition(updated);changed.push(updated);}
    }
    return changed;
  }

  async closeManually(positionId:string,pool:PoolState,_currentSlot:number):Promise<PositionRecord>{return this.exclusive(async()=>{const position=await this.store.getPosition(positionId);if(!position||position.status!=='OPEN'||position.executionMode!=='LIVE')throw new Error('open live position not found');return this.closeUnlocked(position,pool,'MANUAL');});}

  async onSlot(currentSlot:number):Promise<void>{
    await this.exclusive(async()=>{
      const config=this.strategy();
      for(const position of (await this.store.listPositions('OPEN')).filter((value)=>value.executionMode==='LIVE')){
        if(currentSlot<position.entrySlot+config.forceExitAfterSlots)continue;
        if((await this.unresolvedTrades(position.mint)).length>0)continue;
        const pool=await this.store.getPool(position.poolAddress);if(!pool)continue;
        await this.closeUnlocked(position,pool,'FORCE_EXIT_SLOTS');
      }
    });
  }

  private async closeUnlocked(position:PositionRecord,pool:PoolState,reason:ExitReason):Promise<PositionRecord>{
    if((await this.unresolvedTrades(position.mint)).length>0)throw new Error('an unresolved live transaction already exists for this token');
    let pending:TradeRecord|undefined;
    const onPrepared=async(prepared:PreparedLiveTransaction)=>{
      const tokenUi=atomicToUi(BigInt(position.tokenAmountAtomic),pool.baseDecimals);
      const candidate:TradeRecord={id:randomUUID(),traceId:position.traceId,mint:position.mint,side:'SELL',signature:prepared.signature,slot:pool.lastUpdatedSlot,amountSol:position.currentExitSol,amountToken:tokenUi,priceSol:tokenUi>0?position.currentExitSol/tokenUi:0,status:'PENDING',...feeFields(prepared.feePlan),exitReason:reason,createdAt:new Date().toISOString()};
      if(!await this.store.addTrade(candidate))throw new Error('prepared transaction signature already exists');pending=candidate;
    };
    let confirmed:LiveExecutionResult|undefined;
    try{
      const result=await this.executor.sell(position.poolAddress,position.mint,BigInt(position.tokenAmountAtomic),onPrepared);confirmed=result;
      if(!pending)throw new Error('pending trade was not persisted before submission');
      const exitSol=lamportsToSol(BigInt(result.solLamports));const pnlSol=exitSol-position.entrySol;const pnlPct=(exitSol/position.entrySol-1)*100;const closedAt=new Date().toISOString();
      const closed:PositionRecord={...position,exitSlot:result.slot,exitSol,currentExitSol:exitSol,pnlSol,pnlPct,status:'CLOSED',exitReason:reason,closedAt};
      const tokenUi=atomicToUi(result.tokenAmountAtomic,pool.baseDecimals);const trade=this.landedTrade(pending,result,exitSol,tokenUi);
      await this.store.finalizeTradeAndPosition(trade,closed);await this.health.report('Executor','OK',`live SELL landed in slot ${result.slot}: ${reason}`);return closed;
    }catch(error){await this.recordFailure(pending,confirmed?new LiveExecutionError('SELL landed but persistence finalization failed: '+(error instanceof Error?error.message:'database failure'),'UNKNOWN'):error);throw error;}
  }

  private openPositionFromResult(signal:SignalRecord,result:LiveExecutionResult,decimals:number):PositionRecord{
    const entrySol=lamportsToSol(BigInt(result.solLamports));const tokenUi=atomicToUi(result.tokenAmountAtomic,decimals);const now=new Date().toISOString();const delta=Math.max(0,result.slot-signal.dumpSlot);
    return {id:randomUUID(),traceId:signal.traceId,mint:signal.mint,poolAddress:signal.poolAddress,entrySlot:result.slot,triggerSlot:signal.dumpSlot,entrySlotDelta:delta,executionMode:'LIVE',exitSlot:null,entrySol,tokenAmountAtomic:result.tokenAmountAtomic.toString(),entryPriceSol:entrySol/tokenUi,currentExitSol:entrySol,exitSol:null,pnlSol:0,pnlPct:0,status:'OPEN',exitReason:null,createdAt:now,closedAt:null};
  }

  private landedTrade(pending:TradeRecord,result:LiveExecutionResult,amountSol:number,amountToken:number):TradeRecord{return {...pending,slot:result.slot,amountSol,amountToken,priceSol:amountToken>0?amountSol/amountToken:0,status:'LANDED',...feeFields(result.feePlan)};}

  private async recordFailure(pending:TradeRecord|undefined,error:unknown):Promise<void>{
    const outcome=error instanceof LiveExecutionError?error.outcome:'FAILED';
    if(pending)await this.store.updateTrade({...pending,status:outcome});
    await this.health.report('Executor',outcome==='UNKNOWN'?'ERROR':'WARN',error instanceof Error?error.message:'live execution failed');
  }

  private async assertRiskLimits():Promise<void>{
    const strategy=this.strategy();if(strategy.buyAmountSol>this.config.maxBuyAmountSol)throw new Error('BUY_AMOUNT_SOL exceeds MAX_BUY_AMOUNT_SOL');
    if((await this.unresolvedTrades()).length>0)throw new Error('an unresolved live transaction already exists');
    const open=(await this.store.listPositions('OPEN')).filter((position)=>position.executionMode==='LIVE');if(open.length>=this.config.maxOpenPositions)throw new Error('MAX_OPEN_POSITIONS reached');
    const since=Date.now()-DAY_MS;const trades=(await this.store.listTrades(500)).filter((trade)=>Date.parse(trade.createdAt)>=since);
    const dailyBuy=trades.filter((trade)=>trade.side==='BUY'&&['PENDING','UNKNOWN','LANDED'].includes(trade.status)).reduce((sum,trade)=>sum+trade.amountSol,0);
    if(dailyBuy+strategy.buyAmountSol>this.config.maxDailyBuySol)throw new Error('MAX_DAILY_BUY_SOL reached');
    const dailyLoss=(await this.store.listPositions('CLOSED')).filter((position)=>position.executionMode==='LIVE'&&Date.parse(position.closedAt??position.createdAt)>=since).reduce((sum,position)=>sum+Math.min(0,position.pnlSol),0)+open.reduce((sum,position)=>sum+Math.min(0,position.pnlSol),0);
    if(-dailyLoss>=this.config.maxDailyLossSol)throw new Error('MAX_DAILY_LOSS_SOL reached');
    const balance=await this.executor.balanceLamports();const feeReserve=this.config.maxPriorityFeeLamports+(this.config.channel==='JITO'?this.config.maxJitoTipLamports:0)+6_000_000;
    const required=solToLamports(strategy.buyAmountSol*(1+this.config.slippagePct/100)+this.config.minWalletReserveSol)+BigInt(feeReserve);
    if(BigInt(balance)<required)throw new Error('wallet balance would fall below MIN_WALLET_RESERVE_SOL');
  }

  async reconcilePending():Promise<void>{
    for(const trade of (await this.store.listTrades(500)).filter((value)=>value.status==='PENDING'||value.status==='UNKNOWN')){
      const pool=await this.store.getPoolByMint(trade.mint);if(!pool)continue;
      try{
        const result=await this.executor.inspect(trade.signature,pool.poolAddress,trade.mint,trade.side,planFromTrade(trade));
        if(!result){await this.store.updateTrade({...trade,status:'UNKNOWN'});continue;}
        if(trade.side==='BUY'){
          const existing=await this.store.getOpenPosition(trade.mint,'LIVE');if(existing){await this.store.updateTrade(this.landedTrade(trade,result,lamportsToSol(BigInt(result.solLamports)),atomicToUi(result.tokenAmountAtomic,pool.baseDecimals)));continue;}
          const signal={traceId:trade.traceId,mint:trade.mint,poolAddress:pool.poolAddress,dumpSlot:trade.slot} as SignalRecord;const position=this.openPositionFromResult(signal,result,pool.baseDecimals);await this.store.finalizeTradeAndPosition(this.landedTrade(trade,result,position.entrySol,atomicToUi(result.tokenAmountAtomic,pool.baseDecimals)),position);
        }else{
          const position=await this.store.getOpenPosition(trade.mint,'LIVE');if(!position){await this.store.updateTrade({...trade,status:'LANDED',slot:result.slot});continue;}const exitSol=lamportsToSol(BigInt(result.solLamports));const closed={...position,exitSlot:result.slot,exitSol,currentExitSol:exitSol,pnlSol:exitSol-position.entrySol,pnlPct:(exitSol/position.entrySol-1)*100,status:'CLOSED' as const,exitReason:trade.exitReason,closedAt:new Date().toISOString()};await this.store.finalizeTradeAndPosition(this.landedTrade(trade,result,exitSol,atomicToUi(result.tokenAmountAtomic,pool.baseDecimals)),closed);
        }
      }catch(error){if(error instanceof LiveExecutionError&&error.outcome==='FAILED')await this.store.updateTrade({...trade,status:'FAILED'});}
    }
  }

  private async unresolvedTrades(mint?:string):Promise<TradeRecord[]>{return (await this.store.listTrades(500)).filter((trade)=>(trade.status==='PENDING'||trade.status==='UNKNOWN')&&(!mint||trade.mint===mint));}

  private async exclusive<T>(action:()=>Promise<T>):Promise<T>{const previous=this.operation;let release!:()=>void;this.operation=new Promise<void>((resolve)=>{release=resolve;});await previous;try{return await action();}finally{release();}}
}
