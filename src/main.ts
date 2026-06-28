import { createApplication } from './app.js';
import { loadConfig } from './config.js';

const config=loadConfig();
const app=await createApplication(config);
const shutdown=async(signal:string)=>{app.server.log.info({signal},'shutting down');await app.stop();process.exit(0);};
process.on('SIGINT',()=>{void shutdown('SIGINT');});
process.on('SIGTERM',()=>{void shutdown('SIGTERM');});
await app.server.listen({host:config.server.host,port:config.server.port});
app.server.log.info({mode:app.state.mode},'First-Fill service started');
