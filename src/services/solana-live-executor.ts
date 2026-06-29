import { OnlinePumpAmmSdk, PUMP_AMM_SDK } from '@pump-fun/pump-swap-sdk';
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, type TransactionInstruction, type VersionedTransactionResponse } from '@solana/web3.js';
import BN from 'bn.js';
import bs58 from 'bs58';
import type { AppConfig } from '../config.js';
import { ExecutionFeePlanner, type FeePlan } from './execution-fees.js';

export interface PreparedLiveTransaction { signature:string; feePlan:FeePlan; }
export interface LiveExecutionResult extends PreparedLiveTransaction { slot:number; solLamports:number; tokenAmountAtomic:bigint; }
export type PreparedHandler=(prepared:PreparedLiveTransaction)=>Promise<void>;

export class LiveExecutionError extends Error {
  constructor(message:string,readonly outcome:'FAILED'|'UNKNOWN'='FAILED'){super(message);this.name='LiveExecutionError';}
}

export function keypairFromSecret(value:string):Keypair{
  const trimmed=value.trim();
  let bytes:Uint8Array;
  if(trimmed.startsWith('[')){
    const decoded=JSON.parse(trimmed) as unknown;
    if(!Array.isArray(decoded)||decoded.length!==64||decoded.some((item)=>!Number.isInteger(item)||Number(item)<0||Number(item)>255))throw new Error('SOLANA_PRIVATE_KEY JSON must contain exactly 64 bytes');
    bytes=Uint8Array.from(decoded as number[]);
  }else{bytes=bs58.decode(trimmed);}
  if(bytes.length!==64)throw new Error('SOLANA_PRIVATE_KEY must decode to exactly 64 bytes');
  return Keypair.fromSecretKey(bytes);
}

function transactionKeys(response:VersionedTransactionResponse){
  const message=response.transaction.message;
  return message.version===0?message.getAccountKeys(response.meta?.loadedAddresses?{accountKeysFromLookups:response.meta.loadedAddresses}:undefined):message.getAccountKeys();
}

export function walletTransactionDeltas(response:VersionedTransactionResponse,wallet:PublicKey,tokenAccount:PublicKey):{walletLamportsDelta:bigint;tokenAtomicDelta:bigint}{
  if(!response.meta)throw new LiveExecutionError('confirmed transaction metadata is unavailable','UNKNOWN');
  const keys=transactionKeys(response);
  let walletIndex=-1;let tokenIndex=-1;
  for(let index=0;index<keys.length;index++){
    const key=keys.get(index);
    if(key?.equals(wallet))walletIndex=index;
    if(key?.equals(tokenAccount))tokenIndex=index;
  }
  if(walletIndex<0||tokenIndex<0)throw new LiveExecutionError('wallet or token account is missing from confirmed transaction metadata','UNKNOWN');
  const preLamports=BigInt(response.meta.preBalances[walletIndex]??0);
  const postLamports=BigInt(response.meta.postBalances[walletIndex]??0);
  const preToken=BigInt(response.meta.preTokenBalances?.find((value)=>value.accountIndex===tokenIndex)?.uiTokenAmount.amount??'0');
  const postToken=BigInt(response.meta.postTokenBalances?.find((value)=>value.accountIndex===tokenIndex)?.uiTokenAmount.amount??'0');
  return {walletLamportsDelta:postLamports-preLamports,tokenAtomicDelta:postToken-preToken};
}

export class SolanaLiveExecutor {
  readonly walletAddress:string;
  private readonly signer:Keypair;
  private readonly online:OnlinePumpAmmSdk;
  private readonly feePlanner:ExecutionFeePlanner;
  private lastJitoSendAt=0;

  constructor(readonly connection:Connection,private readonly config:AppConfig['execution'],private readonly fetcher:typeof fetch=fetch){
    if(!config.privateKey)throw new Error('SOLANA_PRIVATE_KEY is not configured');
    this.signer=keypairFromSecret(config.privateKey);
    this.walletAddress=this.signer.publicKey.toBase58();
    if(config.expectedWalletAddress!==this.walletAddress)throw new Error('EXPECTED_WALLET_ADDRESS does not match SOLANA_PRIVATE_KEY');
    this.online=new OnlinePumpAmmSdk(connection);
    this.feePlanner=new ExecutionFeePlanner(connection,config,fetcher);
  }

