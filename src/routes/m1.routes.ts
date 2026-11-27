import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import type { BasePrismaClient } from '../db/rls-client.js';
import { ApiErrorSchema } from '../lib/errors.js';
import { ListQuerySchema } from '../lib/pagination.js';
import type { AuthVariables } from '../middleware/auth.middleware.js';
import { CurrencyResponseSchema } from '../schemas/api.schemas.js';
import {
  ApprovePaymentRequestSchema,
  BudgetLineResponseSchema,
  BudgetResponseSchema,
  BudgetTransferResponseSchema,
  CommitmentResponseSchema,
  ConvertPlanItemRequestSchema,
  ConvertPlanItemResponseSchema,
  CreateBudgetLineRequestSchema,
  CreateBudgetRequestSchema,
  CreateBudgetTransferRequestSchema,
  CreateCommitmentRequestSchema,
  CreateInstallmentInputSchema,
  CreatePayeeRequestSchema,
  CreatePaymentDisbursementRequestSchema,
  CreatePaymentRequestSchema,
  CreatePlanItemRequestSchema,
  CreateRequestTypeRequestSchema,
  DashboardOverviewQuerySchema,
  DashboardOverviewResponseSchema,
  DocumentAttachmentResponseSchema,
  DocumentDownloadResponseSchema,
  EmergencyOverrideRequestSchema,
  InstallmentResponseSchema,
  PaginatedBudgetLinesSchema,
  PaginatedBudgetsSchema,
  PaginatedBudgetTransfersSchema,
  PaginatedCommitmentsSchema,
  PaginatedDocumentsSchema,
  PaginatedExchangeRateHistorySchema,
  PaginatedPayeesSchema,
  PaginatedPaymentRequestsSchema,
  PaginatedPaymentsSchema,
  PaginatedPlanItemsSchema,
  PaginatedRequestTypesSchema,
  PayeeResponseSchema,
  PaymentRequestResponseSchema,
  PaymentResponseSchema,
  PlanItemResponseSchema,
  PresignDocumentRequestSchema,
  PresignDocumentResponseSchema,
  ReasonOptionalSchema,
  RejectPaymentRequestSchema,
  RequestTypeResponseSchema,
  SubmitPaymentRequestSchema,
  SyncFxRequestSchema,
  SyncFxResponseSchema,
  UpdateCurrencyRequestSchema,
  UpdatePayeeRequestSchema,
  VoidPaymentRequestSchema,
} from '../schemas/m1.schemas.js';
import {
  createBudget,
  createBudgetLine,
  createBudgetTransfer,
  createPlanItem,
  convertPlanItemToRequest,
  listBudgetLines,
  listBudgets,
  listBudgetTransfers,
  listPlanItems,
} from '../services/budget.service.js';
import {
  addCommitmentInstallment,
  cancelCommitment,
  createCommitment,
  getCommitmentById,
  listCommitments,
} from '../services/commitment.service.js';
import {
  listExchangeRateHistory,
  setBaseCurrency,
  syncFxRates,
  updateCurrency,
} from '../services/currency.service.js';
import { getDashboardOverview } from '../services/dashboard.service.js';
import { generateFinanceWorkbookXlsx } from '../services/excel.service.js';
import {
  createPayee,
  createRequestType,
  getPayeeById,
  listPayees,
  listRequestTypes,
  updatePayee,
} from '../services/master-data.service.js';
import { createPayment, listPayments, voidPayment } from '../services/payment.service.js';
import {
  generatePaymentVoucherPdf,
  generatePurchaseOrderPdf,
} from '../services/pdf.service.js';
import {
  approvePaymentRequest,
  cancelPaymentRequest,
  createPaymentRequest,
  emergencyOverridePaymentRequest,
  getPaymentRequestById,
  listPaymentRequests,
  rejectPaymentRequest,
  submitPaymentRequest,
} from '../services/request.service.js';
import {
  confirmDocumentUpload,
  createPresignedAttachment,
  getDocumentDownloadUrl,
  listDocuments,
} from '../services/storage.service.js';

