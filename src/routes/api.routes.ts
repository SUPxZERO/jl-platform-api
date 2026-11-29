import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { env } from '../config/env.js';
import type { BasePrismaClient } from '../db/rls-client.js';
import { ApiErrorSchema, AppError } from '../lib/errors.js';
import { ListQuerySchema } from '../lib/pagination.js';
import {
  clearSessionCookie,
  createRequireAuthMiddleware,
  extractClientIp,
  extractSessionToken,
  setSessionCookie,
  type AuthVariables,
} from '../middleware/auth.middleware.js';
import {
  createInMemoryRateLimitStore,
  createRateLimitMiddleware,
} from '../middleware/rate-limit.middleware.js';
import {
  AuthSessionResponseSchema,
  CompanyResponseSchema,
  CreateCurrencyRequestSchema,
  CreateDepartmentRequestSchema,
  CurrencyResponseSchema,
  DepartmentResponseSchema,
  DevLoginRequestSchema,
  HealthResponseSchema,
  KhmerPdfPreviewRequestSchema,
  LoginRequestSchema,
  LoginResponseSchema,
  LogoutResponseSchema,
  PaginatedAuditLogsSchema,
  PaginatedCurrenciesSchema,
  PaginatedDepartmentsSchema,
  UpdateCompanyRequestSchema,
  VerifyTwoFactorRequestSchema,
} from '../schemas/api.schemas.js';
import { AuditLogListQuerySchema } from '../schemas/m5.schemas.js';
import { listAuditLogs } from '../services/audit.service.js';
import {
  devLogin,
  loginWithPassword,
  revokeSession,
  verifyTwoFactorChallenge,
} from '../services/auth.service.js';
import { getCurrentCompany, updateCurrentCompany } from '../services/company.service.js';
import { createCurrency, listCurrencies } from '../services/currency.service.js';
import {
  createDepartment,
  getDepartmentById,
  listDepartments,
} from '../services/department.service.js';
import { generateKhmerVoucherPreviewPdf } from '../services/pdf.service.js';
import { registerM1Routes } from './m1.routes.js';
import { registerM2Routes } from './m2.routes.js';
import { registerM3Routes } from './m3.routes.js';
import { registerM4Routes } from './m4.routes.js';
import { registerM5Routes } from './m5.routes.js';