  balanceLamports():Promise<number>{return this.connection.getBalance(this.signer.publicKey,'confirmed');}

  async buy(poolAddress:string,mint:string,quoteLamports:bigint,onPrepared:PreparedHandler):Promise<LiveExecutionResult>{
    const state=await this.online.swapSolanaState(new PublicKey(poolAddress),this.signer.publicKey);
    if(state.baseMint.toBase58()!==mint)throw new LiveExecutionError('PumpSwap pool mint mismatch');
    const instructions=await PUMP_AMM_SDK.buyQuoteInput(state,new BN(quoteLamports.toString()),this.config.slippagePct);
    return this.execute('BUY',state.userBaseTokenAccount,instructions,onPrepared);
  }

  async sell(poolAddress:string,mint:string,baseAtomic:bigint,onPrepared:PreparedHandler):Promise<LiveExecutionResult>{
    const state=await this.online.swapSolanaState(new PublicKey(poolAddress),this.signer.publicKey);
    if(state.baseMint.toBase58()!==mint)throw new LiveExecutionError('PumpSwap pool mint mismatch');
    const balance=state.userBaseAccountInfo?state.userBaseAccountInfo.data.readBigUInt64LE(64):0n;
    if(balance<baseAtomic)throw new LiveExecutionError('wallet token balance is below the tracked position amount');
    const instructions=await PUMP_AMM_SDK.sellBaseInput(state,new BN(baseAtomic.toString()),this.config.slippagePct);
    return this.execute('SELL',state.userBaseTokenAccount,instructions,onPrepared);
  }

  async inspect(signature:string,poolAddress:string,mint:string,side:'BUY'|'SELL',feePlan:FeePlan):Promise<LiveExecutionResult|null>{
    const response=await this.connection.getTransaction(signature,{commitment:'confirmed',maxSupportedTransactionVersion:0});
    if(!response)return null;
    if(response.meta?.err)throw new LiveExecutionError('transaction failed on chain: '+JSON.stringify(response.meta.err));
    const state=await this.online.swapSolanaState(new PublicKey(poolAddress),this.signer.publicKey);
    if(state.baseMint.toBase58()!==mint)throw new LiveExecutionError('PumpSwap pool mint mismatch');
    return this.resultFromDeltas(side,signature,response.slot,feePlan,walletTransactionDeltas(response,this.signer.publicKey,state.userBaseTokenAccount));
  }

  private async execute(side:'BUY'|'SELL',tokenAccount:PublicKey,businessInstructions:TransactionInstruction[],onPrepared:PreparedHandler):Promise<LiveExecutionResult>{
    const simulationBlockhash=await this.connection.getLatestBlockhash('processed');
    const simulation=this.transaction([ComputeBudgetProgram.setComputeUnitLimit({units:1_400_000}),...businessInstructions],simulationBlockhash.blockhash);
    const simulated=await this.connection.simulateTransaction(simulation,{commitment:'processed',sigVerify:true});
    if(simulated.value.err)throw new LiveExecutionError('transaction simulation failed: '+JSON.stringify(simulated.value.err)+' '+(simulated.value.logs?.slice(-3).join(' | ')??''));
    const writable=[this.signer.publicKey,...businessInstructions.flatMap((instruction)=>instruction.keys.filter((key)=>key.isWritable).map((key)=>key.pubkey))];
    const feePlan=await this.feePlanner.plan([...new Map(writable.map((key)=>[key.toBase58(),key])).values()],simulated.value.unitsConsumed??300_000);
    const latest=await this.connection.getLatestBlockhash('processed');
    const instructions=[ComputeBudgetProgram.setComputeUnitLimit({units:feePlan.computeUnitLimit}),ComputeBudgetProgram.setComputeUnitPrice({microLamports:feePlan.priorityFeeMicroLamports}),...businessInstructions];
    if(feePlan.channel==='JITO'){
      if(!feePlan.jitoTipAccount)throw new LiveExecutionError('Jito tip account is unavailable');
      instructions.push(SystemProgram.transfer({fromPubkey:this.signer.publicKey,toPubkey:feePlan.jitoTipAccount,lamports:feePlan.jitoTipLamports}));
    }
    const transaction=this.transaction(instructions,latest.blockhash);
    const raw=transaction.serialize();
    if(raw.length>1232)throw new LiveExecutionError('serialized transaction exceeds Solana packet size');
    const signature=bs58.encode(transaction.signatures[0]!);
    await onPrepared({signature,feePlan});
    try{
      if(feePlan.channel==='JITO')await this.sendJito(raw,signature);
      else await this.connection.sendRawTransaction(raw,{skipPreflight:true,maxRetries:2});
    }catch(error){
      if(error instanceof LiveExecutionError)throw error;
      throw new LiveExecutionError('transaction submission outcome is unknown: '+(error instanceof Error?error.message:'send failed'),'UNKNOWN');
    }
    let confirmation;
    try{confirmation=await this.connection.confirmTransaction({signature,blockhash:latest.blockhash,lastValidBlockHeight:latest.lastValidBlockHeight},'confirmed');}
    catch(error){throw new LiveExecutionError('transaction confirmation outcome is unknown: '+(error instanceof Error?error.message:'confirmation failed'),'UNKNOWN');}
    if(confirmation.value.err)throw new LiveExecutionError('transaction failed on chain: '+JSON.stringify(confirmation.value.err));
    const response=await this.confirmedTransaction(signature);
    return this.resultFromDeltas(side,signature,response.slot,feePlan,walletTransactionDeltas(response,this.signer.publicKey,tokenAccount));
  }

