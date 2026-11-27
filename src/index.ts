import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { createPgDatabase } from './db/client.js';

const db = createPgDatabase(env.DATABASE_URL);
const app = createApp(db.basePrisma);

const server = serve(
  {
    fetch: app.fetch,
    port: env.PORT,
  },
  (info) => {
    console.log(`jl-platform-api listening on http://localhost:${info.port}`);
  },
);

async function shutdown(): Promise<void> {
  server.close();
  await db.close();
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown();
});
process.on('SIGTERM', () => {
  void shutdown();
});
