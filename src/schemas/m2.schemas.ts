import { z } from '@hono/zod-openapi';
import { createPaginatedEnvelopeSchema } from '../lib/pagination.js';

const DecimalAmountString = z
  .string()
  .regex(/^\d+(\.\d{1,4})?$/, 'Must be a non-negative decimal with up to 4 decimal places');

const PositiveDecimalString = z
  .string()
  .regex(/^\d+(\.\d{1,4})?$/, 'Must be a non-negative decimal with up to 4 decimal places')
  .refine((v) => Number(v) > 0, 'Amount must be greater than zero');

const DateYmdOrIsoSchema = z
  .string()
  .trim()
  .refine((v) => !Number.isNaN(Date.parse(v)), 'Invalid date or ISO datetime');

// 1. Employee Directory
export const EmployeeStatusSchema = z.enum(['ACTIVE', 'ON_LEAVE', 'SUSPENDED', 'TERMINATED']);

export const EmployeeSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    department_id: z.string().uuid(),
    department_name: z.string().optional(),
    user_id: z.string().uuid().nullable(),
    employee_code: z.string(),
    name: z.string(),
    job_title: z.string(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    hire_date: z.string().nullable(),
    contract_doc_key: z.string().nullable(),
    id_doc_key: z.string().nullable(),
    base_salary: z.string().nullable(),
    currency_code: z.string(),
    bank_name: z.string().nullable(),
    bank_account_no: z.string().nullable(),
    salary_redacted: z.boolean(),
    status: EmployeeStatusSchema,
    custom_fields: z.unknown(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('Employee');

export const CreateEmployeeRequestSchema = z
  .object({
    department_id: z.string().uuid(),
    user_id: z.string().uuid().nullable().optional(),
    employee_code: z.string().trim().min(1).max(32),
    name: z.string().trim().min(1).max(200),
    job_title: z.string().trim().min(1).max(160),
    email: z.string().trim().email().nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    hire_date: DateYmdOrIsoSchema.nullable().optional(),
    contract_doc_key: z.string().trim().max(512).nullable().optional(),
    id_doc_key: z.string().trim().max(512).nullable().optional(),
    base_salary: DecimalAmountString,
    currency_code: z.string().trim().min(2).max(12).optional(),
    bank_name: z.string().trim().max(120).nullable().optional(),
    bank_account_no: z.string().trim().max(80).nullable().optional(),
    status: EmployeeStatusSchema.optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('CreateEmployeeRequest');

export const UpdateEmployeeRequestSchema = z
  .object({
    department_id: z.string().uuid().optional(),
    user_id: z.string().uuid().nullable().optional(),
    name: z.string().trim().min(1).max(200).optional(),
    job_title: z.string().trim().min(1).max(160).optional(),
    email: z.string().trim().email().nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    hire_date: DateYmdOrIsoSchema.nullable().optional(),
    contract_doc_key: z.string().trim().max(512).nullable().optional(),
    id_doc_key: z.string().trim().max(512).nullable().optional(),
    base_salary: DecimalAmountString.optional(),
    currency_code: z.string().trim().min(2).max(12).optional(),
    bank_name: z.string().trim().max(120).nullable().optional(),
    bank_account_no: z.string().trim().max(80).nullable().optional(),
    status: EmployeeStatusSchema.optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('UpdateEmployeeRequest');

export const EmployeeResponseSchema = z
  .object({ data: EmployeeSchema })
  .openapi('EmployeeResponse');

export const PaginatedEmployeesSchema = createPaginatedEnvelopeSchema(
  EmployeeSchema,
  'PaginatedEmployees',
);

// 2. Monthly Payroll Batches & Lines
export const PayrollBatchStatusSchema = z.enum([
  'DRAFT',
  'SUBMITTED',
  'APPROVED',
  'PAID',
  'CANCELLED',
]);

export const PayrollLineSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    payroll_batch_id: z.string().uuid(),
    employee_id: z.string().uuid(),
    employee_code: z.string().optional(),
    employee_name: z.string().optional(),
    department_name: z.string().optional(),
    cash_advance_id: z.string().uuid().nullable(),
    base_salary: z.string(),
    allowances: z.string(),
    advance_deductions: z.string(),
    other_deductions: z.string(),
    net_amount: z.string(),
    currency_code: z.string(),
    exchange_rate_to_base: z.string(),
    base_currency_code: z.string(),
    base_net_amount: z.string(),
    bank_name_snapshot: z.string().nullable(),
    bank_account_no_snapshot: z.string().nullable(),
    note: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('PayrollLine');

export const PayrollBatchSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    batch_no: z.string(),
    period_year: z.number().int(),
    period_month: z.number().int(),
    department_id: z.string().uuid().nullable(),
    title: z.string(),
    description: z.string().nullable(),
    status: PayrollBatchStatusSchema,
    currency_code: z.string(),
    exchange_rate_to_base: z.string(),
    base_currency_code: z.string(),
    total_base_salary: z.string(),
    total_allowances: z.string(),
    total_deductions: z.string(),
    total_net_amount: z.string(),
    base_amount: z.string(),
    headcount: z.number().int().nonnegative(),
    payment_request_id: z.string().uuid().nullable(),
    created_by_user_id: z.string().uuid().nullable(),
    submitted_at: z.string().nullable(),
    lines_redacted: z.boolean(),
    lines: z.array(PayrollLineSchema).optional(),
    custom_fields: z.unknown(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('PayrollBatch');

export const CreatePayrollLineInputSchema = z
  .object({
    employee_id: z.string().uuid(),
    cash_advance_id: z.string().uuid().nullable().optional(),
    base_salary: DecimalAmountString.optional(),
    allowances: DecimalAmountString.optional(),
    advance_deductions: DecimalAmountString.optional(),
    other_deductions: DecimalAmountString.optional(),
    note: z.string().trim().max(400).nullable().optional(),
  })
  .openapi('CreatePayrollLineInput');

export const CreatePayrollBatchRequestSchema = z
  .object({
    period_year: z.number().int().min(2000).max(2100),
    period_month: z.number().int().min(1).max(12),
    department_id: z.string().uuid().nullable().optional(),
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(1000).nullable().optional(),
    currency_code: z.string().trim().min(2).max(12).optional(),
    auto_populate: z.boolean().default(true),
    lines: z.array(CreatePayrollLineInputSchema).optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('CreatePayrollBatchRequest');

export const SubmitPayrollBatchRequestSchema = z
  .object({
    budget_line_id: z.string().uuid().nullable().optional(),
    needed_by_date: DateYmdOrIsoSchema.nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .openapi('SubmitPayrollBatchRequest');

export const PayrollBatchResponseSchema = z
  .object({ data: PayrollBatchSchema })
  .openapi('PayrollBatchResponse');

export const PayrollLinesResponseSchema = z
  .object({ data: z.array(PayrollLineSchema) })
  .openapi('PayrollLinesResponse');

export const PaginatedPayrollBatchesSchema = createPaginatedEnvelopeSchema(
  PayrollBatchSchema,
  'PaginatedPayrollBatches',
);

// 3. Employee Expense Claims
export const ClaimStatusSchema = z.enum(['PENDING', 'APPROVED', 'REJECTED', 'PAID']);

export const ExpenseClaimSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    claim_no: z.string(),
    employee_id: z.string().uuid(),
    employee_name: z.string().optional(),
    department_id: z.string().uuid(),
    title: z.string(),
    description: z.string().nullable(),
    claim_date: z.string(),
    amount: z.string(),
    currency_code: z.string(),
    exchange_rate_to_base: z.string(),
    base_currency_code: z.string(),
    base_amount: z.string(),
    receipt_doc_key: z.string().nullable(),
    status: ClaimStatusSchema,
    approved_by_user_id: z.string().uuid().nullable(),
    approved_at: z.string().nullable(),
    rejection_reason: z.string().nullable(),
    payment_request_id: z.string().uuid().nullable(),
    custom_fields: z.unknown(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('ExpenseClaim');

export const CreateExpenseClaimRequestSchema = z
  .object({
    employee_id: z.string().uuid(),
    department_id: z.string().uuid().optional(),
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(1000).nullable().optional(),
    claim_date: DateYmdOrIsoSchema.optional(),
    amount: PositiveDecimalString,
    currency_code: z.string().trim().min(2).max(12).optional(),
    receipt_doc_key: z.string().trim().max(512).nullable().optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('CreateExpenseClaimRequest');

export const ApproveExpenseClaimRequestSchema = z
  .object({
    create_payment_request: z.boolean().optional(),
    budget_line_id: z.string().uuid().nullable().optional(),
  })
  .openapi('ApproveExpenseClaimRequest');

export const RejectWithReasonSchema = z
  .object({
    reason: z.string().trim().min(2).max(500),
  })
  .openapi('RejectWithReasonRequest');

export const ExpenseClaimResponseSchema = z
  .object({ data: ExpenseClaimSchema })
  .openapi('ExpenseClaimResponse');

export const PaginatedExpenseClaimsSchema = createPaginatedEnvelopeSchema(
  ExpenseClaimSchema,
  'PaginatedExpenseClaims',
);

// 4. Cash Advances
export const CashAdvanceStatusSchema = z.enum([
  'PENDING',
  'APPROVED',
  'PARTIALLY_SETTLED',
  'SETTLED',
  'REJECTED',
]);

export const CashAdvanceSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    advance_no: z.string(),
    employee_id: z.string().uuid(),
    employee_name: z.string().optional(),
    department_id: z.string().uuid(),
    title: z.string(),
    reason: z.string().nullable(),
    requested_date: z.string(),
    amount: z.string(),
    settled_amount: z.string(),
    remaining_amount: z.string(),
    currency_code: z.string(),
    exchange_rate_to_base: z.string(),
    base_currency_code: z.string(),
    base_amount: z.string(),
    status: CashAdvanceStatusSchema,
    settlement_method: z.string().nullable(),
    settlement_note: z.string().nullable(),
    approved_by_user_id: z.string().uuid().nullable(),
    approved_at: z.string().nullable(),
    settled_at: z.string().nullable(),
    payroll_batch_id: z.string().uuid().nullable(),
    custom_fields: z.unknown(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('CashAdvance');

export const CreateCashAdvanceRequestSchema = z
  .object({
    employee_id: z.string().uuid(),
    department_id: z.string().uuid().optional(),
    title: z.string().trim().min(1).max(200),
    reason: z.string().trim().max(1000).nullable().optional(),
    requested_date: DateYmdOrIsoSchema.optional(),
    amount: PositiveDecimalString,
    currency_code: z.string().trim().min(2).max(12).optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('CreateCashAdvanceRequest');

export const SettleCashAdvanceRequestSchema = z
  .object({
    settled_amount: PositiveDecimalString,
    settlement_method: z.enum(['RECEIPT', 'PAYROLL_DEDUCTION', 'CASH_RETURN']),
    settlement_note: z.string().trim().max(500).nullable().optional(),
    payroll_batch_id: z.string().uuid().nullable().optional(),
  })
  .openapi('SettleCashAdvanceRequest');

export const CashAdvanceResponseSchema = z
  .object({ data: CashAdvanceSchema })
  .openapi('CashAdvanceResponse');

export const PaginatedCashAdvancesSchema = createPaginatedEnvelopeSchema(
  CashAdvanceSchema,
  'PaginatedCashAdvances',
);

// 5. Leave Requests
export const LeaveTypeSchema = z.enum(['ANNUAL', 'SICK', 'UNPAID']);
export const LeaveRequestStatusSchema = z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']);

export const LeaveRequestSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    request_no: z.string(),
    employee_id: z.string().uuid(),
    employee_name: z.string().optional(),
    department_id: z.string().uuid(),
    leave_type: LeaveTypeSchema,
    start_date: z.string(),
    end_date: z.string(),
    days_count: z.string(),
    reason: z.string().nullable(),
    status: LeaveRequestStatusSchema,
    reviewed_by_user_id: z.string().uuid().nullable(),
    reviewed_at: z.string().nullable(),
    review_note: z.string().nullable(),
    custom_fields: z.unknown(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('LeaveRequest');

export const CreateLeaveRequestSchema = z
  .object({
    employee_id: z.string().uuid(),
    department_id: z.string().uuid().optional(),
    leave_type: LeaveTypeSchema,
    start_date: DateYmdOrIsoSchema,
    end_date: DateYmdOrIsoSchema,
    days_count: z.number().positive().max(366).optional(),
    reason: z.string().trim().max(1000).nullable().optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('CreateLeaveRequest');

export const LeaveDecisionOptionalSchema = z
  .object({
    note: z.string().trim().max(500).optional(),
  })
  .openapi('LeaveDecisionOptional');

export const LeaveRequestResponseSchema = z
  .object({ data: LeaveRequestSchema })
  .openapi('LeaveRequestResponse');

export const PaginatedLeaveRequestsSchema = createPaginatedEnvelopeSchema(
  LeaveRequestSchema,
  'PaginatedLeaveRequests',
);

// 6. Holidays & Unified Schedule
export const HolidaySchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    date: z.string(),
    name: z.string(),
    is_public_holiday: z.boolean(),
    country_code: z.string(),
    is_custom: z.boolean(),
    source: z.string(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('Holiday');

export const CreateHolidayRequestSchema = z
  .object({
    date: DateYmdOrIsoSchema,
    name: z.string().trim().min(1).max(200),
    is_public_holiday: z.boolean().default(false),
    country_code: z.string().trim().min(2).max(8).default('KH'),
    is_custom: z.boolean().default(true),
  })
  .openapi('CreateHolidayRequest');

export const HolidayResponseSchema = z
  .object({ data: HolidaySchema })
  .openapi('HolidayResponse');

export const PaginatedHolidaysSchema = createPaginatedEnvelopeSchema(
  HolidaySchema,
  'PaginatedHolidays',
);

export const SyncCambodiaHolidaysRequestSchema = z
  .object({
    year: z.number().int().min(2000).max(2100).optional(),
  })
  .openapi('SyncCambodiaHolidaysRequest');

export const SyncCambodiaHolidaysResponseSchema = z
  .object({
    data: z.object({
      year: z.number().int(),
      source: z.string(),
      usedFallback: z.boolean(),
      syncedCount: z.number().int().nonnegative(),
      skippedCount: z.number().int().nonnegative(),
      holidays: z.array(HolidaySchema),
    }),
  })
  .openapi('SyncCambodiaHolidaysResponse');

export const ScheduleEventsQuerySchema = z.object({
  start: DateYmdOrIsoSchema.optional(),
  end: DateYmdOrIsoSchema.optional(),
  dept: z.string().trim().min(1).max(64).optional(),
});

export const ScheduleEventTypeSchema = z.enum([
  'INSTALLMENT_DUE',
  'EMPLOYEE_LEAVE',
  'HOLIDAY',
  'SAAS_RENEWAL',
  'DOMAIN_EXPIRY',
  'SSL_EXPIRY',
]);

export const ScheduleEventSchema = z
  .object({
    id: z.string(),
    event_type: ScheduleEventTypeSchema,
    title: z.string(),
    start_date: z.string(),
    end_date: z.string(),
    all_day: z.boolean(),
    department_id: z.string().uuid().nullable(),
    status: z.string(),
    reference_id: z.string(),
    metadata: z.record(z.string(), z.unknown()),
  })
  .openapi('ScheduleEvent');

export const ScheduleEventsResponseSchema = z
  .object({
    data: z.array(ScheduleEventSchema),
    meta: z.object({
      start: z.string(),
      end: z.string(),
      counts: z.object({
        installments: z.number().int().nonnegative(),
        leaves: z.number().int().nonnegative(),
        holidays: z.number().int().nonnegative(),
        saas_renewals: z.number().int().nonnegative(),
        domain_expiries: z.number().int().nonnegative(),
        ssl_expiries: z.number().int().nonnegative(),
        total: z.number().int().nonnegative(),
      }),
    }),
  })
  .openapi('ScheduleEventsResponse');

export const RotateIcsTokenRequestSchema = z
  .object({
    rotate: z.boolean().default(false),
    dept: z.string().trim().min(1).max(64).optional(),
  })
  .openapi('RotateIcsTokenRequest');

export const IcsTokenResponseSchema = z
  .object({
    data: z.object({
      token: z.string(),
      feedUrl: z.string(),
      rotated: z.boolean(),
      version: z.number().int().positive(),
    }),
  })
  .openapi('IcsTokenResponse');
