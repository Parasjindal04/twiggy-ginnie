import { createApp } from './app.js';
import { config } from './config.js';
import { pool } from './db/index.js';
import { orderSimulator } from './services/simulator.js';

const app = createApp();

const server = app.listen(config.port, () => {
  console.log(`Twiggy API listening on http://localhost:${config.port}`);
  console.log(`Twiggy MCP endpoint ready at http://localhost:${config.port}/mcp`);
  console.log(`Genie LLM provider: ${config.llmProvider} (${config.llmModel})`);
});

function shutdown(signal: string): void {
  console.log(`Received ${signal}, shutting down gracefully...`);
  orderSimulator.shutdown();
  server.close(() => {
    void pool.end().finally(() => process.exit(0));
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
