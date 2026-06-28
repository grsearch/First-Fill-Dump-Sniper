import { parentPort, workerData } from 'node:worker_threads';
import { VersionedTransaction } from '@solana/web3.js';
import { ShredListener } from 'shredstream';

const PUMP_AMM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const WSOL = 'So11111111111111111111111111111111111111112';
const SELL = [51,230,133,164,1,127,131,173];
const port = Number((workerData as { port: number }).port);

function samePrefix(data: Uint8Array, expected: number[]): boolean { return expected.every((value, index) => data[index] === value); }
function u64le(data: Uint8Array, offset: number): bigint { let out=0n; for (let i=7;i>=0;i--) out=(out<<8n)+BigInt(data[offset+i] ?? 0); return out; }
function base58(bytes: Uint8Array): string {
  const alphabet='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const digits=[0];
  for (const byte of bytes) { let carry=byte; for (let i=0;i<digits.length;i++) { const value=(digits[i] ?? 0)*256+carry; digits[i]=value%58; carry=Math.floor(value/58); } while(carry){digits.push(carry%58);carry=Math.floor(carry/58);} }
  let result=''; for (const byte of bytes) { if(byte===0) result+='1'; else break; } for(let i=digits.length-1;i>=0;i--) result+=alphabet[digits[i] ?? 0]; return result;
}

async function run(): Promise<void> {
  const listener = ShredListener.bind(port);
  parentPort?.postMessage({ type:'status', status:'OK', message:'listening on UDP ' + port });
  for await (const batch of listener) {
    const receivedAtMs=Date.now();
    parentPort?.postMessage({ type:'heartbeat', slot:batch.slot });
    for (const raw of batch.transactions) {
      try {
        const tx=VersionedTransaction.deserialize(new Uint8Array(raw));
        const keys=tx.message.staticAccountKeys.map((key)=>key.toBase58());
        for (const ix of tx.message.compiledInstructions) {
          if (keys[ix.programIdIndex] !== PUMP_AMM) continue;
          const data=new Uint8Array(ix.data);
          if (!samePrefix(data, SELL)) continue;
          const accountIndexes=Array.from(ix.accountKeyIndexes);
          const accounts=accountIndexes.map((index)=>keys[index]);
          const poolAddress=accounts[0];
          const mint=accounts[3];
          const quoteMint=accounts[4];
          const baseVaultAddress=accounts[7] ?? null;
          const quoteVaultAddress=accounts[8] ?? null;
          const parseCertain=Boolean(poolAddress && mint && quoteMint===WSOL && baseVaultAddress && quoteVaultAddress && data.length>=24 && accounts.every(Boolean));
          parentPort?.postMessage({ type:'observation', observation:{ signature:base58(tx.signatures[0] ?? new Uint8Array()), slot:batch.slot, mint:mint ?? '', poolAddress:poolAddress ?? '', baseVaultAddress, quoteVaultAddress, routeType:'direct', isPumpSwapSell:true, parseCertain, sellTokenAmountAtomic:data.length>=16?u64le(data,8).toString():'0', receivedAtMs, decodedAtMs:Date.now(), competitionScore:0 } });
        }
      } catch (error) { parentPort?.postMessage({ type:'decode_error', message:error instanceof Error?error.message:'decode failed' }); }
    }
  }
}

run().catch((error)=>{ parentPort?.postMessage({type:'status',status:'ERROR',message:error instanceof Error?error.message:'worker failed'}); process.exitCode=1; });