export function buildApiRouter(basePrisma: BasePrismaClient): OpenAPIHono<{ Variables: AuthVariables }> {
  const api = new OpenAPIHono<{ Variables: AuthVariables }>({
    defaultHook: (result) => {
      if (!result.success) {
        throw new AppError('VALIDATION_ERROR', 'Request validation failed', {
          issues: result.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        });
      }
    },
  });

  const requireAuth = createRequireAuthMiddleware(basePrisma);
  const rateLimitStore = createInMemoryRateLimitStore();

  api.use(
    '/auth/login',
    createRateLimitMiddleware(rateLimitStore, {
      bucket: 'auth.login',
      limit: 20,
      windowMs: 60_000,
    }),
  );
  api.use(
    '/auth/verify-2fa',
    createRateLimitMiddleware(rateLimitStore, {
      bucket: 'auth.verify_2fa',
      limit: 15,
      windowMs: 60_000,
    }),
  );
  api.use(
    '/telegram/webhook',
    createRateLimitMiddleware(rateLimitStore, {
      bucket: 'telegram.webhook',
      limit: 60,
      windowMs: 60_000,
    }),
  );

  // 1. Health
  api.openapi(
    createRoute({
      method: 'get',
      path: '/health',
      tags: ['System'],
      summary: 'Health check',
      responses: {
        200: {
          description: 'Service health status',
          content: { 'application/json': { schema: HealthResponseSchema } },
        },
      },
    }),
    (c) => {
      return c.json(
        {
          status: 'ok' as const,
          service: 'jl-platform-api',
          version: '0.1.0',
          timestamp: new Date().toISOString(),
        },
        200,
      );
    },
  );

  // 2. Auth Routes
  api.openapi(
    createRoute({
      method: 'post',
      path: '/auth/login',
      tags: ['Auth'],
      summary: 'Authenticate with email and password',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: LoginRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Authenticated session or 2FA challenge required',
          content: { 'application/json': { schema: LoginResponseSchema } },
        },
        400: { description: 'Validation error', content: { 'application/json': { schema: ApiErrorSchema } } },
        401: { description: 'Invalid credentials', content: { 'application/json': { schema: ApiErrorSchema } } },
        403: { description: 'No active company membership', content: { 'application/json': { schema: ApiErrorSchema } } },
        429: { description: 'Rate limit exceeded', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const body = c.req.valid('json');
      const result = await loginWithPassword(basePrisma, {
        email: body.email,
        password: body.password,
        companyId: body.companyId,
        ipAddress: extractClientIp(c),
        userAgent: c.req.header('user-agent') ?? null,
      });

      if (result.rawToken) {
        setSessionCookie(c, result.rawToken);
      }

      return c.json(
        {
          status: result.status,
          requiresTwoFactor: result.requiresTwoFactor,
          ...(result.twoFactorToken ? { twoFactorToken: result.twoFactorToken } : {}),
          ...(result.session ? { session: result.session } : {}),
          user: result.user,
          company: result.company,
          membership: result.membership,
        },
        200,
      );
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/auth/dev-login',
      tags: ['Auth'],
      summary: 'Development-only passwordless login by email or role',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: DevLoginRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Authenticated dev session',
          content: { 'application/json': { schema: LoginResponseSchema } },
        },
        400: { description: 'Validation error', content: { 'application/json': { schema: ApiErrorSchema } } },
        403: { description: 'Forbidden outside development or no active membership', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'No matching user or active membership found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      if (env.NODE_ENV !== 'development') {
        throw new AppError('FORBIDDEN', 'Dev login is only available in development mode');
      }

      const body = c.req.valid('json');
      const result = await devLogin(basePrisma, {
        email: body.email,
        role: body.role,
        companyId: body.companyId,
        ipAddress: extractClientIp(c),
        userAgent: c.req.header('user-agent') ?? null,
      });

      if (result.rawToken) {
        setSessionCookie(c, result.rawToken);
      }

      return c.json(
        {
          status: result.status,
          requiresTwoFactor: result.requiresTwoFactor,
          ...(result.session ? { session: result.session } : {}),
          user: result.user,
          company: result.company,
          membership: result.membership,
        },
        200,
      );
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/auth/verify-2fa',
      tags: ['Auth'],
      summary: 'Verify 6-digit TOTP code and issue session cookie',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: VerifyTwoFactorRequestSchema } },
        },
      },
      responses: {
        200: {
          description: '2FA verified and session issued',
          content: { 'application/json': { schema: AuthSessionResponseSchema } },
        },
        400: { description: 'Validation error', content: { 'application/json': { schema: ApiErrorSchema } } },
        401: { description: 'Invalid TOTP or challenge token', content: { 'application/json': { schema: ApiErrorSchema } } },
        429: { description: 'Rate limit exceeded', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const body = c.req.valid('json');
      const result = await verifyTwoFactorChallenge(basePrisma, {
        twoFactorToken: body.twoFactorToken,
        code: body.code,
        ipAddress: extractClientIp(c),
        userAgent: c.req.header('user-agent') ?? null,
      });

      setSessionCookie(c, result.rawToken);

      return c.json(
        {
          status: result.status,
          session: result.session,
          user: result.user,
          company: result.company,
          membership: result.membership,
        },
        200,
      );
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/auth/logout',
      tags: ['Auth'],
      summary: 'Revoke current session and clear cookie',
      responses: {
        200: {
          description: 'Logged out',
          content: { 'application/json': { schema: LogoutResponseSchema } },
        },
      },
    }),
    async (c) => {
      const token = extractSessionToken(c);
      if (token) {
        await revokeSession(basePrisma, token, extractClientIp(c));
      }
      clearSessionCookie(c);
      return c.json({ success: true }, 200);
    },
  );

  // Protect all remaining /api/v1 routes with verified session + AsyncLocalStorage tenant context
  api.use('/auth/session', requireAuth);
  api.use('/companies/*', requireAuth);
  api.use('/departments', requireAuth);
  api.use('/departments/*', requireAuth);
  api.use('/currencies', requireAuth);
  api.use('/currencies/*', requireAuth);
  api.use('/audit-logs', requireAuth);
  api.use('/audit-logs/*', requireAuth);
  api.use('/exports/*', requireAuth);
  api.use('/budgets', requireAuth);
  api.use('/budgets/*', requireAuth);
  api.use('/budget-lines', requireAuth);
  api.use('/budget-lines/*', requireAuth);
  api.use('/budget-transfers', requireAuth);
  api.use('/budget-transfers/*', requireAuth);
  api.use('/plan-items', requireAuth);
  api.use('/plan-items/*', requireAuth);
  api.use('/request-types', requireAuth);
  api.use('/request-types/*', requireAuth);
  api.use('/payees', requireAuth);
  api.use('/payees/*', requireAuth);
  api.use('/requests', requireAuth);
  api.use('/requests/*', requireAuth);
  api.use('/commitments', requireAuth);
  api.use('/commitments/*', requireAuth);
  api.use('/payments', requireAuth);
  api.use('/payments/*', requireAuth);
  api.use('/documents', requireAuth);
  api.use('/documents/*', requireAuth);
  api.use('/dashboard/*', requireAuth);
  api.use('/hr', requireAuth);
  api.use('/hr/*', requireAuth);
  api.use('/holidays', requireAuth);
  api.use('/holidays/*', requireAuth);
  api.use('/schedule/events', requireAuth);
  api.use('/schedule/ics-token', requireAuth);
  api.use('/it', requireAuth);
  api.use('/it/*', requireAuth);
  api.use('/projects', requireAuth);
  api.use('/projects/*', requireAuth);
  api.use('/admin', requireAuth);
  api.use('/admin/*', requireAuth);
  api.use('/telegram/status', requireAuth);
  api.use('/telegram/link-token', requireAuth);
  api.use('/telegram/unlink', requireAuth);
  api.use('/imports', requireAuth);
  api.use('/imports/*', requireAuth);
  api.use('/change-orders', requireAuth);
  api.use('/change-orders/*', requireAuth);
  api.use('/reconciliation', requireAuth);
  api.use('/reconciliation/*', requireAuth);
  api.use('/forecast/*', requireAuth);
  api.use('/filter-presets', requireAuth);
  api.use('/filter-presets/*', requireAuth);
  api.use('/search', requireAuth);
  api.use('/security/*', requireAuth);

  api.openapi(
    createRoute({
      method: 'get',
      path: '/auth/session',
      tags: ['Auth'],
      summary: 'Get current authenticated session, user, company, and membership',
      responses: {
        200: {
          description: 'Active session context',
          content: { 'application/json': { schema: AuthSessionResponseSchema } },
        },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    (c) => {
      const authSession = c.get('authSession');
      return c.json(authSession, 200);
    },
  );

  // 3. Companies
  api.openapi(
    createRoute({
      method: 'get',
      path: '/companies/current',
      tags: ['Companies'],
      summary: 'Get current tenant company profile',
      responses: {
        200: {
          description: 'Current company',
          content: { 'application/json': { schema: CompanyResponseSchema } },
        },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const company = await getCurrentCompany(basePrisma);
      return c.json({ data: company }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'patch',
      path: '/companies/current',
      tags: ['Companies'],
      summary: 'Update current tenant company settings',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: UpdateCompanyRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Updated company',
          content: { 'application/json': { schema: CompanyResponseSchema } },
        },
        400: { description: 'Validation error', content: { 'application/json': { schema: ApiErrorSchema } } },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const body = c.req.valid('json');
      const updated = await updateCurrentCompany(basePrisma, body);
      return c.json({ data: updated }, 200);
    },
  );

  // 4. Departments (backend-driven pagination/search/sort/tabCounts)
  api.openapi(
    createRoute({
      method: 'get',
      path: '/departments',
      tags: ['Departments'],
      summary: 'List company departments with backend pagination, filtering, sorting, and tabCounts',
      request: {
        query: ListQuerySchema,
      },
      responses: {
        200: {
          description: 'Paginated departments',
          content: { 'application/json': { schema: PaginatedDepartmentsSchema } },
        },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const query = c.req.valid('query');
      const result = await listDepartments(basePrisma, query);
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/departments/{id}',
      tags: ['Departments'],
      summary: 'Get a single department within the current company',
      request: {
        params: z.object({
          id: z.string().uuid(),
        }),
      },
      responses: {
        200: {
          description: 'Department detail',
          content: { 'application/json': { schema: DepartmentResponseSchema } },
        },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const department = await getDepartmentById(basePrisma, id);
      return c.json({ data: department }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/departments',
      tags: ['Departments'],
      summary: 'Create a department in the current company',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateDepartmentRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created department',
          content: { 'application/json': { schema: DepartmentResponseSchema } },
        },
        400: { description: 'Validation error', content: { 'application/json': { schema: ApiErrorSchema } } },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        409: { description: 'Conflict', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const body = c.req.valid('json');
      const created = await createDepartment(basePrisma, body);
      return c.json({ data: created }, 201);
    },
  );

  // 5. Currencies
  api.openapi(
    createRoute({
      method: 'get',
      path: '/currencies',
      tags: ['Currencies'],
      summary: 'List company currencies with backend pagination and filtering',
      request: {
        query: ListQuerySchema,
      },
      responses: {
        200: {
          description: 'Paginated currencies',
          content: { 'application/json': { schema: PaginatedCurrenciesSchema } },
        },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const query = c.req.valid('query');
      const result = await listCurrencies(basePrisma, query);
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/currencies',
      tags: ['Currencies'],
      summary: 'Create a currency in the current company',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateCurrencyRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created currency',
          content: { 'application/json': { schema: CurrencyResponseSchema } },
        },
        400: { description: 'Validation error', content: { 'application/json': { schema: ApiErrorSchema } } },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        409: { description: 'Conflict', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const body = c.req.valid('json');
      const created = await createCurrency(basePrisma, body);
      return c.json({ data: created }, 201);
    },
  );

  // 6. Audit Logs
  api.openapi(
    createRoute({
      method: 'get',
      path: '/audit-logs',
      tags: ['Audit'],
      summary: 'List company audit logs with backend pagination and filtering',
      request: {
        query: AuditLogListQuerySchema,
      },
      responses: {
        200: {
          description: 'Paginated audit logs',
          content: { 'application/json': { schema: PaginatedAuditLogsSchema } },
        },
        400: { description: 'Validation error', content: { 'application/json': { schema: ApiErrorSchema } } },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const query = c.req.valid('query');
      const result = await listAuditLogs(basePrisma, query);
      return c.json(result, 200);
    },
  );

  // 7. Khmer PDF Preview Export
  api.openapi(
    createRoute({
      method: 'post',
      path: '/exports/khmer-pdf-preview',
      tags: ['Exports'],
      summary: 'Generate Khmer + English payment voucher PDF preview with embedded Noto Sans Khmer & Inter fonts',
      request: {
        body: {
          required: false,
          content: { 'application/json': { schema: KhmerPdfPreviewRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'PDF document bytes',
          content: {
            'application/pdf': {
              schema: {
                type: 'string',
                format: 'binary',
              },
            },
          },
        },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const authSession = c.get('authSession');
      let body: z.infer<typeof KhmerPdfPreviewRequestSchema> = {};
      const contentType = c.req.header('content-type') ?? '';
      if (contentType.includes('application/json')) {
        const rawText = await c.req.text();
        if (rawText.trim().length > 0) {
          body = KhmerPdfPreviewRequestSchema.parse(JSON.parse(rawText));
        }
      }

      const pdfBytes = await generateKhmerVoucherPreviewPdf({
        companyName: authSession.company.name,
        companyLegalName: authSession.company.legal_name,
        accentColor: authSession.company.accent_color,
        departmentName: body.departmentName,
        voucherNumber: body.voucherNumber,
        payeeName: body.payeeName,
        description: body.description,
        currencyCode: body.currencyCode,
        amount: body.amount,
      });

      const arrayBuffer = pdfBytes.buffer.slice(
        pdfBytes.byteOffset,
        pdfBytes.byteOffset + pdfBytes.byteLength,
      ) as ArrayBuffer;

      return new Response(arrayBuffer, {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'inline; filename="jl-khmer-voucher-preview.pdf"',
          'Cache-Control': 'no-store',
        },
      });
    },
  );

  registerM3Routes(api, basePrisma);
  registerM1Routes(api, basePrisma);
  registerM2Routes(api, basePrisma);
  registerM4Routes(api, basePrisma);
  registerM5Routes(api, basePrisma);

  return api;
}
