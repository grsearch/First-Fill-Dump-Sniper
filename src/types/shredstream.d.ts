declare module 'shredstream' {
  export interface ShredBatch { slot: number; transactions: Array<Uint8Array | Buffer>; }
  export class ShredListener { static bind(port: number): AsyncIterable<ShredBatch>; }
}
