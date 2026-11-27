import { OpenAPIHono } from '@hono/zod-openapi';
import { cors } from 'hono/cors';
import { env } from './config/env.js';
import type { BasePrismaClient } from './db/rls-client.js';
import { handleAppError } from './lib/errors.js';
import { buildApiRouter } from './routes/api.routes.js';

export function createApp(basePrisma: BasePrismaClient): OpenAPIHono {
  const app = new OpenAPIHono();

  app.onError(handleAppError);

  app.use(
    '/api/*',
    cors({
      origin: env.WEB_ORIGIN.split(',').map((o) => o.trim()),
      credentials: true,
      allowMethods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization'],
    }),
  );

  const apiRouter = buildApiRouter(basePrisma);
  app.route('/api/v1', apiRouter);

  app.doc31('/openapi.json', {
    openapi: '3.1.0',
    info: {
      title: 'SEPAKAM JL Platform API',
      version: '0.1.0',
      description:
        'Multi-company internal operations platform API (M0 Foundations + M1 Core & Finance: Currency Engine, Budgets, Guardrails, Requests, Approvals, Commitments, Payments, R2 Presign, Khmer PDF Vouchers & ExcelJS).',
    },
    servers: [
      {
        url: env.APP_URL,
        description: 'API Server',
      },
    ],
  });

  return app;
}
