import { z } from '@hono/zod-openapi';
import { createPaginatedEnvelopeSchema } from '../lib/pagination.js';

export const CompanyRoleSchema = z.enum([
  'DEVELOPER_ADMIN',
  'COMPANY_OWNER',
  'DEPARTMENT_LEAD',
  'FINANCE_OFFICER',
  'MEMBER',
]);

export const DepartmentStatusSchema = z.enum(['ACTIVE', 'INACTIVE', 'ARCHIVED']);

export const HealthResponseSchema = z
  .object({
    status: z.literal('ok'),
    service: z.string(),
    version: z.string(),
    timestamp: z.string(),
  })
  .openapi('HealthResponse');

export const UserSummarySchema = z
  .object({
    id: z.string().uuid(),
    email: z.string().email(),
    name: z.string(),
    totp_enabled: z.boolean(),
    preferred_locale: z.string(),
  })
  .openapi('UserSummary');

export const CompanySchema = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    legal_name: z.string(),
    logo_url: z.string().nullable(),
    accent_color: z.string(),
    fiscal_year_start_month: z.number().int().min(1).max(12),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('Company');

export const MembershipSummarySchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    user_id: z.string().uuid(),
    department_id: z.string().uuid().nullable(),
    role: CompanyRoleSchema,
    approval_limit_base: z.string(),
    is_active: z.boolean(),
  })
  .openapi('MembershipSummary');

export const SessionInfoSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    user_id: z.string().uuid(),
    two_factor_verified: z.boolean(),
    expires_at: z.string(),
  })
  .openapi('SessionInfo');

export const LoginRequestSchema = z
  .object({
    email: z.string().email(),
    password: z.string().min(6),
    companyId: z.string().uuid().optional(),
  })
  .openapi('LoginRequest');

export const DevLoginRequestSchema = z
  .object({
    email: z.string().email().optional(),
    role: CompanyRoleSchema.optional(),
    companyId: z.string().uuid().optional(),
  })
  .openapi('DevLoginRequest');

export const LoginResponseSchema = z
  .object({
    status: z.enum(['AUTHENTICATED', 'TWO_FACTOR_REQUIRED']),
    requiresTwoFactor: z.boolean(),
    twoFactorToken: z.string().optional(),
    session: SessionInfoSchema.optional(),
    user: UserSummarySchema,
    company: CompanySchema,
    membership: MembershipSummarySchema,
  })
  .openapi('LoginResponse');

export const VerifyTwoFactorRequestSchema = z
  .object({
    twoFactorToken: z.string().min(1),
    code: z.string().regex(/^\d{6}$/, 'TOTP code must be 6 digits'),
  })
  .openapi('VerifyTwoFactorRequest');

export const AuthSessionResponseSchema = z
  .object({
    status: z.literal('AUTHENTICATED'),
    session: SessionInfoSchema,
    user: UserSummarySchema,
    company: CompanySchema,
    membership: MembershipSummarySchema,
  })
  .openapi('AuthSessionResponse');

export const LogoutResponseSchema = z
  .object({
    success: z.boolean(),
  })
  .openapi('LogoutResponse');

export const CompanyResponseSchema = z
  .object({
    data: CompanySchema,
  })
  .openapi('CompanyResponse');

export const UpdateCompanyRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    legal_name: z.string().trim().min(1).max(240).optional(),
    logo_url: z.string().url().nullable().optional(),
    accent_color: z
      .string()
      .regex(/^#[0-9A-Fa-f]{6}$/, 'Accent color must be a 6-digit hex code')
      .optional(),
    fiscal_year_start_month: z.number().int().min(1).max(12).optional(),
  })
  .openapi('UpdateCompanyRequest');

export const DepartmentSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    code: z.string(),
    name: z.string(),
    head_user_id: z.string().uuid().nullable(),
    status: DepartmentStatusSchema,
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('Department');

export const CreateDepartmentRequestSchema = z
  .object({
    code: z.string().trim().min(1).max(32),
    name: z.string().trim().min(1).max(160),
    head_user_id: z.string().uuid().nullable().optional(),
    status: DepartmentStatusSchema.optional(),
  })
  .openapi('CreateDepartmentRequest');

export const DepartmentResponseSchema = z
  .object({
    data: DepartmentSchema,
  })
  .openapi('DepartmentResponse');

export const PaginatedDepartmentsSchema = createPaginatedEnvelopeSchema(
  DepartmentSchema,
  'PaginatedDepartments',
);

export const CurrencySchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    code: z.string(),
    name: z.string(),
    symbol: z.string(),
    decimal_places: z.number().int().min(0).max(6),
    is_base: z.boolean(),
    is_active: z.boolean(),
    rate_to_base: z.string(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('Currency');

export const CreateCurrencyRequestSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(3)
      .max(8)
      .transform((val) => val.toUpperCase()),
    name: z.string().trim().min(1).max(120),
    symbol: z.string().trim().min(1).max(12),
    decimal_places: z.number().int().min(0).max(6).default(2),
    is_base: z.boolean().default(false),
    is_active: z.boolean().default(true),
    rate_to_base: z
      .string()
      .regex(/^\d+(\.\d{1,6})?$/, 'rate_to_base must be a positive decimal with up to 6 places'),
  })
  .openapi('CreateCurrencyRequest');

export const CurrencyResponseSchema = z
  .object({
    data: CurrencySchema,
  })
  .openapi('CurrencyResponse');

export const PaginatedCurrenciesSchema = createPaginatedEnvelopeSchema(
  CurrencySchema,
  'PaginatedCurrencies',
);

export const AuditLogSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    actor_user_id: z.string().uuid().nullable(),
    actor_name: z.string().nullable().optional(),
    actor_email: z.string().nullable().optional(),
    entity_type: z.string(),
    entity_id: z.string(),
    action: z.string(),
    before_json: z.unknown().nullable(),
    after_json: z.unknown().nullable(),
    ip_address: z.string().nullable(),
    created_at: z.string(),
  })
  .openapi('AuditLog');

export const PaginatedAuditLogsSchema = createPaginatedEnvelopeSchema(
  AuditLogSchema,
  'PaginatedAuditLogs',
);

export const KhmerPdfPreviewRequestSchema = z
  .object({
    departmentName: z.string().trim().max(160).optional(),
    voucherNumber: z.string().trim().max(64).optional(),
    payeeName: z.string().trim().max(160).optional(),
    description: z.string().trim().max(400).optional(),
    currencyCode: z.string().trim().max(12).optional(),
    amount: z.string().trim().max(32).optional(),
  })
  .openapi('KhmerPdfPreviewRequest');
