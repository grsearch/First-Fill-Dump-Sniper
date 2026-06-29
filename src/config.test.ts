import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

describe('configuration safety', () => {
  it('uses practical confirmed-dump defaults', () => {
    const config = loadConfig({ NODE_ENV:'test' });
    expect(config.strategy.minSellSizeSol).toBe(5);
    expect(config.strategy.minImpactPct).toBe(2);
    expect(config.strategy.maxSignalAgeMs).toBe(5000);
  });

  it('requires persistent storage, admin auth, and RPC in production', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/API_ADMIN_TOKEN/);
    const token = 'a-secure-token-with-24-characters';
    expect(() => loadConfig({ NODE_ENV: 'production', API_ADMIN_TOKEN: 'short' })).toThrow(/24 characters/);
    expect(() => loadConfig({ NODE_ENV: 'production', API_ADMIN_TOKEN: token })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ NODE_ENV: 'production', API_ADMIN_TOKEN: token, DATABASE_URL: 'postgres://localhost/bot' })).toThrow(/SOLANA_RPC_URL/);
    expect(() => loadConfig({ NODE_ENV: 'production', API_ADMIN_TOKEN: token, DATABASE_URL: 'postgres://localhost/bot', SOLANA_RPC_URL: 'https://rpc.example.com' })).toThrow(/BIRDEYE_API_KEY/);
    expect(() => loadConfig({ NODE_ENV: 'production', API_ADMIN_TOKEN: token, DATABASE_URL: 'postgres://localhost/bot', SOLANA_RPC_URL: 'https://rpc.example.com', BIRDEYE_API_KEY:'key' })).toThrow(/SHREDSTREAM_PORT/);
  });

  it('accepts a complete production configuration', () => {
    const config = loadConfig({ NODE_ENV: 'production', API_ADMIN_TOKEN: 'a-secure-token-with-24-characters', DATABASE_URL: 'postgres://localhost/bot', SOLANA_RPC_URL: 'https://rpc.example.com', BIRDEYE_API_KEY:'key', SHREDSTREAM_PORT:'8001' });
    expect(config.env).toBe('production');
  });

  it('requires explicit acknowledgement and wallet identity for real trading',()=>{
    expect(()=>loadConfig({NODE_ENV:'test',ENABLE_LIVE_TRADING:'true'})).toThrow(/LIVE_TRADING_ACK/);
    expect(()=>loadConfig({NODE_ENV:'test',ENABLE_LIVE_TRADING:'true',LIVE_TRADING_ACK:'I_UNDERSTAND_REAL_FUNDS_ARE_AT_RISK'})).toThrow(/SOLANA_PRIVATE_KEY/);
    expect(()=>loadConfig({NODE_ENV:'test',INITIAL_MODE:'LIVE_MODE'})).toThrow(/ENABLE_LIVE_TRADING/);
  });
});