const UuidParamSchema = z.object({ id: z.string().uuid() });

function toBinaryResponse(
  bytes: Uint8Array,
  contentType: string,
  disposition: string,
): Response {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return new Response(ab, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': disposition,
      'Cache-Control': 'no-store',
    },
  });
}

export function registerM1Routes(
  api: OpenAPIHono<{ Variables: AuthVariables }>,
  basePrisma: BasePrismaClient,
): void {
  // 1. Dynamic Currency Engine Extensions
  api.openapi(
    createRoute({
      method: 'get',
      path: '/currencies/history',
      tags: ['Currencies'],
      summary: 'List company exchange rate history with pagination and filtering',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated FX rate history',
          content: { 'application/json': { schema: PaginatedExchangeRateHistorySchema } },
        },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const query = c.req.valid('query');
      const result = await listExchangeRateHistory(basePrisma, query);
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/currencies/sync-fx',
      tags: ['Currencies'],
      summary: 'Sync daily FX reference rates (with safe offline fallback and manual override)',
      request: {
        body: {
          required: false,
          content: { 'application/json': { schema: SyncFxRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'FX sync result',
          content: { 'application/json': { schema: SyncFxResponseSchema } },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      let body: z.infer<typeof SyncFxRequestSchema> = {};
      const contentType = c.req.header('content-type') ?? '';
      if (contentType.includes('application/json')) {
        const raw = await c.req.text();
        if (raw.trim().length > 0) {
          body = SyncFxRequestSchema.parse(JSON.parse(raw));
        }
      }
      const result = await syncFxRates(basePrisma, body);
      return c.json({ data: result }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'patch',
      path: '/currencies/{id}',
      tags: ['Currencies'],
      summary: 'Update currency metadata, active status, or manual exchange rate',
      request: {
        params: UuidParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: UpdateCurrencyRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Updated currency',
          content: { 'application/json': { schema: CurrencyResponseSchema } },
        },
        400: { description: 'Validation error', content: { 'application/json': { schema: ApiErrorSchema } } },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const updated = await updateCurrency(basePrisma, id, body);
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/currencies/{id}/set-base',
      tags: ['Currencies'],
      summary: 'Switch company base currency without mutating historical locked transactions',
      request: { params: UuidParamSchema },
      responses: {
        200: {
          description: 'New base currency',
          content: { 'application/json': { schema: CurrencyResponseSchema } },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const updated = await setBaseCurrency(basePrisma, id);
      return c.json({ data: updated }, 200);
    },
  );

  // 2. Budgets, BudgetLines, BudgetTransfers, PlanItems
  api.openapi(
    createRoute({
      method: 'get',
      path: '/budgets',
      tags: ['Budgets'],
      summary: 'List company budgets with status-aware aggregates',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated budgets',
          content: { 'application/json': { schema: PaginatedBudgetsSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listBudgets(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/budgets',
      tags: ['Budgets'],
      summary: 'Create a budget (optionally with initial budget lines)',
      request: {
        body: { required: true, content: { 'application/json': { schema: CreateBudgetRequestSchema } } },
      },
      responses: {
        201: {
          description: 'Created budget',
          content: { 'application/json': { schema: BudgetResponseSchema } },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        409: { description: 'Conflict', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const created = await createBudget(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/budget-lines',
      tags: ['Budgets'],
      summary: 'List budget lines with status-aware Available & RemainingToPay balances',
      request: {
        query: ListQuerySchema.extend({ budget_id: z.string().uuid().optional() }),
      },
      responses: {
        200: {
          description: 'Paginated budget lines',
          content: { 'application/json': { schema: PaginatedBudgetLinesSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listBudgetLines(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/budget-lines',
      tags: ['Budgets'],
      summary: 'Create a budget line on a budget',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateBudgetLineRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created budget line',
          content: { 'application/json': { schema: BudgetLineResponseSchema } },
        },
      },
    }),
    async (c) => {
      const created = await createBudgetLine(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/budget-transfers',
      tags: ['Budgets'],
      summary: 'List budget transfers',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated budget transfers',
          content: { 'application/json': { schema: PaginatedBudgetTransfersSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listBudgetTransfers(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/budget-transfers',
      tags: ['Budgets'],
      summary: 'Transfer available budget between budget lines with audit log',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateBudgetTransferRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created budget transfer',
          content: { 'application/json': { schema: BudgetTransferResponseSchema } },
        },
        409: {
          description: 'Insufficient source available budget',
          content: { 'application/json': { schema: ApiErrorSchema } },
        },
      },
    }),
    async (c) => {
      const created = await createBudgetTransfer(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/plan-items',
      tags: ['Planning'],
      summary: 'List department plan items',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated plan items',
          content: { 'application/json': { schema: PaginatedPlanItemsSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listPlanItems(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/plan-items',
      tags: ['Planning'],
      summary: 'Create a department plan item',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreatePlanItemRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created plan item',
          content: { 'application/json': { schema: PlanItemResponseSchema } },
        },
      },
    }),
    async (c) => {
      const created = await createPlanItem(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/plan-items/{id}/convert',
      tags: ['Planning'],
      summary: 'Convert a planned item into a draft payment request',
      request: {
        params: UuidParamSchema,
        body: {
          required: false,
          content: { 'application/json': { schema: ConvertPlanItemRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Converted plan item and draft request',
          content: { 'application/json': { schema: ConvertPlanItemResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      let body: z.infer<typeof ConvertPlanItemRequestSchema> = {};
      const ct = c.req.header('content-type') ?? '';
      if (ct.includes('application/json')) {
        const raw = await c.req.text();
        if (raw.trim().length > 0) body = ConvertPlanItemRequestSchema.parse(JSON.parse(raw));
      }
      const result = await convertPlanItemToRequest(basePrisma, id, body);
      return c.json({ data: result }, 201);
    },
  );

  // 3. Request Types & Payees
  api.openapi(
    createRoute({
      method: 'get',
      path: '/request-types',
      tags: ['RequestTypes'],
      summary: 'List request types',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated request types',
          content: { 'application/json': { schema: PaginatedRequestTypesSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listRequestTypes(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/request-types',
      tags: ['RequestTypes'],
      summary: 'Create a request type with optional required document rules',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateRequestTypeRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created request type',
          content: { 'application/json': { schema: RequestTypeResponseSchema } },
        },
      },
    }),
    async (c) => {
      const created = await createRequestType(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/payees',
      tags: ['Payees'],
      summary: 'List payees / suppliers',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated payees',
          content: { 'application/json': { schema: PaginatedPayeesSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listPayees(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/payees',
      tags: ['Payees'],
      summary: 'Create a payee / supplier',
      request: {
        body: { required: true, content: { 'application/json': { schema: CreatePayeeRequestSchema } } },
      },
      responses: {
        201: {
          description: 'Created payee',
          content: { 'application/json': { schema: PayeeResponseSchema } },
        },
      },
    }),
    async (c) => {
      const created = await createPayee(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/payees/{id}',
      tags: ['Payees'],
      summary: 'Get payee details',
      request: { params: UuidParamSchema },
      responses: {
        200: { description: 'Payee', content: { 'application/json': { schema: PayeeResponseSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const payee = await getPayeeById(basePrisma, id);
      return c.json({ data: payee }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'patch',
      path: '/payees/{id}',
      tags: ['Payees'],
      summary: 'Update payee details',
      request: {
        params: UuidParamSchema,
        body: { required: true, content: { 'application/json': { schema: UpdatePayeeRequestSchema } } },
      },
      responses: {
        200: { description: 'Updated payee', content: { 'application/json': { schema: PayeeResponseSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const updated = await updatePayee(basePrisma, id, c.req.valid('json'));
      return c.json({ data: updated }, 200);
    },
  );

  // 4. Payment Requests & Approvals
  api.openapi(
    createRoute({
      method: 'get',
      path: '/requests',
      tags: ['Requests'],
      summary: 'List payment requests with backend pagination, filtering, and tabCounts',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated payment requests',
          content: { 'application/json': { schema: PaginatedPaymentRequestsSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listPaymentRequests(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/requests',
      tags: ['Requests'],
      summary: 'Create a draft payment request with manual tax & immutable FX snapshot',
      request: {
        body: { required: true, content: { 'application/json': { schema: CreatePaymentRequestSchema } } },
      },
      responses: {
        201: {
          description: 'Created payment request',
          content: { 'application/json': { schema: PaymentRequestResponseSchema } },
        },
      },
    }),
    async (c) => {
      const created = await createPaymentRequest(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/requests/{id}',
      tags: ['Requests'],
      summary: 'Get payment request detail including approval steps',
      request: { params: UuidParamSchema },
      responses: {
        200: {
          description: 'Payment request',
          content: { 'application/json': { schema: PaymentRequestResponseSchema } },
        },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const row = await getPaymentRequestById(basePrisma, id);
      return c.json({ data: row }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/requests/{id}/submit',
      tags: ['Requests'],
      summary: 'Submit payment request for approval (enforces required docs and budget guardrails)',
      request: {
        params: UuidParamSchema,
        body: {
          required: false,
          content: { 'application/json': { schema: SubmitPaymentRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Submitted payment request',
          content: { 'application/json': { schema: PaymentRequestResponseSchema } },
        },
        400: { description: 'Validation error', content: { 'application/json': { schema: ApiErrorSchema } } },
        409: { description: 'Budget hard block', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      let body: z.infer<typeof SubmitPaymentRequestSchema> = {};
      const ct = c.req.header('content-type') ?? '';
      if (ct.includes('application/json')) {
        const raw = await c.req.text();
        if (raw.trim().length > 0) body = SubmitPaymentRequestSchema.parse(JSON.parse(raw));
      }
      const updated = await submitPaymentRequest(basePrisma, id, body);
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/requests/{id}/approve',
      tags: ['Requests'],
      summary: 'Approve next pending approval step (enforces role and server-side approval limit)',
      request: {
        params: UuidParamSchema,
        body: {
          required: false,
          content: { 'application/json': { schema: ApprovePaymentRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Updated payment request',
          content: { 'application/json': { schema: PaymentRequestResponseSchema } },
        },
        403: { description: 'Forbidden or limit exceeded', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      let body: z.infer<typeof ApprovePaymentRequestSchema> = {};
      const ct = c.req.header('content-type') ?? '';
      if (ct.includes('application/json')) {
        const raw = await c.req.text();
        if (raw.trim().length > 0) body = ApprovePaymentRequestSchema.parse(JSON.parse(raw));
      }
      const updated = await approvePaymentRequest(basePrisma, id, body);
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/requests/{id}/reject',
      tags: ['Requests'],
      summary: 'Reject a pending payment request',
      request: {
        params: UuidParamSchema,
        body: { required: true, content: { 'application/json': { schema: RejectPaymentRequestSchema } } },
      },
      responses: {
        200: {
          description: 'Rejected payment request',
          content: { 'application/json': { schema: PaymentRequestResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const updated = await rejectPaymentRequest(basePrisma, id, c.req.valid('json'));
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/requests/{id}/cancel',
      tags: ['Requests'],
      summary: 'Cancel a payment request',
      request: {
        params: UuidParamSchema,
        body: { required: false, content: { 'application/json': { schema: ReasonOptionalSchema } } },
      },
      responses: {
        200: {
          description: 'Cancelled payment request',
          content: { 'application/json': { schema: PaymentRequestResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      let body: z.infer<typeof ReasonOptionalSchema> = {};
      const ct = c.req.header('content-type') ?? '';
      if (ct.includes('application/json')) {
        const raw = await c.req.text();
        if (raw.trim().length > 0) body = ReasonOptionalSchema.parse(JSON.parse(raw));
      }
      const updated = await cancelPaymentRequest(basePrisma, id, body);
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/requests/{id}/emergency-override',
      tags: ['Requests'],
      summary: 'Company Owner/Manager emergency budget guardrail override (audited)',
      request: {
        params: UuidParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: EmergencyOverrideRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Override recorded',
          content: { 'application/json': { schema: PaymentRequestResponseSchema } },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const updated = await emergencyOverridePaymentRequest(basePrisma, id, c.req.valid('json'));
      return c.json({ data: updated }, 200);
    },
  );

  // 5. Commitments & Installments
  api.openapi(
    createRoute({
      method: 'get',
      path: '/commitments',
      tags: ['Commitments'],
      summary: 'List commitments (POs/Contracts) with status-aware remaining-to-pay',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated commitments',
          content: { 'application/json': { schema: PaginatedCommitmentsSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listCommitments(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/commitments',
      tags: ['Commitments'],
      summary: 'Create a commitment / PO with optional retention % and installments',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateCommitmentRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created commitment',
          content: { 'application/json': { schema: CommitmentResponseSchema } },
        },
      },
    }),
    async (c) => {
      const created = await createCommitment(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/commitments/{id}',
      tags: ['Commitments'],
      summary: 'Get commitment detail including installments and retention summary',
      request: { params: UuidParamSchema },
      responses: {
        200: {
          description: 'Commitment detail',
          content: { 'application/json': { schema: CommitmentResponseSchema } },
        },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const row = await getCommitmentById(basePrisma, id);
      return c.json({ data: row }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/commitments/{id}/installments',
      tags: ['Commitments'],
      summary: 'Add an installment milestone to an active commitment',
      request: {
        params: UuidParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: CreateInstallmentInputSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created installment',
          content: { 'application/json': { schema: InstallmentResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const created = await addCommitmentInstallment(basePrisma, id, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/commitments/{id}/cancel',
      tags: ['Commitments'],
      summary: 'Cancel a commitment without posted payments',
      request: {
        params: UuidParamSchema,
        body: { required: false, content: { 'application/json': { schema: ReasonOptionalSchema } } },
      },
      responses: {
        200: {
          description: 'Cancelled commitment',
          content: { 'application/json': { schema: CommitmentResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      let body: z.infer<typeof ReasonOptionalSchema> = {};
      const ct = c.req.header('content-type') ?? '';
      if (ct.includes('application/json')) {
        const raw = await c.req.text();
        if (raw.trim().length > 0) body = ReasonOptionalSchema.parse(JSON.parse(raw));
      }
      const updated = await cancelCommitment(basePrisma, id, body);
      return c.json({ data: updated }, 200);
    },
  );

  // 6. Payments (Partial, Void, Refund / Credit Note)
  api.openapi(
    createRoute({
      method: 'get',
      path: '/payments',
      tags: ['Payments'],
      summary: 'List payments, refunds, credit notes, and voided vouchers',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated payments',
          content: { 'application/json': { schema: PaginatedPaymentsSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listPayments(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/payments',
      tags: ['Payments'],
      summary: 'Record a standard payment, partial installment payment, refund, or credit note',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreatePaymentDisbursementRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created payment voucher',
          content: { 'application/json': { schema: PaymentResponseSchema } },
        },
      },
    }),
    async (c) => {
      const created = await createPayment(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/payments/{id}/void',
      tags: ['Payments'],
      summary: 'Void a posted payment with reason (excluded from status-aware totals)',
      request: {
        params: UuidParamSchema,
        body: { required: true, content: { 'application/json': { schema: VoidPaymentRequestSchema } } },
      },
      responses: {
        200: {
          description: 'Voided payment',
          content: { 'application/json': { schema: PaymentResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const updated = await voidPayment(basePrisma, id, c.req.valid('json'));
      return c.json({ data: updated }, 200);
    },
  );

  // 7. Documents & Cloudflare R2 Presigned URLs
  api.openapi(
    createRoute({
      method: 'get',
      path: '/documents',
      tags: ['Documents'],
      summary: 'List document attachments for an entity or company',
      request: {
        query: ListQuerySchema.extend({
          entity_type: z.string().trim().optional(),
          entity_id: z.string().trim().optional(),
        }),
      },
      responses: {
        200: {
          description: 'Paginated document attachments',
          content: { 'application/json': { schema: PaginatedDocumentsSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listDocuments(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/documents/presign',
      tags: ['Documents'],
      summary: 'Generate Cloudflare R2 presigned PUT/GET URLs (with clean local/test fallback)',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: PresignDocumentRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Presigned attachment metadata and URLs',
          content: { 'application/json': { schema: PresignDocumentResponseSchema } },
        },
      },
    }),
    async (c) => {
      const result = await createPresignedAttachment(basePrisma, c.req.valid('json'));
      return c.json({ data: result }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/documents/{id}/confirm',
      tags: ['Documents'],
      summary: 'Confirm document upload completed',
      request: { params: UuidParamSchema },
      responses: {
        200: {
          description: 'Uploaded attachment',
          content: { 'application/json': { schema: DocumentAttachmentResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const updated = await confirmDocumentUpload(basePrisma, id);
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/documents/{id}/download',
      tags: ['Documents'],
      summary: 'Get fresh presigned download URL for a document attachment',
      request: { params: UuidParamSchema },
      responses: {
        200: {
          description: 'Download URL',
          content: { 'application/json': { schema: DocumentDownloadResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const result = await getDocumentDownloadUrl(basePrisma, id);
      return c.json({ data: result }, 200);
    },
  );

  // 8. Dashboard Overview SQL Aggregations
  api.openapi(
    createRoute({
      method: 'get',
      path: '/dashboard/overview',
      tags: ['Dashboard'],
      summary: 'Get SQL-aggregated 4-card KPI strip, chart series, breakdowns, and action queue',
      request: { query: DashboardOverviewQuerySchema },
      responses: {
        200: {
          description: 'Dashboard overview payload',
          content: { 'application/json': { schema: DashboardOverviewResponseSchema } },
        },
      },
    }),
    async (c) => {
      const data = await getDashboardOverview(basePrisma, c.req.valid('query'));
      return c.json({ data }, 200);
    },
  );

  // 9. Official Khmer PDF Vouchers, PO PDFs & ExcelJS Workbook Export
  api.openapi(
    createRoute({
      method: 'post',
      path: '/exports/vouchers/{paymentId}/pdf',
      tags: ['Exports'],
      summary: 'Generate official Khmer + English Payment Voucher PDF with embedded fonts & verification QR',
      request: { params: z.object({ paymentId: z.string().uuid() }) },
      responses: {
        200: {
          description: 'Payment voucher PDF bytes',
          content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } },
        },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { paymentId } = c.req.valid('param');
      const { bytes, filename } = await generatePaymentVoucherPdf(basePrisma, paymentId);
      return toBinaryResponse(bytes, 'application/pdf', `inline; filename="${filename}"`);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/exports/commitments/{commitmentId}/pdf',
      tags: ['Exports'],
      summary: 'Generate official Khmer + English Purchase Order / Commitment PDF with embedded fonts & QR',
      request: { params: z.object({ commitmentId: z.string().uuid() }) },
      responses: {
        200: {
          description: 'Purchase order PDF bytes',
          content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } },
        },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { commitmentId } = c.req.valid('param');
      const { bytes, filename } = await generatePurchaseOrderPdf(basePrisma, commitmentId);
      return toBinaryResponse(bytes, 'application/pdf', `inline; filename="${filename}"`);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/exports/finance.xlsx',
      tags: ['Exports'],
      summary: 'Export multi-sheet ExcelJS finance workbook (Summary, Requests, Installments, Payments)',
      request: { query: DashboardOverviewQuerySchema },
      responses: {
        200: {
          description: 'ExcelJS .xlsx workbook bytes',
          content: {
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
              schema: { type: 'string', format: 'binary' },
            },
          },
        },
      },
    }),
    async (c) => {
      const { buffer, filename } = await generateFinanceWorkbookXlsx(
        basePrisma,
        c.req.valid('query'),
      );
      return toBinaryResponse(
        buffer,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        `attachment; filename="${filename}"`,
      );
    },
  );
}
