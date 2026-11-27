import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import type { BasePrismaClient } from '../db/rls-client.js';
import { ApiErrorSchema, AppError } from '../lib/errors.js';
import { ListQuerySchema } from '../lib/pagination.js';
import { extractClientIp, type AuthVariables } from '../middleware/auth.middleware.js';
import {
  ApproveChangeOrderRequestSchema,
  BankBatchDetailResponseSchema,
  BankLineResponseSchema,
  CashFlowForecastQuerySchema,
  CashFlowForecastResponseSchema,
  ChangeOrderResponseSchema,
  CreateBankBatchRequestSchema,
  CreateChangeOrderRequestSchema,
  CreateFilterPresetRequestSchema,
  DeleteFilterPresetResponseSchema,
  FilterPresetListQuerySchema,
  FilterPresetListResponseSchema,
  FilterPresetResponseSchema,
  GlobalSearchQuerySchema,
  GlobalSearchResponseSchema,
  ImportCommitResponseSchema,
  ImportEntityTypeSchema,
  ImportJobResponseSchema,
  ImportPreviewRequestSchema,
  ImportPreviewResponseSchema,
  MatchBankLineRequestSchema,
  PaginatedBankBatchesSchema,
  PaginatedBankLinesSchema,
  PaginatedChangeOrdersSchema,
  PaginatedImportJobsSchema,
  ReconciliationSuggestRequestSchema,
  ReconciliationSuggestResponseSchema,
  RejectChangeOrderRequestSchema,
  TelegramLinkStatusResponseSchema,
  TelegramLinkTokenResponseSchema,
  TelegramUnlinkResponseSchema,
  TelegramWebhookRequestSchema,
  TelegramWebhookResponseSchema,
} from '../schemas/m4.schemas.js';
import {
  approveChangeOrder,
  createBankBatch,
  createChangeOrder,
  listBankBatches,
  listBankLines,
  listChangeOrders,
  matchBankLine,
  rejectChangeOrder,
  suggestBankMatches,
  unmatchBankLine,
} from '../services/controls.service.js';
import {
  createSavedFilterPreset,
  deleteSavedFilterPreset,
  getCashFlowForecast,
  globalSearch,
  listSavedFilterPresets,
} from '../services/forecast-search.service.js';
import {
  commitImportJob,
  getImportJobById,
  listImportJobs,
  previewImport,
} from '../services/import.service.js';
import {
  generateTelegramLinkToken,
  getTelegramLinkStatus,
  handleTelegramWebhook,
  unlinkTelegramAccount,
} from '../services/telegram.service.js';

const UuidParamSchema = z.object({ id: z.string().uuid() });
const JobIdParamSchema = z.object({ jobId: z.string().uuid() });

async function parseOptionalJsonBody<T>(
  c: { req: { header: (name: string) => string | undefined; text: () => Promise<string> } },
  schema: z.ZodType<T>,
  fallback: T,
): Promise<T> {
  const contentType = c.req.header('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    return fallback;
  }
  const raw = await c.req.text();
  if (raw.trim().length === 0) {
    return fallback;
  }
  return schema.parse(JSON.parse(raw));
}

