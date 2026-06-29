import { describe, expect, it } from 'vitest';
import { createApplication } from './app.js';
import { loadConfig } from './config.js';

describe('application controls', () => {
  it('renders readable Chinese and protects mutating routes with the admin token', async () => {
    const app = await createApplication(loadConfig({ NODE_ENV:'test', API_ADMIN_TOKEN:'secret' }));
    try {
      const page = await app.server.inject({ method:'GET',url:'/' });
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain('First-Fill 控制台');
      expect(page.body).toContain('紧急停止');
      expect(page.body).toContain('买入速度');
      expect(page.body).toContain('Symbol');
      expect(page.body).not.toContain('PAPER_MODE');
      expect(page.body).not.toContain('鎺');
      expect((await app.server.inject({ method:'POST',url:'/api/mode',payload:{mode:'TRADING_OFF'} })).statusCode).toBe(401);
      expect((await app.server.inject({ method:'POST',url:'/api/mode',headers:{authorization:'Bearer secret'},payload:{mode:'TRADING_OFF'} })).statusCode).toBe(200);
    } finally { await app.stop(); }
  });
});
