// Entry point of the Salesforce agent process (bundled to dist/agent.mjs).
import { loadAgentConfig } from '@/server/config';
import { log } from '@/server/log';
import { createAgentServer } from './server';

let cfg;
try {
  cfg = loadAgentConfig(process.env);
} catch (e) {
  console.error(`Agent configuration error: ${e instanceof Error ? e.message : 'invalid configuration'}`);
  process.exit(1);
}

const server = createAgentServer(cfg);
server.listen(cfg.agentPort, '127.0.0.1', () => log.info({ event: 'agent_listening', port: cfg.agentPort }));
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
});