export function registerM4Routes(
  api: OpenAPIHono<{ Variables: AuthVariables }>,
  basePrisma: BasePrismaClient,
): void {
  // ==========================================
  // 1. Telegram Bot Interactive Workflow
  // ==========================================

  api.openapi(
    createRoute({
      method: 'get',
      path: '/telegram/status',
      tags: ['Telegram'],
      summary: 'Get current user Telegram account link status',
      responses: {
        200: {
          description: 'Telegram link status',
          content: { 'application/json': { schema: TelegramLinkStatusResponseSchema } },
        },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const status = await getTelegramLinkStatus(basePrisma);
      return c.json({ data: status }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/telegram/link-token',
      tags: ['Telegram'],
      summary: 'Generate a short-lived Telegram verification link token and deep link',
      responses: {
        200: {
          description: 'Generated link token',
          content: { 'application/json': { schema: TelegramLinkTokenResponseSchema } },
        },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const result = await generateTelegramLinkToken(basePrisma);
      return c.json({ data: result }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/telegram/unlink',
      tags: ['Telegram'],
      summary: 'Unlink Telegram chat from the current user account',
      responses: {
        200: {
          description: 'Unlink result',
          content: { 'application/json': { schema: TelegramUnlinkResponseSchema } },
        },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const result = await unlinkTelegramAccount(basePrisma);
      return c.json({ data: result }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/telegram/webhook',
      tags: ['Telegram'],
      summary: 'Telegram Bot webhook for /start linking and inline Approve/Reject callbacks',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: TelegramWebhookRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Webhook processed',
          content: { 'application/json': { schema: TelegramWebhookResponseSchema } },
        },
        403: { description: 'Invalid webhook secret', content: { 'application/json': { schema: ApiErrorSchema } } },
        429: { description: 'Rate limit exceeded', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const body = c.req.valid('json');
      const secretHeader = c.req.header('x-telegram-bot-api-secret-token') ?? null;
      const result = await handleTelegramWebhook(
        basePrisma,
        body,
        secretHeader,
        extractClientIp(c),
      );
      return c.json(result, 200);
    },
  );

  // ==========================================
  // 2. Excel / CSV / JSON Import Wizard
  // ==========================================

  api.openapi(
    createRoute({
      method: 'get',
      path: '/imports',
      tags: ['Imports'],
      summary: 'List import jobs with pagination and status filtering',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated import jobs',
          content: { 'application/json': { schema: PaginatedImportJobsSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listImportJobs(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/imports/{jobId}',
      tags: ['Imports'],
      summary: 'Get import job details',
      request: { params: JobIdParamSchema },
      responses: {
        200: {
          description: 'Import job detail',
          content: { 'application/json': { schema: ImportJobResponseSchema } },
        },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { jobId } = c.req.valid('param');
      const job = await getImportJobById(basePrisma, jobId);
      return c.json({ data: job }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/imports/preview',
      tags: ['Imports'],
      summary: 'Dry-run preview for Excel / CSV / JSON imports without writing ledger rows',
      request: {
        body: {
          required: true,
          content: {
            'application/json': { schema: ImportPreviewRequestSchema },
          },
        },
      },
      responses: {
        201: {
          description: 'Preview created',
          content: { 'application/json': { schema: ImportPreviewResponseSchema } },
        },
        400: { description: 'Validation error', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const contentType = c.req.header('content-type') ?? '';
      if (contentType.includes('multipart/form-data')) {
        const form = await c.req.parseBody();
        const entityType = ImportEntityTypeSchema.parse(form['entity_type']);
        const uploaded = form['file'];
        let fileBytes: Uint8Array | undefined;
        let filename = typeof form['filename'] === 'string' && form['filename'] ? form['filename'] : 'import.csv';
        if (uploaded && typeof uploaded === 'object' && 'arrayBuffer' in uploaded) {
          fileBytes = new Uint8Array(await uploaded.arrayBuffer());
          if ('name' in uploaded && typeof uploaded.name === 'string' && uploaded.name) {
            filename = uploaded.name;
          }
        }
        let columnMapping: Record<string, string> | undefined;
        if (typeof form['column_mapping'] === 'string' && form['column_mapping'].trim()) {
          columnMapping = JSON.parse(form['column_mapping']) as Record<string, string>;
        }
        const budgetId = typeof form['budget_id'] === 'string' && form['budget_id'] ? form['budget_id'] : undefined;

        const result = await previewImport(basePrisma, {
          entity_type: entityType,
          filename,
          column_mapping: columnMapping,
          budget_id: budgetId,
          file_bytes: fileBytes,
        });
        return c.json({ data: result.job, preview_rows: result.preview_rows }, 201);
      }

      const body = c.req.valid('json');
      const result = await previewImport(basePrisma, body);
      return c.json({ data: result.job, preview_rows: result.preview_rows }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/imports/{jobId}/commit',
      tags: ['Imports'],
      summary: 'Transactionally commit validated preview rows into ledger tables',
      request: { params: JobIdParamSchema },
      responses: {
        200: {
          description: 'Import job committed',
          content: { 'application/json': { schema: ImportCommitResponseSchema } },
        },
        400: { description: 'Validation or transition error', content: { 'application/json': { schema: ApiErrorSchema } } },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { jobId } = c.req.valid('param');
      const result = await commitImportJob(basePrisma, jobId);
      return c.json({ data: result.job, committed_ids: result.committed_ids }, 200);
    },
  );

  // ==========================================
  // 3. Commitment Change Orders
  // ==========================================

  api.openapi(
    createRoute({
      method: 'get',
      path: '/change-orders',
      tags: ['ChangeOrders'],
      summary: 'List commitment change orders with pagination and filtering',
      request: {
        query: ListQuerySchema.extend({
          commitment_id: z.string().uuid().optional(),
        }),
      },
      responses: {
        200: {
          description: 'Paginated change orders',
          content: { 'application/json': { schema: PaginatedChangeOrdersSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listChangeOrders(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/change-orders',
      tags: ['ChangeOrders'],
      summary: 'Create a commitment change order',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateChangeOrderRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created change order',
          content: { 'application/json': { schema: ChangeOrderResponseSchema } },
        },
        400: { description: 'Validation error', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const created = await createChangeOrder(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/change-orders/{id}/approve',
      tags: ['ChangeOrders'],
      summary: 'Approve change order, update commitment total, and re-evaluate budget guardrail',
      request: {
        params: UuidParamSchema,
        body: {
          required: false,
          content: { 'application/json': { schema: ApproveChangeOrderRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Approved change order',
          content: { 'application/json': { schema: ChangeOrderResponseSchema } },
        },
        400: { description: 'Validation error', content: { 'application/json': { schema: ApiErrorSchema } } },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
        409: { description: 'Budget guardrail hard block', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const body = await parseOptionalJsonBody(c, ApproveChangeOrderRequestSchema, {});
      const updated = await approveChangeOrder(basePrisma, id, body);
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/change-orders/{id}/reject',
      tags: ['ChangeOrders'],
      summary: 'Reject a pending change order',
      request: {
        params: UuidParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: RejectChangeOrderRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Rejected change order',
          content: { 'application/json': { schema: ChangeOrderResponseSchema } },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const updated = await rejectChangeOrder(basePrisma, id, body);
      return c.json({ data: updated }, 200);
    },
  );

  // ==========================================
  // 4. Bank Statement Matching / Reconciliation
  // ==========================================

  api.openapi(
    createRoute({
      method: 'get',
      path: '/reconciliation/batches',
      tags: ['Reconciliation'],
      summary: 'List uploaded bank statement batches',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated bank statement batches',
          content: { 'application/json': { schema: PaginatedBankBatchesSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listBankBatches(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/reconciliation/batches',
      tags: ['Reconciliation'],
      summary: 'Upload bank statement batch (JSON / CSV / XLSX)',
      request: {
        body: {
          required: true,
          content: {
            'application/json': { schema: CreateBankBatchRequestSchema },
          },
        },
      },
      responses: {
        201: {
          description: 'Created bank statement batch and lines',
          content: { 'application/json': { schema: BankBatchDetailResponseSchema } },
        },
        400: { description: 'Validation error', content: { 'application/json': { schema: ApiErrorSchema } } },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const contentType = c.req.header('content-type') ?? '';
      if (contentType.includes('multipart/form-data')) {
        const form = await c.req.parseBody();
        const bankName = typeof form['bank_name'] === 'string' ? form['bank_name'] : '';
        if (!bankName.trim()) {
          throw new AppError('VALIDATION_ERROR', 'bank_name is required');
        }
        const uploaded = form['file'];
        let fileBytes: Uint8Array | undefined;
        let filename = typeof form['filename'] === 'string' && form['filename'] ? form['filename'] : 'statement.csv';
        if (uploaded && typeof uploaded === 'object' && 'arrayBuffer' in uploaded) {
          fileBytes = new Uint8Array(await uploaded.arrayBuffer());
          if ('name' in uploaded && typeof uploaded.name === 'string' && uploaded.name) {
            filename = uploaded.name;
          }
        }
        const result = await createBankBatch(basePrisma, {
          bank_name: bankName.trim(),
          account_no: typeof form['account_no'] === 'string' ? form['account_no'] : null,
          filename,
          currency_code: typeof form['currency_code'] === 'string' ? form['currency_code'] : undefined,
          file_bytes: fileBytes,
        });
        return c.json({ data: result.batch, lines: result.lines }, 201);
      }

      const body = c.req.valid('json');
      const result = await createBankBatch(basePrisma, body);
      return c.json({ data: result.batch, lines: result.lines }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/reconciliation/lines',
      tags: ['Reconciliation'],
      summary: 'List bank statement lines with server-driven pagination, filters, and tabCounts',
      request: {
        query: ListQuerySchema.extend({
          batch_id: z.string().uuid().optional(),
        }),
      },
      responses: {
        200: {
          description: 'Paginated bank statement lines',
          content: { 'application/json': { schema: PaginatedBankLinesSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listBankLines(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/reconciliation/suggest',
      tags: ['Reconciliation'],
      summary: 'Suggest fuzzy/exact matches between bank statement lines and posted payments',
      request: {
        body: {
          required: false,
          content: { 'application/json': { schema: ReconciliationSuggestRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Suggested matches',
          content: { 'application/json': { schema: ReconciliationSuggestResponseSchema } },
        },
      },
    }),
    async (c) => {
      const body = await parseOptionalJsonBody(c, ReconciliationSuggestRequestSchema, {});
      const result = await suggestBankMatches(basePrisma, body);
      return c.json({ data: result }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/reconciliation/lines/{id}/match',
      tags: ['Reconciliation'],
      summary: 'Confirm match between a bank statement line and a posted payment',
      request: {
        params: UuidParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: MatchBankLineRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Matched bank statement line',
          content: { 'application/json': { schema: BankLineResponseSchema } },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
        409: { description: 'Payment already matched', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const updated = await matchBankLine(basePrisma, id, body);
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/reconciliation/lines/{id}/unmatch',
      tags: ['Reconciliation'],
      summary: 'Unmatch a reconciled bank statement line',
      request: { params: UuidParamSchema },
      responses: {
        200: {
          description: 'Unmatched bank statement line',
          content: { 'application/json': { schema: BankLineResponseSchema } },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const updated = await unmatchBankLine(basePrisma, id);
      return c.json({ data: updated }, 200);
    },
  );

  // ==========================================
  // 5. Cash-Flow Forecast, Saved Filter Presets & Cmd+K Global Search
  // ==========================================

  api.openapi(
    createRoute({
      method: 'get',
      path: '/forecast/cash-flow',
      tags: ['Forecast'],
      summary: '3-6 month projected cash-flow forecast across installments, SaaS, payroll, and commitments',
      request: { query: CashFlowForecastQuerySchema },
      responses: {
        200: {
          description: 'Monthly cash-flow forecast',
          content: { 'application/json': { schema: CashFlowForecastResponseSchema } },
        },
      },
    }),
    async (c) => {
      const result = await getCashFlowForecast(basePrisma, c.req.valid('query'));
      return c.json({ data: result }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/filter-presets',
      tags: ['FilterPresets'],
      summary: 'List personal and shared saved filter presets',
      request: { query: FilterPresetListQuerySchema },
      responses: {
        200: {
          description: 'Saved filter presets',
          content: { 'application/json': { schema: FilterPresetListResponseSchema } },
        },
      },
    }),
    async (c) => {
      const presets = await listSavedFilterPresets(basePrisma, c.req.valid('query'));
      return c.json({ data: presets }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/filter-presets',
      tags: ['FilterPresets'],
      summary: 'Save a server-side filter preset for a workspace view',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateFilterPresetRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created filter preset',
          content: { 'application/json': { schema: FilterPresetResponseSchema } },
        },
      },
    }),
    async (c) => {
      const created = await createSavedFilterPreset(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'delete',
      path: '/filter-presets/{id}',
      tags: ['FilterPresets'],
      summary: 'Delete a saved filter preset',
      request: { params: UuidParamSchema },
      responses: {
        200: {
          description: 'Deleted preset',
          content: { 'application/json': { schema: DeleteFilterPresetResponseSchema } },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const result = await deleteSavedFilterPreset(basePrisma, id);
      return c.json({ data: result }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/search',
      tags: ['Search'],
      summary: 'Unified Cmd+K global search across requests, payees, employees, projects, and IT assets',
      request: { query: GlobalSearchQuerySchema },
      responses: {
        200: {
          description: 'Grouped global search results',
          content: { 'application/json': { schema: GlobalSearchResponseSchema } },
        },
      },
    }),
    async (c) => {
      const result = await globalSearch(basePrisma, c.req.valid('query'));
      return c.json({ data: result }, 200);
    },
  );
}
