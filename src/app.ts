import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import websocket from '@fastify/websocket';
import { z } from 'zod';
import type { AppConfig, StrategyConfig } from './config.js';
import { dashboardHtml } from './dashboard.js';
import { fixedFeeQuoter } from './domain/amm.js';
import { SignalEngine } from './domain/signal-engine.js';
import type { DumpObservation, PoolState, TokenRecord, TradingMode } from './domain/types.js';
import { MemoryStore, type Store } from './infra/store.js';
import { PostgresStore } from './infra/postgres-store.js';
import { RedisHealth } from './infra/redis-health.js';
import { BirdeyeClient } from './services/birdeye.js';
import { HealthMonitor, LatencyTracker } from './services/health.js';
import { LiveTrader } from './services/live-trader.js';
import { PoolStateSynchronizer } from './services/pool-state-sync.js';
import { PumpSwapQuoter } from './services/pump-swap-quoter.js';
import { RpcSellObserver } from './services/rpc-sell-observer.js';
import { RuntimeState } from './services/runtime-state.js';
import { ShredstreamReceiver } from './services/shredstream.js';
import { SolanaLiveExecutor } from './services/solana-live-executor.js';
import { TradingService } from './services/trading-service.js';
import { WatchlistService } from './services/watchlist.js';

export interface Application { server: FastifyInstance; store: Store; state: RuntimeState; stop(): Promise<void>; }

const tokenSchema=z.object({network:z.literal('solana'),address:z.string().min(32).max(44),symbol:z.string().max(20).optional().default('')});
const modeSchema=z.object({mode:z.enum(['TRADING_OFF','MONITOR_ONLY','LIVE_MODE'])});
const poolSchema=z.object({mint:z.string().min(32).max(44),poolAddress:z.string().min(32).max(44),baseVaultAddress:z.string().min(32).max(44).nullable().default(null),quoteVaultAddress:z.string().min(32).max(44).nullable().default(null),baseReserveAtomic:z.string().regex(/^\d+$/),quoteReserveLamports:z.string().regex(/^\d+$/),baseDecimals:z.number().int().min(0).max(18),feeBps:z.number().int().min(0).max(9999).nullable(),lastUpdatedSlot:z.number().int().nonnegative(),certain:z.boolean().default(true)});
const observationSchema=z.object({signature:z.string().min(1),slot:z.number().int().nonnegative(),mint:z.string().min(1),poolAddress:z.string().min(1),baseVaultAddress:z.string().nullable().default(null),quoteVaultAddress:z.string().nullable().default(null),source:z.enum(['shred','rpc','dev']).default('dev'),confirmationStatus:z.enum(['unknown','confirmed','failed']).default('confirmed'),routeType:z.enum(['direct','jupiter','router','unknown']).default('direct'),isPumpSwapSell:z.boolean().default(true),parseCertain:z.boolean().default(true),sellTokenAmountAtomic:z.string().regex(/^\d+$/),preBaseReserveAtomic:z.string().regex(/^\d+$/).nullable().default(null),postBaseReserveAtomic:z.string().regex(/^\d+$/).nullable().default(null),preQuoteReserveLamports:z.string().regex(/^\d+$/).nullable().default(null),postQuoteReserveLamports:z.string().regex(/^\d+$/).nullable().default(null),receivedAtMs:z.number().default(()=>Date.now()),decodedAtMs:z.number().default(()=>Date.now()),competitionScore:z.number().min(0).max(1).default(0)});
const limitSchema=z.coerce.number().int().min(1).max(500).catch(100);

