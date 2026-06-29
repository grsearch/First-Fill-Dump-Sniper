import { Keypair, type PublicKey, type VersionedTransactionResponse } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { observationFromTransaction, PUMP_AMM_PROGRAM_ID } from './rpc-sell-observer.js';

const WSOL = 'So11111111111111111111111111111111111111112';

function tokenBalance(accountIndex: number, mint: string, amount: string) {
  return { accountIndex, mint, uiTokenAmount:{ amount, decimals:9, uiAmount:Number(amount)/1e9, uiAmountString:amount } };
}

function transaction(failed = false): VersionedTransactionResponse {
  const keys: PublicKey[] = Array.from({ length: 10 }, () => Keypair.generate().publicKey);
  keys[4] = Keypair.generate().publicKey;
  const wsol = { toBase58:() => WSOL, equals:(other:PublicKey) => other.toBase58() === WSOL } as PublicKey;
  keys[4] = wsol;
  keys[9] = PUMP_AMM_PROGRAM_ID;
  const data = new Uint8Array(16);
  data.set([51,230,133,164,1,127,131,173]);
  data[8] = 123;
  return {
    slot: 100,
    transaction:{
      signatures:['confirmed-signature'],
      message:{
        version:0,
        compiledInstructions:[{ programIdIndex:9, accountKeyIndexes:[0,1,2,3,4,5,6,7,8], data }],
        getAccountKeys:() => ({ get:(index:number) => keys[index] }),
      },
    },
    meta:{
      err:failed?{ InstructionError:[0,{ Custom:3012 }] }:null,
      fee:5000,
      preBalances:[],
      postBalances:[],
      preTokenBalances:[tokenBalance(7,keys[3]!.toBase58(),'1000'),tokenBalance(8,WSOL,'350000000000')],
      postTokenBalances:[tokenBalance(7,keys[3]!.toBase58(),'1100'),tokenBalance(8,WSOL,'341000000000')],
    },
  } as unknown as VersionedTransactionResponse;
}

describe('observationFromTransaction', () => {
  it('reads the target PumpSwap vault deltas from confirmed metadata', () => {
    const observation = observationFromTransaction(transaction(), 1234);
    expect(observation).toMatchObject({
      signature:'confirmed-signature',
      slot:100,
      confirmationStatus:'confirmed',
      sellTokenAmountAtomic:'100',
      preQuoteReserveLamports:'350000000000',
      postQuoteReserveLamports:'341000000000',
    });
  });

  it('marks failed transactions without treating their instruction amount as a real dump', () => {
    const observation = observationFromTransaction(transaction(true), 1234);
    expect(observation?.confirmationStatus).toBe('failed');
    expect(observation?.preQuoteReserveLamports).toBeNull();
  });
});