  private resultFromDeltas(side:'BUY'|'SELL',signature:string,slot:number,feePlan:FeePlan,deltas:{walletLamportsDelta:bigint;tokenAtomicDelta:bigint}):LiveExecutionResult{
    const solLamports=side==='BUY'?-deltas.walletLamportsDelta:deltas.walletLamportsDelta;
    const tokenAmountAtomic=side==='BUY'?deltas.tokenAtomicDelta:-deltas.tokenAtomicDelta;
    if(solLamports<=0n||tokenAmountAtomic<=0n)throw new LiveExecutionError('confirmed wallet balance deltas do not match the requested swap','UNKNOWN');
    return {signature,slot,feePlan,solLamports:Number(solLamports),tokenAmountAtomic};
  }

  private transaction(instructions:TransactionInstruction[],blockhash:string):VersionedTransaction{
    const message=new TransactionMessage({payerKey:this.signer.publicKey,recentBlockhash:blockhash,instructions}).compileToV0Message();
    const transaction=new VersionedTransaction(message);transaction.sign([this.signer]);return transaction;
  }

  private async sendJito(raw:Uint8Array,expectedSignature:string):Promise<void>{
    const waitMs=1000-(Date.now()-this.lastJitoSendAt);if(waitMs>0)await new Promise<void>((resolve)=>setTimeout(resolve,waitMs));this.lastJitoSendAt=Date.now();
    const url=new URL('/api/v1/transactions',this.config.jitoBlockEngineUrl);url.searchParams.set('bundleOnly','true');
    const headers:Record<string,string>={'content-type':'application/json'};if(this.config.jitoAuthUuid)headers['x-jito-auth']=this.config.jitoAuthUuid;
    const response=await this.fetcher(url,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'sendTransaction',params:[Buffer.from(raw).toString('base64'),{encoding:'base64'}]}),signal:AbortSignal.timeout(2500)});
    const body=await response.json() as {result?:string;error?:unknown};
    if(body.error)throw new LiveExecutionError('Jito rejected transaction: '+JSON.stringify(body.error));
    if(!response.ok||body.result!==expectedSignature)throw new Error('unexpected Jito response: '+JSON.stringify(body));
  }

  private async confirmedTransaction(signature:string):Promise<VersionedTransactionResponse>{
    for(let attempt=0;attempt<8;attempt++){
      const response=await this.connection.getTransaction(signature,{commitment:'confirmed',maxSupportedTransactionVersion:0});
      if(response)return response;
      await new Promise<void>((resolve)=>setTimeout(resolve,100*(attempt+1)));
    }
    throw new LiveExecutionError('confirmed transaction metadata is not yet available','UNKNOWN');
  }
}