export async function createApplication(config: AppConfig): Promise<Application> {
  let store: Store;
  let databaseMessage='in-memory store';
  if(config.services.databaseUrl){
    try { const pg=new PostgresStore(config.services.databaseUrl); await pg.initialize(); store=pg; databaseMessage='PostgreSQL connected'; }
    catch(error){ if(config.env==='production') throw error; store=new MemoryStore(); await store.initialize(); databaseMessage='PostgreSQL unavailable; using memory: '+(error instanceof Error?error.message:'unknown error'); }
  } else { store=new MemoryStore(); await store.initialize(); }

  const health=new HealthMonitor(store);
  await health.report('DBWriter',store.kind==='postgres'||config.env!=='production'?'OK':'WARN',databaseMessage);
  const latency=new LatencyTracker();
  const birdeye=new BirdeyeClient(config.services.birdeyeApiKey);
  const watchlist=new WatchlistService(store,birdeye,config.eligibility,health);
  const pumpQuoter=config.services.solanaRpcUrl?new PumpSwapQuoter(config.services.solanaRpcUrl):null;
  const quoter=pumpQuoter??fixedFeeQuoter;
  const liveAvailable=Boolean(config.execution.enabled&&pumpQuoter);
  const state=new RuntimeState(config.initialMode,config.strategy,store,liveAvailable);
  const liveExecutor=liveAvailable&&pumpQuoter?new SolanaLiveExecutor(pumpQuoter.connection,config.execution):null;
  const live=liveExecutor?new LiveTrader(store,()=>state.strategy,config.execution,liveExecutor,health,quoter):null;
  if(live)await live.start();else await health.report('Executor','WARN','live execution is disabled');
  const trading=new TradingService(store,new SignalEngine(quoter),state,health,latency,live);
  const poolSync=pumpQuoter?new PoolStateSynchronizer(store,health,pumpQuoter,(pool)=>trading.updatePool(pool),(slot)=>live?.onSlot(slot)??Promise.resolve()):null;
  const rpcObserver=pumpQuoter?new RpcSellObserver(pumpQuoter.connection,health):null;
  if(poolSync) await poolSync.start();
  const redis=new RedisHealth(config.services.redisUrl,health);
  await redis.start();

  const server=Fastify({logger:{level:config.server.logLevel}});
  await server.register(websocket);
  const sockets=new Set<{send(data:string):void;readyState:number}>();
  const snapshot=async()=>{
    const [tokens,positions,closed]=await Promise.all([store.listTokens(),store.listPositions('OPEN'),store.listPositions('CLOSED')]);
    return {mode:state.mode,liveTradingAvailable:Boolean(live),walletAddress:live?.walletAddress??null,persistence:store.kind,watchlistCount:tokens.filter(x=>x.status==='ACTIVE').length,openPositionCount:positions.filter((x)=>x.executionMode==='LIVE').length,realizedPnlSol:closed.filter((x)=>x.executionMode==='LIVE').reduce((sum,x)=>sum+x.pnlSol,0),latency:latency.stats(),health:health.snapshot()};
  };
  const positionsWithSymbol=async(status?:'OPEN'|'CLOSED')=>{const [positions,tokens]=await Promise.all([store.listPositions(status),store.listTokens()]);const symbols=new Map(tokens.map((token)=>[token.mint,token.symbol]));return positions.filter((position)=>position.executionMode==='LIVE').map((position)=>({...position,symbol:symbols.get(position.mint)??''}));};
  const broadcast=async()=>{const data=JSON.stringify({type:'snapshot',data:await snapshot()});for(const socket of sockets){if(socket.readyState===1){try{socket.send(data);}catch{sockets.delete(socket);}}}};
  const requireAdmin=async(request:FastifyRequest,reply:FastifyReply)=>{if(config.server.adminToken&&request.headers.authorization!=='Bearer '+config.server.adminToken){await reply.code(401).send({error:'UNAUTHORIZED'});return false;}return true;};

  server.get('/',async(_request,reply)=>reply.type('text/html; charset=utf-8').send(dashboardHtml));
  server.get('/healthz',async()=>({ok:true,mode:state.mode,persistence:store.kind}));
  server.get('/api/status',async()=>snapshot());
  server.get('/api/watchlist',async()=>store.listTokens());
  server.post('/webhook/add-token',async(request,reply)=>{if(!await requireAdmin(request,reply))return;try{const body=tokenSchema.parse(request.body);const token=await watchlist.add(body.network,body.address,body.symbol,'webhook');if(token.status==='ACTIVE'){const pool=await poolSync?.ensureMint(token.mint);if(pool)await rpcObserver?.observePool(pool.poolAddress);}await broadcast();return reply.code(201).send(token);}catch(error){return reply.code(400).send({error:error instanceof Error?error.message:'invalid request'});}});
  server.delete('/api/watchlist/:mint',async(request,reply)=>{if(!await requireAdmin(request,reply))return;const mint=(request.params as {mint:string}).mint;const pool=await store.getPoolByMint(mint);const token=await watchlist.remove(mint);if(pool)await rpcObserver?.unobservePool(pool.poolAddress);await broadcast();return token??reply.code(404).send({error:'NOT_FOUND'});});
  server.get('/api/signals',async(request)=>store.listSignals(limitSchema.parse((request.query as {limit?:string}).limit)));
  server.get('/api/trades',async(request)=>store.listTrades(limitSchema.parse((request.query as {limit?:string}).limit)));
  server.get('/api/positions',async()=>positionsWithSymbol());
  server.get('/api/positions/open',async()=>positionsWithSymbol('OPEN'));
  server.get('/api/positions/closed',async()=>positionsWithSymbol('CLOSED'));
  server.get('/api/pnl/daily',async()=>pnlSince(store,Date.now()-86400000));
  server.get('/api/pnl/monthly',async()=>pnlSince(store,Date.now()-31*86400000));
  server.get('/api/latency',async()=>latency.stats());
  server.get('/api/health',async()=>({modules:health.snapshot(),events:await store.listHealthEvents()}));
  server.get('/api/config',async()=>({mode:state.mode,strategy:state.strategy,eligibility:config.eligibility,execution:{enabled:config.execution.enabled,channel:config.execution.channel,walletAddress:live?.walletAddress??null,maxBuyAmountSol:config.execution.maxBuyAmountSol,maxDailyBuySol:config.execution.maxDailyBuySol,maxDailyLossSol:config.execution.maxDailyLossSol,minWalletReserveSol:config.execution.minWalletReserveSol}}));
  server.post('/api/config',async(request,reply)=>{if(!await requireAdmin(request,reply))return;try{const patch=z.record(z.string(),z.number()).parse(request.body) as Partial<StrategyConfig>;const updated=await state.updateStrategy(patch,'api');await broadcast();return updated;}catch(error){return reply.code(400).send({error:error instanceof Error?error.message:'invalid config'});}});
  server.post('/api/mode',async(request,reply)=>{if(!await requireAdmin(request,reply))return;try{const {mode}=modeSchema.parse(request.body);state.setMode(mode as TradingMode);await broadcast();return {mode:state.mode};}catch(error){return reply.code(400).send({error:error instanceof Error?error.message:'invalid mode'});}});
  server.post('/api/pools',async(request,reply)=>{if(!config.server.enableDevIngest)return reply.code(404).send({error:'NOT_FOUND'});if(!await requireAdmin(request,reply))return;try{const body=poolSchema.parse(request.body);const pool:PoolState={...body,lastUpdatedAt:new Date().toISOString(),source:'manual'};await trading.updatePool(pool);await broadcast();return reply.code(201).send(pool);}catch(error){return reply.code(400).send({error:error instanceof Error?error.message:'invalid pool'});}});
  server.post('/api/position/:id/close',async(request,reply)=>{if(!await requireAdmin(request,reply))return;if(!live)return reply.code(409).send({error:'LIVE_EXECUTOR_UNAVAILABLE'});const position=await store.getPosition((request.params as {id:string}).id);if(!position)return reply.code(404).send({error:'NOT_FOUND'});const pool=await store.getPool(position.poolAddress);if(!pool)return reply.code(409).send({error:'POOL_NOT_FOUND'});try{const closed=await live.closeManually(position.id,pool,pool.lastUpdatedSlot);await broadcast();return closed;}catch(error){return reply.code(409).send({error:error instanceof Error?error.message:'close failed'});}});

  server.post('/api/dev/seed',async(request,reply)=>{if(!config.server.enableDevIngest)return reply.code(404).send({error:'NOT_FOUND'});if(!await requireAdmin(request,reply))return;try{const body=poolSchema.parse(request.body);const now=new Date().toISOString();const token:TokenRecord={id:randomUUID(),mint:body.mint,symbol:'DEV',source:'manual',status:'ACTIVE',fdvUsd:100000,liquidityUsd:50000,priceUsd:null,ageSeconds:60,volume24hUsd:null,buyVolume24hUsd:null,sellVolume24hUsd:null,txns24h:null,buys24h:null,sells24h:null,priceChange24h:null,createdAt:now,updatedAt:now,removedAt:null,removeReason:null};await store.upsertToken(token);const pool:PoolState={...body,lastUpdatedAt:now,source:'manual'};await trading.updatePool(pool);await health.report('ShredstreamReceiver','OK','development ingest enabled');return {token,pool};}catch(error){return reply.code(400).send({error:error instanceof Error?error.message:'invalid seed'});}});
  server.post('/api/dev/observations',async(request,reply)=>{if(!config.server.enableDevIngest)return reply.code(404).send({error:'NOT_FOUND'});if(!await requireAdmin(request,reply))return;try{const observation=observationSchema.parse(request.body) as DumpObservation;const signal=await trading.handleObservation(observation);await broadcast();return reply.code(201).send(signal);}catch(error){return reply.code(400).send({error:error instanceof Error?error.message:'invalid observation'});}});
  server.post('/api/dev/latency',async(request,reply)=>{if(!config.server.enableDevIngest)return reply.code(404).send({error:'NOT_FOUND'});if(!await requireAdmin(request,reply))return;try{const body=z.object({pipelineMs:z.number().nonnegative(),slotDelta:z.number().int().nonnegative()}).parse(request.body);latency.add(body.pipelineMs,body.slotDelta);return latency.stats();}catch(error){return reply.code(400).send({error:error instanceof Error?error.message:'invalid latency sample'});}});
  server.get('/ws/dashboard',{websocket:true},(socket)=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));void snapshot().then(data=>socket.send(JSON.stringify({type:'snapshot',data}))).catch((error:unknown)=>health.setStatus('Dashboard','WARN',error instanceof Error?error.message:'dashboard snapshot failed'));});

  const processObservation=async(observation:DumpObservation)=>{
    const token=await store.getToken(observation.mint);
    if(observation.confirmationStatus==='confirmed'&&token?.status==='ACTIVE')await poolSync?.ensurePool(observation);
    await trading.handleObservation(observation);
    await broadcast();
  };
  const reconcileObservedPools=async()=>{
    if(!rpcObserver)return;
    const [tokens,pools]=await Promise.all([store.listTokens(),store.listPools()]);
    const activeMints=new Set(tokens.filter((token)=>token.status==='ACTIVE').map((token)=>token.mint));
    await rpcObserver.reconcilePools(pools.filter((pool)=>activeMints.has(pool.mint)).map((pool)=>pool.poolAddress));
  };
  await rpcObserver?.start(processObservation);
  const shredstream=new ShredstreamReceiver(config.services.shredstreamPort,health);
  await shredstream.start(async(observation)=>{
    latency.add(Math.max(0,observation.decodedAtMs-observation.receivedAtMs),0);
    const token=observation.mint?await store.getToken(observation.mint):undefined;
    if(observation.mint&&token?.status!=='ACTIVE')return;
    const resolved=rpcObserver?await rpcObserver.resolve(observation,3):observation;
    if(resolved)await processObservation(resolved);
  });
  await reconcileObservedPools();
  let watchdogWork:Promise<void>=Promise.resolve();
  const runWatchdog=async()=>{try{await watchlist.expireOld();await live?.reconcilePending();await reconcileObservedPools();}catch(error){health.setStatus('TokenWatchdog','WARN',error instanceof Error?error.message:'token watchdog failed');}};
  const watchdog=setInterval(()=>{watchdogWork=watchdogWork.then(runWatchdog);},60000);watchdog.unref();
  return {server,store,state,stop:async()=>{clearInterval(watchdog);await watchdogWork;await shredstream.stop();await rpcObserver?.stop();await poolSync?.stop();await redis.stop();await server.close();await store.close();}};
}

async function pnlSince(store:Store,since:number){const positions=(await store.listPositions('CLOSED')).filter(x=>x.executionMode==='LIVE'&&Date.parse(x.closedAt??x.createdAt)>=since);return {pnlSol:positions.reduce((sum,x)=>sum+x.pnlSol,0),trades:positions.length};}
