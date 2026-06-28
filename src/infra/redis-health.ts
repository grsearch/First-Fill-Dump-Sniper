import { Redis } from 'ioredis';
import { HealthMonitor } from '../services/health.js';

export class RedisHealth {
  private client: Redis | null = null;
  constructor(private readonly url: string | undefined, private readonly health: HealthMonitor) {}
  async start(): Promise<void> {
    if(!this.url){ await this.health.report('Redis','WARN','REDIS_URL is not configured'); return; }
    this.client=new Redis(this.url,{lazyConnect:true,maxRetriesPerRequest:1,enableReadyCheck:true});
    this.client.on('error',(error: Error)=>{ void this.health.report('Redis','WARN',error.message); });
    try { const started=performance.now(); await this.client.connect(); await this.client.ping(); await this.health.report('Redis','OK','connected',performance.now()-started); }
    catch(error){ await this.health.report('Redis','WARN',error instanceof Error?error.message:'Redis connection failed'); }
  }
  async stop(): Promise<void> { if(this.client){ this.client.disconnect(); this.client=null; } }
}
