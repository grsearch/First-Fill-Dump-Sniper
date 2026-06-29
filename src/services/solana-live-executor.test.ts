import { Keypair,type Connection,type PublicKey,type VersionedTransactionResponse } from '@solana/web3.js';
import bs58 from 'bs58';
import { describe,expect,it } from 'vitest';
import { loadConfig } from '../config.js';
import { keypairFromSecret,SolanaLiveExecutor,walletTransactionDeltas } from './solana-live-executor.js';

describe('live transaction accounting',()=>{
  it('loads only an exact 64-byte secret key',()=>{
    const keypair=Keypair.generate();
    expect(keypairFromSecret(bs58.encode(keypair.secretKey)).publicKey.equals(keypair.publicKey)).toBe(true);
    expect(keypairFromSecret(JSON.stringify([...keypair.secretKey])).publicKey.equals(keypair.publicKey)).toBe(true);
    expect(()=>keypairFromSecret('1111')).toThrow(/64 bytes/);
  });

  it('derives actual wallet SOL and token deltas from confirmed metadata',()=>{
    const wallet=Keypair.generate().publicKey;const token=Keypair.generate().publicKey;const keys=[wallet,token];
    const response={slot:12,transaction:{signatures:['sig'],message:{version:0,compiledInstructions:[],getAccountKeys:()=>({length:2,get:(index:number)=>keys[index] as PublicKey|undefined})}},meta:{err:null,fee:5000,preBalances:[1_000_000_000,0],postBalances:[900_000_000,0],preTokenBalances:[],postTokenBalances:[{accountIndex:1,mint:'mint',uiTokenAmount:{amount:'250',decimals:6,uiAmount:0.00025,uiAmountString:'0.00025'}}]}} as unknown as VersionedTransactionResponse;
    expect(walletTransactionDeltas(response,wallet,token)).toEqual({walletLamportsDelta:-100_000_000n,tokenAtomicDelta:250n});
  });

  it('treats an explicit Jito JSON-RPC rejection as a definitive failure',async()=>{
    const keypair=Keypair.generate();
    const config=loadConfig({NODE_ENV:'test',ENABLE_LIVE_TRADING:'true',LIVE_TRADING_ACK:'I_UNDERSTAND_REAL_FUNDS_ARE_AT_RISK',SOLANA_PRIVATE_KEY:bs58.encode(keypair.secretKey),EXPECTED_WALLET_ADDRESS:keypair.publicKey.toBase58()}).execution;
    const fetcher=(async()=>new Response(JSON.stringify({jsonrpc:'2.0',id:1,error:{code:-32602,message:'rejected'}}),{status:200,headers:{'content-type':'application/json'}})) as typeof fetch;
    const executor=new SolanaLiveExecutor({} as Connection,config,fetcher) as unknown as {sendJito(raw:Uint8Array,signature:string):Promise<void>};
    await expect(executor.sendJito(new Uint8Array([1]),'signature')).rejects.toMatchObject({outcome:'FAILED'});
  });
});
