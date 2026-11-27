import { writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../app.js';
import type { BasePrismaClient } from '../db/rls-client.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUTPUT_PATH = resolve(__dirname, '../../openapi.json');

// OpenAPI schema generation inspects route Zod definitions without executing database queries.
const placeholderPrisma = {} as BasePrismaClient;
const app = createApp(placeholderPrisma);

const doc = app.getOpenAPI31Document({
  openapi: '3.1.0',
  info: {
    title: 'SEPAKAM JL Platform API',
    version: '0.1.0',
    description:
      'Multi-company internal operations platform API (M0 Foundations + M1 Core & Finance: Currency Engine, Budgets, Guardrails, Requests, Approvals, Commitments, Payments, R2 Presign, Khmer PDF Vouchers & ExcelJS).',
  },
  servers: [
    {
      url: 'http://localhost:3001',
      description: 'Local Development Server',
    },
  ],
});

await writeFile(OUTPUT_PATH, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
console.log(`Exported OpenAPI 3.1 schema to ${OUTPUT_PATH}`);
