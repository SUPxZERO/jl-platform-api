import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import type { BasePrismaClient } from '../db/rls-client.js';
import { ApiErrorSchema } from '../lib/errors.js';
import { ListQuerySchema } from '../lib/pagination.js';
import type { AuthVariables } from '../middleware/auth.middleware.js';
import { PresignDocumentResponseSchema } from '../schemas/m1.schemas.js';
import {
  ApproveExpenseClaimRequestSchema,
  CashAdvanceResponseSchema,
  CreateCashAdvanceRequestSchema,
  CreateEmployeeRequestSchema,
  CreateExpenseClaimRequestSchema,
  CreateHolidayRequestSchema,
  CreateLeaveRequestSchema,
  CreatePayrollBatchRequestSchema,
  EmployeeResponseSchema,
  ExpenseClaimResponseSchema,
  HolidayResponseSchema,
  IcsTokenResponseSchema,
  LeaveDecisionOptionalSchema,
  LeaveRequestResponseSchema,
  PaginatedCashAdvancesSchema,
  PaginatedEmployeesSchema,
  PaginatedExpenseClaimsSchema,
  PaginatedHolidaysSchema,
  PaginatedLeaveRequestsSchema,
  PaginatedPayrollBatchesSchema,
  PayrollBatchResponseSchema,
  PayrollLinesResponseSchema,
  RejectWithReasonSchema,
  RotateIcsTokenRequestSchema,
  ScheduleEventsQuerySchema,
  ScheduleEventsResponseSchema,
  SettleCashAdvanceRequestSchema,
  SubmitPayrollBatchRequestSchema,
  SyncCambodiaHolidaysRequestSchema,
  SyncCambodiaHolidaysResponseSchema,
  UpdateEmployeeRequestSchema,
} from '../schemas/m2.schemas.js';
import { generatePayrollWorkbookXlsx } from '../services/excel.service.js';
import {
  createEmployee,
  getEmployeeById,
  getEmployeeDocumentDownloadUrl,
  listEmployees,
  presignEmployeeDocument,
  updateEmployee,
} from '../services/hr-employee.service.js';
import {
  approveCashAdvance,
  approveExpenseClaim,
  createCashAdvance,
  createExpenseClaim,
  createLeaveRequest,
  decideLeaveRequest,
  listCashAdvances,
  listExpenseClaims,
  listLeaveRequests,
  rejectExpenseClaim,
  settleCashAdvance,
} from '../services/hr-workflows.service.js';
import {
  createPayrollBatch,
  getPayrollBatchById,
  getPayrollBatchLines,
  listPayrollBatches,
  submitPayrollBatch,
} from '../services/payroll.service.js';
import { generatePayrollSummaryPdf } from '../services/pdf.service.js';
import {
  createHoliday,
  generateScheduleIcsFeed,
  getScheduleEvents,
  listHolidays,
  rotateOrGetIcsToken,
  syncCambodiaHolidays,
} from '../services/schedule.service.js';

const UuidParamSchema = z.object({ id: z.string().uuid() });
const HrListQuerySchema = ListQuerySchema.extend({
  employee_id: z.string().uuid().optional(),
});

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

