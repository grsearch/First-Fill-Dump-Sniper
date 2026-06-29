import { parentPort, workerData } from 'node:worker_threads';
import { VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { ShredListener } from 'shredstream';

const PUMP_AMM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const WSOL = 'So11111111111111111111111111111111111111112';
const SELL = [51,230,133,164,1,127,131,173];
const port = Number((workerData as { port: number }).port);

function samePrefix(data: Uint8Array, expected: number[]): boolean { return expected.every((value, index) => data[index] === value); }
function u64le(data: Uint8Array, offset: number): bigint { let out=0n; for (let i=7;i>=0;i--) out=(out<<8n)+BigInt(data[offset+i] ?? 0); return out; }

async function run(): Promise<void> {
  type Listener = { nextTransactionSync(): { slot: bigint; transactions: Buffer[] } | null; readonly lastIoErrorKind: string | null };
  const factory = ShredListener as unknown as { bindWithOptions(port: number, options: { recvBuf: number; maxAge: bigint; enableFec: boolean; poolSize: number }): Listener };
  const listener = factory.bindWithOptions(port, { recvBuf:128*1024*1024, maxAge:10n, enableFec:true, poolSize:8192 });
  parentPort?.postMessage({ type:'status', status:'OK', message:'listening on UDP ' + port });
  while (true) {
    const batch=listener.nextTransactionSync();
    if (batch === null) throw new Error(listener.lastIoErrorKind ?? 'ShredStream listener stopped');
    const slot=Number(batch.slot);
    if (!Number.isSafeInteger(slot)) throw new Error('ShredStream slot exceeds JavaScript safe integer range');
    const receivedAtMs=Date.now();
    parentPort?.postMessage({ type:'heartbeat', slot });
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
          if (mint === WSOL) continue;
          const parseCertain=Boolean(poolAddress && mint && quoteMint===WSOL && baseVaultAddress && quoteVaultAddress && data.length>=16);
          parentPort?.postMessage({ type:'observation', observation:{ signature:bs58.encode(tx.signatures[0] ?? new Uint8Array()), slot, mint:mint ?? '', poolAddress:poolAddress ?? '', baseVaultAddress, quoteVaultAddress, source:'shred', confirmationStatus:'unknown', routeType:'direct', isPumpSwapSell:true, parseCertain, sellTokenAmountAtomic:data.length>=16?u64le(data,8).toString():'0', preBaseReserveAtomic:null, postBaseReserveAtomic:null, preQuoteReserveLamports:null, postQuoteReserveLamports:null, receivedAtMs, decodedAtMs:Date.now(), competitionScore:0 } });
        }
      } catch (error) { parentPort?.postMessage({ type:'decode_error', message:error instanceof Error?error.message:'decode failed' }); }
    }
  }
}

run().catch((error)=>{ parentPort?.postMessage({type:'status',status:'ERROR',message:error instanceof Error?error.message:'worker failed'}); process.exitCode=1; });
