import { Worker } from 'node:worker_threads';
import type { DumpObservation } from '../domain/types.js';
import { HealthMonitor } from './health.js';

type WorkerMessage = { type:'observation'; observation:DumpObservation } | { type:'status'; status:'OK'|'ERROR'; message:string } | { type:'decode_error'; message:string } | { type:'heartbeat'; slot:number };

export class ShredstreamReceiver {
  private worker: Worker | null = null;
  private readonly counts = new Map<string, number>();
  private restartTimer: NodeJS.Timeout | null = null;
  private stopping = false;
  private restartAttempts = 0;
  private observationHandler: ((observation: DumpObservation) => Promise<void>) | null = null;
  private readonly pending = new Set<Promise<void>>();
  constructor(private readonly port: number | undefined, private readonly health: HealthMonitor) {}

  async start(onObservation: (observation: DumpObservation) => Promise<void>): Promise<void> {
    if (!this.port) { await this.health.report('ShredstreamReceiver','WARN','SHREDSTREAM_PORT is not configured'); return; }
    this.stopping = false;
    this.observationHandler = onObservation;
    await this.spawn();
  }

  private async spawn(): Promise<void> {
    if (this.stopping || !this.port || !this.observationHandler) return;
    const sourceMode = import.meta.url.endsWith('.ts');
    const workerUrl = new URL(sourceMode ? '../shred/worker.ts' : '../shred/worker.js', import.meta.url);
    this.worker = new Worker(workerUrl, { workerData:{port:this.port}, ...(sourceMode ? { execArgv:['--import','tsx'] } : {}) });
    this.worker.on('message', (message: WorkerMessage) => { this.track(this.onMessage(message,this.observationHandler!).catch((error: unknown) => this.reportFailure(error))); });
    this.worker.on('error', (error: unknown) => { this.track(this.reportFailure(error)); });
    this.worker.on('exit', (code) => { this.track(this.onExit(code).catch((error: unknown) => this.reportFailure(error))); });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    if(this.worker) await this.worker.terminate();
    this.worker=null;
    await Promise.all(this.pending);
  }

  private async onExit(code: number): Promise<void> {
    this.worker = null;
    if (this.stopping) return;
    await this.health.report('ShredstreamReceiver','ERROR','worker exited with code '+code+'; restarting');
    const delay = Math.min(10000, 250 * 2 ** this.restartAttempts++);
    this.restartTimer = setTimeout(() => { this.restartTimer=null; this.track(this.spawn().catch((error: unknown) => this.reportFailure(error))); }, delay);
  }

  private async onMessage(message: WorkerMessage, handler: (observation: DumpObservation) => Promise<void>): Promise<void> {
    if(message.type==='status'){ await this.health.report('ShredstreamReceiver',message.status,message.message); return; }
    if(message.type==='heartbeat'){ this.restartAttempts=0; this.health.heartbeat('ShredstreamReceiver','received slot '+message.slot); return; }
    if(message.type==='decode_error'){ await this.health.report('TxDecoder','WARN',message.message); return; }
    const key=message.observation.poolAddress+':'+message.observation.slot;
    const count=(this.counts.get(key)??0)+1; this.counts.set(key,count);
    if(this.counts.size>2000) this.counts.delete(this.counts.keys().next().value ?? '');
    const observation={...message.observation,competitionScore:Math.min(1,(count-1)/3)};
    this.health.heartbeat('TxDecoder','decoded PumpSwap sell');
    await handler(observation);
  }

  private track(task: Promise<void>): void {
    this.pending.add(task);
    void task.finally(() => this.pending.delete(task));
  }

  private async reportFailure(error: unknown): Promise<void> {
    try { await this.health.report('ShredstreamReceiver','ERROR',error instanceof Error ? error.message : 'worker processing failed'); }
    catch { this.health.setStatus('ShredstreamReceiver','ERROR','worker processing failed'); }
  }
}
