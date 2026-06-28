import { loadConfig } from '../config.js';
import { PostgresStore } from './postgres-store.js';

const config = loadConfig();
if (!config.services.databaseUrl) throw new Error('DATABASE_URL is required');
const store = new PostgresStore(config.services.databaseUrl);
await store.initialize();
await store.close();
console.log('Database migration complete');