export function registerM2Routes(
  api: OpenAPIHono<{ Variables: AuthVariables }>,
  basePrisma: BasePrismaClient,
): void {
  // 1. HR Employee Directory & Document Presign/Download
  api.openapi(
    createRoute({
      method: 'get',
      path: '/hr/employees',
      tags: ['HR'],
      summary: 'List employees with backend pagination and salary-line RBAC redaction',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated employee directory',
          content: { 'application/json': { schema: PaginatedEmployeesSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listEmployees(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/hr/employees',
      tags: ['HR'],
      summary: 'Create employee profile (HR and Company Manager only)',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateEmployeeRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created employee',
          content: { 'application/json': { schema: EmployeeResponseSchema } },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        409: { description: 'Conflict', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const created = await createEmployee(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/hr/employees/{id}',
      tags: ['HR'],
      summary: 'Get employee detail with salary-line privacy RBAC',
      request: { params: UuidParamSchema },
      responses: {
        200: {
          description: 'Employee detail',
          content: { 'application/json': { schema: EmployeeResponseSchema } },
        },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const emp = await getEmployeeById(basePrisma, id);
      return c.json({ data: emp }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'patch',
      path: '/hr/employees/{id}',
      tags: ['HR'],
      summary: 'Update employee profile, salary, bank details, or doc keys (HR/Manager only)',
      request: {
        params: UuidParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: UpdateEmployeeRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Updated employee',
          content: { 'application/json': { schema: EmployeeResponseSchema } },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const updated = await updateEmployee(basePrisma, id, c.req.valid('json'));
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/hr/employees/{id}/documents/presign',
      tags: ['HR'],
      summary: 'Generate R2 presigned upload/download URL for employee contract or national ID',
      request: {
        params: UuidParamSchema,
        body: {
          required: true,
          content: {
            'application/json': {
              schema: z.object({
                doc_type: z.enum(['CONTRACT', 'NATIONAL_ID']),
                file_name: z.string().trim().min(1).max(200),
                mime_type: z.string().trim().min(1).max(120),
                size_bytes: z.number().int().nonnegative().optional(),
                mark_uploaded: z.boolean().optional(),
              }),
            },
          },
        },
      },
      responses: {
        201: {
          description: 'Presigned employee document URLs',
          content: { 'application/json': { schema: PresignDocumentResponseSchema } },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const result = await presignEmployeeDocument(basePrisma, id, c.req.valid('json'));
      return c.json({ data: result }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/hr/employees/{id}/documents/{docType}/download',
      tags: ['HR'],
      summary: 'Get fresh R2 presigned download URL for employee contract or national ID',
      request: {
        params: z.object({
          id: z.string().uuid(),
          docType: z.enum(['CONTRACT', 'NATIONAL_ID']),
        }),
      },
      responses: {
        200: {
          description: 'Employee document presigned download URL',
          content: {
            'application/json': {
              schema: z.object({
                data: z.object({
                  employee_id: z.string().uuid(),
                  doc_type: z.enum(['CONTRACT', 'NATIONAL_ID']),
                  storage_key: z.string(),
                  downloadUrl: z.string(),
                  expiresInSeconds: z.number().int().positive(),
                }),
              }),
            },
          },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id, docType } = c.req.valid('param');
      const result = await getEmployeeDocumentDownloadUrl(basePrisma, id, docType);
      return c.json({ data: result }, 200);
    },
  );

  // 2. Monthly Payroll Batches & Finance PaymentRequest Generator
  api.openapi(
    createRoute({
      method: 'get',
      path: '/hr/payroll-batches',
      tags: ['Payroll'],
      summary: 'List payroll batches (lines omitted from list; Finance sees totals only)',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated payroll batches',
          content: { 'application/json': { schema: PaginatedPayrollBatchesSchema } },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const result = await listPayrollBatches(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/hr/payroll-batches',
      tags: ['Payroll'],
      summary: 'Compile monthly payroll batch across active employees (HR/Manager only)',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreatePayrollBatchRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created draft payroll batch with line items',
          content: { 'application/json': { schema: PayrollBatchResponseSchema } },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const created = await createPayrollBatch(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/hr/payroll-batches/{id}',
      tags: ['Payroll'],
      summary: 'Get payroll batch detail (lines included only for HR and Company Manager)',
      request: { params: UuidParamSchema },
      responses: {
        200: {
          description: 'Payroll batch detail',
          content: { 'application/json': { schema: PayrollBatchResponseSchema } },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const batch = await getPayrollBatchById(basePrisma, id);
      return c.json({ data: batch }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/hr/payroll-batches/{id}/lines',
      tags: ['Payroll'],
      summary: 'Get individual employee payroll lines (strictly HR and Company Manager only)',
      request: { params: UuidParamSchema },
      responses: {
        200: {
          description: 'Payroll lines',
          content: { 'application/json': { schema: PayrollLinesResponseSchema } },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const lines = await getPayrollBatchLines(basePrisma, id);
      return c.json({ data: lines }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/hr/payroll-batches/{id}/submit',
      tags: ['Payroll'],
      summary: 'Lock FX snapshot and generate consolidated Finance PaymentRequest for Company Manager approval',
      request: {
        params: UuidParamSchema,
        body: {
          required: false,
          content: { 'application/json': { schema: SubmitPayrollBatchRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Submitted payroll batch linked to generated Finance PaymentRequest',
          content: { 'application/json': { schema: PayrollBatchResponseSchema } },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        422: { description: 'Invalid transition', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const body = await parseOptionalJsonBody(c, SubmitPayrollBatchRequestSchema, {});
      const updated = await submitPayrollBatch(basePrisma, id, body);
      return c.json({ data: updated }, 200);
    },
  );

  // 3. Role-Restricted Payroll Summary Khmer PDF & Excel Exports
  api.openapi(
    createRoute({
      method: 'post',
      path: '/exports/payroll/{batchId}/pdf',
      tags: ['Exports'],
      summary: 'Generate Payroll Summary Khmer + English PDF (strictly HR and Company Manager only)',
      request: { params: z.object({ batchId: z.string().uuid() }) },
      responses: {
        200: {
          description: 'Payroll summary PDF bytes',
          content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { batchId } = c.req.valid('param');
      const { bytes, filename } = await generatePayrollSummaryPdf(basePrisma, batchId);
      return toBinaryResponse(bytes, 'application/pdf', `inline; filename="${filename}"`);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/exports/payroll/{batchId}/xlsx',
      tags: ['Exports'],
      summary: 'Export Payroll Batch ExcelJS workbook (strictly HR and Company Manager only)',
      request: { params: z.object({ batchId: z.string().uuid() }) },
      responses: {
        200: {
          description: 'Payroll ExcelJS .xlsx workbook bytes',
          content: {
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
              schema: { type: 'string', format: 'binary' },
            },
          },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { batchId } = c.req.valid('param');
      const { buffer, filename } = await generatePayrollWorkbookXlsx(basePrisma, batchId);
      return toBinaryResponse(
        buffer,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        `attachment; filename="${filename}"`,
      );
    },
  );

  // 4. Employee Expense Claims
  api.openapi(
    createRoute({
      method: 'get',
      path: '/hr/expense-claims',
      tags: ['HR'],
      summary: 'List employee expense claims with backend pagination and FX totals',
      request: { query: HrListQuerySchema },
      responses: {
        200: {
          description: 'Paginated expense claims',
          content: { 'application/json': { schema: PaginatedExpenseClaimsSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listExpenseClaims(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/hr/expense-claims',
      tags: ['HR'],
      summary: 'Submit employee expense claim with R2 receipt key and locked FX snapshot',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateExpenseClaimRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created expense claim',
          content: { 'application/json': { schema: ExpenseClaimResponseSchema } },
        },
      },
    }),
    async (c) => {
      const created = await createExpenseClaim(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/hr/expense-claims/{id}/approve',
      tags: ['HR'],
      summary: 'Approve employee expense claim (optionally linking a Finance PaymentRequest)',
      request: {
        params: UuidParamSchema,
        body: {
          required: false,
          content: { 'application/json': { schema: ApproveExpenseClaimRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Approved expense claim',
          content: { 'application/json': { schema: ExpenseClaimResponseSchema } },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const body = await parseOptionalJsonBody(c, ApproveExpenseClaimRequestSchema, {});
      const updated = await approveExpenseClaim(basePrisma, id, body);
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/hr/expense-claims/{id}/reject',
      tags: ['HR'],
      summary: 'Reject employee expense claim with reason',
      request: {
        params: UuidParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: RejectWithReasonSchema } },
        },
      },
      responses: {
        200: {
          description: 'Rejected expense claim',
          content: { 'application/json': { schema: ExpenseClaimResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const { reason } = c.req.valid('json');
      const updated = await rejectExpenseClaim(basePrisma, id, reason);
      return c.json({ data: updated }, 200);
    },
  );

  // 5. Cash Advances
  api.openapi(
    createRoute({
      method: 'get',
      path: '/hr/cash-advances',
      tags: ['HR'],
      summary: 'List employee cash advances with backend pagination and outstanding aggregates',
      request: { query: HrListQuerySchema },
      responses: {
        200: {
          description: 'Paginated cash advances',
          content: { 'application/json': { schema: PaginatedCashAdvancesSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listCashAdvances(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/hr/cash-advances',
      tags: ['HR'],
      summary: 'Request employee cash advance with locked FX snapshot',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateCashAdvanceRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created cash advance',
          content: { 'application/json': { schema: CashAdvanceResponseSchema } },
        },
      },
    }),
    async (c) => {
      const created = await createCashAdvance(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/hr/cash-advances/{id}/approve',
      tags: ['HR'],
      summary: 'Approve employee cash advance',
      request: { params: UuidParamSchema },
      responses: {
        200: {
          description: 'Approved cash advance',
          content: { 'application/json': { schema: CashAdvanceResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const updated = await approveCashAdvance(basePrisma, id);
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/hr/cash-advances/{id}/settle',
      tags: ['HR'],
      summary: 'Settle cash advance via receipt, cash return, or payroll deduction',
      request: {
        params: UuidParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: SettleCashAdvanceRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Settled or partially settled cash advance',
          content: { 'application/json': { schema: CashAdvanceResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const updated = await settleCashAdvance(basePrisma, id, c.req.valid('json'));
      return c.json({ data: updated }, 200);
    },
  );

  // 6. Leave Requests
  api.openapi(
    createRoute({
      method: 'get',
      path: '/hr/leave-requests',
      tags: ['HR'],
      summary: 'List leave requests (ANNUAL, SICK, UNPAID) with backend pagination',
      request: { query: HrListQuerySchema },
      responses: {
        200: {
          description: 'Paginated leave requests',
          content: { 'application/json': { schema: PaginatedLeaveRequestsSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listLeaveRequests(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/hr/leave-requests',
      tags: ['HR'],
      summary: 'Create employee leave request',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateLeaveRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created leave request',
          content: { 'application/json': { schema: LeaveRequestResponseSchema } },
        },
      },
    }),
    async (c) => {
      const created = await createLeaveRequest(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/hr/leave-requests/{id}/approve',
      tags: ['HR'],
      summary: 'Approve leave request (feeds directly into Schedule & iCal feed)',
      request: {
        params: UuidParamSchema,
        body: {
          required: false,
          content: { 'application/json': { schema: LeaveDecisionOptionalSchema } },
        },
      },
      responses: {
        200: {
          description: 'Approved leave request',
          content: { 'application/json': { schema: LeaveRequestResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const body = await parseOptionalJsonBody(c, LeaveDecisionOptionalSchema, {});
      const updated = await decideLeaveRequest(basePrisma, id, 'APPROVED', body.note);
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/hr/leave-requests/{id}/reject',
      tags: ['HR'],
      summary: 'Reject leave request with reason',
      request: {
        params: UuidParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: RejectWithReasonSchema } },
        },
      },
      responses: {
        200: {
          description: 'Rejected leave request',
          content: { 'application/json': { schema: LeaveRequestResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const { reason } = c.req.valid('json');
      const updated = await decideLeaveRequest(basePrisma, id, 'REJECTED', reason);
      return c.json({ data: updated }, 200);
    },
  );

  // 7. Unified Schedule, Cambodia Holidays & Signed iCal (.ics) Feed
  api.openapi(
    createRoute({
      method: 'get',
      path: '/schedule/events',
      tags: ['Schedule'],
      summary: 'Aggregate Installment due dates, approved LeaveRequests, and Holidays for a date range',
      request: { query: ScheduleEventsQuerySchema },
      responses: {
        200: {
          description: 'Unified schedule events',
          content: { 'application/json': { schema: ScheduleEventsResponseSchema } },
        },
      },
    }),
    async (c) => {
      const result = await getScheduleEvents(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/schedule/ics-token',
      tags: ['Schedule'],
      summary: 'Read or rotate current user signed read-only iCal (.ics) feed URL',
      request: {
        body: {
          required: false,
          content: { 'application/json': { schema: RotateIcsTokenRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Signed iCal subscription token and URL',
          content: { 'application/json': { schema: IcsTokenResponseSchema } },
        },
      },
    }),
    async (c) => {
      const body = await parseOptionalJsonBody(c, RotateIcsTokenRequestSchema, {
        rotate: false,
      });
      const data = await rotateOrGetIcsToken(basePrisma, body);
      return c.json({ data }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/schedule/feed.ics',
      tags: ['Schedule'],
      summary: 'Signed read-only RFC 5545 iCal (.ics) feed for Google/Apple/Outlook Calendar',
      request: {
        query: z.object({
          token: z.string().min(10),
        }),
      },
      responses: {
        200: {
          description: 'RFC 5545 VCALENDAR feed',
          content: {
            'text/calendar': {
              schema: { type: 'string' },
            },
          },
        },
        401: { description: 'Invalid or rotated token', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { token } = c.req.valid('query');
      const icsBody = await generateScheduleIcsFeed(basePrisma, token);
      return new Response(icsBody, {
        status: 200,
        headers: {
          'Content-Type': 'text/calendar; charset=utf-8',
          'Content-Disposition': 'inline; filename="jl-schedule.ics"',
          'Cache-Control': 'no-store',
        },
      });
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/holidays',
      tags: ['Holidays'],
      summary: 'List Cambodia public and custom company holidays',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated holidays',
          content: { 'application/json': { schema: PaginatedHolidaysSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listHolidays(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/holidays',
      tags: ['Holidays'],
      summary: 'Create a custom company or public holiday',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateHolidayRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created holiday',
          content: { 'application/json': { schema: HolidayResponseSchema } },
        },
        409: { description: 'Conflict', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const created = await createHoliday(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/holidays/sync-cambodia',
      tags: ['Holidays'],
      summary: 'Sync official Cambodia public holidays via Nager.Date / Calendarific with offline fallback',
      request: {
        body: {
          required: false,
          content: { 'application/json': { schema: SyncCambodiaHolidaysRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Cambodia holiday sync summary',
          content: { 'application/json': { schema: SyncCambodiaHolidaysResponseSchema } },
        },
      },
    }),
    async (c) => {
      const body = await parseOptionalJsonBody(c, SyncCambodiaHolidaysRequestSchema, {});
      const result = await syncCambodiaHolidays(basePrisma, body);
      return c.json({ data: result }, 200);
    },
  );
}
