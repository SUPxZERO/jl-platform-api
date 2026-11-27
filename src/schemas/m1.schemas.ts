import { z } from '@hono/zod-openapi';
import { createPaginatedEnvelopeSchema } from '../lib/pagination.js';
import { CompanyRoleSchema } from './api.schemas.js';

const DecimalAmountString = z
  .string()
  .regex(/^\d+(\.\d{1,4})?$/, 'Must be a non-negative decimal with up to 4 decimal places');

const PositiveRateString = z
  .string()
  .regex(/^\d+(\.\d{1,6})?$/, 'Must be a positive decimal with up to 6 decimal places');

// 1. Dynamic Currency & FX History
export const UpdateCurrencyRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    symbol: z.string().trim().min(1).max(12).optional(),
    decimal_places: z.number().int().min(0).max(6).optional(),
    is_active: z.boolean().optional(),
    rate_to_base: PositiveRateString.optional(),
    note: z.string().trim().max(300).optional(),
  })
  .openapi('UpdateCurrencyRequest');

export const ExchangeRateHistorySchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    currency_id: z.string().uuid().nullable(),
    currency_code: z.string(),
    base_currency_code: z.string(),
    rate_to_base: z.string(),
    source: z.string(),
    effective_at: z.string(),
    recorded_by_user_id: z.string().uuid().nullable(),
    note: z.string().nullable(),
    created_at: z.string(),
  })
  .openapi('ExchangeRateHistory');

export const PaginatedExchangeRateHistorySchema = createPaginatedEnvelopeSchema(
  ExchangeRateHistorySchema,
  'PaginatedExchangeRateHistory',
);

export const SyncFxRequestSchema = z
  .object({
    manualOverrides: z.record(z.string(), PositiveRateString).optional(),
    note: z.string().trim().max(300).optional(),
  })
  .openapi('SyncFxRequest');

export const SyncFxResponseSchema = z
  .object({
    data: z.object({
      baseCurrencyCode: z.string(),
      source: z.string(),
      usedFallback: z.boolean(),
      updated: z.array(
        z.object({
          code: z.string(),
          previousRate: z.string(),
          newRate: z.string(),
        }),
      ),
    }),
  })
  .openapi('SyncFxResponse');

// 2. Budgets, BudgetLines, BudgetTransfers, PlanItems
export const BudgetStatusSchema = z.enum(['DRAFT', 'APPROVED', 'CLOSED', 'CANCELLED']);
export const BudgetGuardrailModeSchema = z.enum(['SOFT_WARNING', 'HARD_BLOCK']);
export const PlanItemStatusSchema = z.enum(['PLANNED', 'CONVERTED', 'CANCELLED']);

export const BudgetSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    department_id: z.string().uuid().nullable(),
    fiscal_year: z.number().int(),
    period_start: z.string(),
    period_end: z.string(),
    code: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    currency_code: z.string(),
    status: BudgetStatusSchema,
    guardrail_mode: BudgetGuardrailModeSchema,
    version: z.number().int(),
    total_approved_amount: z.string(),
    custom_fields: z.unknown(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('Budget');

export const CreateBudgetRequestSchema = z
  .object({
    department_id: z.string().uuid().nullable().optional(),
    fiscal_year: z.number().int().min(2000).max(2100),
    period_start: z.string(),
    period_end: z.string(),
    code: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().max(1000).nullable().optional(),
    currency_code: z.string().trim().min(3).max(8).optional(),
    status: z.enum(['DRAFT', 'APPROVED']).optional(),
    guardrail_mode: BudgetGuardrailModeSchema.optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
    lines: z
      .array(
        z.object({
          category_code: z.string().trim().min(1).max(64),
          name: z.string().trim().min(1).max(200),
          description: z.string().trim().max(1000).nullable().optional(),
          department_id: z.string().uuid().nullable().optional(),
          currency_code: z.string().trim().min(3).max(8).optional(),
          approved_amount: DecimalAmountString,
          guardrail_mode: BudgetGuardrailModeSchema.nullable().optional(),
          custom_fields: z.record(z.string(), z.unknown()).optional(),
        }),
      )
      .optional(),
  })
  .openapi('CreateBudgetRequest');

export const BudgetResponseSchema = z.object({ data: BudgetSchema }).openapi('BudgetResponse');
export const PaginatedBudgetsSchema = createPaginatedEnvelopeSchema(
  BudgetSchema,
  'PaginatedBudgets',
);

export const BudgetLineSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    budget_id: z.string().uuid(),
    department_id: z.string().uuid().nullable(),
    category_code: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    currency_code: z.string(),
    exchange_rate_to_base: z.string(),
    base_currency_code: z.string(),
    approved_amount: z.string(),
    approved_base_amount: z.string(),
    guardrail_mode: BudgetGuardrailModeSchema.nullable(),
    effective_guardrail_mode: BudgetGuardrailModeSchema,
    committed_base: z.string(),
    approved_not_committed_base: z.string(),
    paid_base: z.string(),
    available_base: z.string(),
    remaining_to_pay_base: z.string(),
    custom_fields: z.unknown(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('BudgetLine');

export const CreateBudgetLineRequestSchema = z
  .object({
    budget_id: z.string().uuid(),
    department_id: z.string().uuid().nullable().optional(),
    category_code: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().max(1000).nullable().optional(),
    currency_code: z.string().trim().min(3).max(8).optional(),
    approved_amount: DecimalAmountString,
    guardrail_mode: BudgetGuardrailModeSchema.nullable().optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('CreateBudgetLineRequest');

export const BudgetLineResponseSchema = z
  .object({ data: BudgetLineSchema })
  .openapi('BudgetLineResponse');
export const PaginatedBudgetLinesSchema = createPaginatedEnvelopeSchema(
  BudgetLineSchema,
  'PaginatedBudgetLines',
);

export const BudgetTransferSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    from_budget_line_id: z.string().uuid(),
    to_budget_line_id: z.string().uuid(),
    currency_code: z.string(),
    amount: z.string(),
    base_amount: z.string(),
    reason: z.string(),
    status: z.enum(['APPROVED', 'CANCELLED']),
    approved_by_user_id: z.string().uuid().nullable(),
    created_at: z.string(),
  })
  .openapi('BudgetTransfer');

export const CreateBudgetTransferRequestSchema = z
  .object({
    from_budget_line_id: z.string().uuid(),
    to_budget_line_id: z.string().uuid(),
    currency_code: z.string().trim().min(3).max(8).optional(),
    amount: DecimalAmountString,
    reason: z.string().trim().min(3).max(500),
  })
  .openapi('CreateBudgetTransferRequest');

export const BudgetTransferResponseSchema = z
  .object({ data: BudgetTransferSchema })
  .openapi('BudgetTransferResponse');
export const PaginatedBudgetTransfersSchema = createPaginatedEnvelopeSchema(
  BudgetTransferSchema,
  'PaginatedBudgetTransfers',
);

export const PlanItemSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    department_id: z.string().uuid(),
    budget_line_id: z.string().uuid().nullable(),
    title: z.string(),
    description: z.string().nullable(),
    planned_quarter: z.string().nullable(),
    target_date: z.string().nullable(),
    currency_code: z.string(),
    estimated_amount: z.string(),
    estimated_base_amount: z.string(),
    status: PlanItemStatusSchema,
    converted_request_id: z.string().uuid().nullable(),
    custom_fields: z.unknown(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('PlanItem');

export const CreatePlanItemRequestSchema = z
  .object({
    department_id: z.string().uuid(),
    budget_line_id: z.string().uuid().nullable().optional(),
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(1000).nullable().optional(),
    planned_quarter: z.string().trim().max(32).nullable().optional(),
    target_date: z.string().nullable().optional(),
    currency_code: z.string().trim().min(3).max(8).optional(),
    estimated_amount: DecimalAmountString,
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('CreatePlanItemRequest');

export const ConvertPlanItemRequestSchema = z
  .object({
    request_type_id: z.string().uuid().nullable().optional(),
    payee_id: z.string().uuid().nullable().optional(),
    subtotal_amount: DecimalAmountString.optional(),
    tax_amount: DecimalAmountString.optional(),
    total_amount: DecimalAmountString.optional(),
    tax_invoice_no: z.string().trim().max(100).nullable().optional(),
  })
  .openapi('ConvertPlanItemRequest');

export const PlanItemResponseSchema = z
  .object({ data: PlanItemSchema })
  .openapi('PlanItemResponse');
export const ConvertPlanItemResponseSchema = z
  .object({
    data: z.object({
      planItem: PlanItemSchema,
      requestId: z.string().uuid(),
      requestNo: z.string(),
    }),
  })
  .openapi('ConvertPlanItemResponse');
export const PaginatedPlanItemsSchema = createPaginatedEnvelopeSchema(
  PlanItemSchema,
  'PaginatedPlanItems',
);

// 3. RequestTypes & Payees
export const RequestTypeSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    department_id: z.string().uuid().nullable(),
    code: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    requires_attachment: z.boolean(),
    required_doc_types: z.unknown(),
    approval_flow_json: z.unknown().nullable(),
    is_active: z.boolean(),
    custom_fields: z.unknown(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('RequestType');

export const CreateRequestTypeRequestSchema = z
  .object({
    department_id: z.string().uuid().nullable().optional(),
    code: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1).max(160),
    description: z.string().trim().max(500).nullable().optional(),
    requires_attachment: z.boolean().optional(),
    required_doc_types: z.array(z.string().trim().min(1).max(64)).optional(),
    approval_flow_json: z
      .array(
        z.object({
          step_order: z.number().int().positive(),
          required_role: CompanyRoleSchema,
        }),
      )
      .nullable()
      .optional(),
    is_active: z.boolean().optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('CreateRequestTypeRequest');

export const RequestTypeResponseSchema = z
  .object({ data: RequestTypeSchema })
  .openapi('RequestTypeResponse');
export const PaginatedRequestTypesSchema = createPaginatedEnvelopeSchema(
  RequestTypeSchema,
  'PaginatedRequestTypes',
);

export const PayeeTypeSchema = z.enum([
  'SUPPLIER',
  'CONTRACTOR',
  'UTILITY',
  'GOVERNMENT',
  'EMPLOYEE',
  'OTHER',
]);

export const PayeeSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    code: z.string(),
    name: z.string(),
    payee_type: PayeeTypeSchema,
    tax_id: z.string().nullable(),
    phone: z.string().nullable(),
    email: z.string().nullable(),
    address: z.string().nullable(),
    bank_name: z.string().nullable(),
    bank_account_no: z.string().nullable(),
    bank_account_name: z.string().nullable(),
    is_active: z.boolean(),
    custom_fields: z.unknown(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('Payee');

export const CreatePayeeRequestSchema = z
  .object({
    code: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1).max(200),
    payee_type: PayeeTypeSchema.optional(),
    tax_id: z.string().trim().max(80).nullable().optional(),
    phone: z.string().trim().max(80).nullable().optional(),
    email: z.string().trim().email().nullable().optional(),
    address: z.string().trim().max(400).nullable().optional(),
    bank_name: z.string().trim().max(120).nullable().optional(),
    bank_account_no: z.string().trim().max(80).nullable().optional(),
    bank_account_name: z.string().trim().max(160).nullable().optional(),
    is_active: z.boolean().optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('CreatePayeeRequest');

export const UpdatePayeeRequestSchema = CreatePayeeRequestSchema.partial()
  .omit({ code: true })
  .openapi('UpdatePayeeRequest');

export const PayeeResponseSchema = z.object({ data: PayeeSchema }).openapi('PayeeResponse');
export const PaginatedPayeesSchema = createPaginatedEnvelopeSchema(PayeeSchema, 'PaginatedPayees');

// 4. Payment Requests & Approvals
export const PaymentRequestStatusSchema = z.enum([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
  'COMMITTED',
  'PAID',
]);

export const ApprovalStepSchema = z
  .object({
    id: z.string().uuid(),
    step_order: z.number().int(),
    required_role: CompanyRoleSchema,
    approver_user_id: z.string().uuid().nullable(),
    status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'SKIPPED']),
    decision_note: z.string().nullable(),
    decided_at: z.string().nullable(),
  })
  .openapi('ApprovalStep');

export const PaymentRequestSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    request_no: z.string(),
    department_id: z.string().uuid(),
    budget_line_id: z.string().uuid().nullable(),
    request_type_id: z.string().uuid().nullable(),
    payee_id: z.string().uuid().nullable(),
    requester_user_id: z.string().uuid(),
    title: z.string(),
    description: z.string().nullable(),
    status: PaymentRequestStatusSchema,
    subtotal_amount: z.string(),
    tax_amount: z.string(),
    total_amount: z.string(),
    tax_invoice_no: z.string().nullable(),
    tax_note: z.string().nullable(),
    currency_code: z.string(),
    exchange_rate_to_base: z.string(),
    base_currency_code: z.string(),
    base_amount: z.string(),
    over_budget_justification: z.string().nullable(),
    emergency_override_by_user_id: z.string().uuid().nullable(),
    emergency_override_reason: z.string().nullable(),
    emergency_override_at: z.string().nullable(),
    needed_by_date: z.string().nullable(),
    submitted_at: z.string().nullable(),
    approved_at: z.string().nullable(),
    rejected_at: z.string().nullable(),
    cancelled_at: z.string().nullable(),
    cancel_reason: z.string().nullable(),
    custom_fields: z.unknown(),
    approval_steps: z.array(ApprovalStepSchema).optional(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('PaymentRequest');

export const CreatePaymentRequestSchema = z
  .object({
    department_id: z.string().uuid(),
    budget_line_id: z.string().uuid().nullable().optional(),
    request_type_id: z.string().uuid().nullable().optional(),
    payee_id: z.string().uuid().nullable().optional(),
    title: z.string().trim().min(1).max(240),
    description: z.string().trim().max(2000).nullable().optional(),
    subtotal_amount: DecimalAmountString,
    tax_amount: DecimalAmountString.optional(),
    total_amount: DecimalAmountString.optional(),
    tax_invoice_no: z.string().trim().max(100).nullable().optional(),
    tax_note: z.string().trim().max(300).nullable().optional(),
    currency_code: z.string().trim().min(3).max(8).optional(),
    over_budget_justification: z.string().trim().max(1000).nullable().optional(),
    needed_by_date: z.string().nullable().optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('CreatePaymentRequest');

export const SubmitPaymentRequestSchema = z
  .object({
    over_budget_justification: z.string().trim().max(1000).nullable().optional(),
  })
  .openapi('SubmitPaymentRequest');

export const ApprovePaymentRequestSchema = z
  .object({
    note: z.string().trim().max(500).nullable().optional(),
  })
  .openapi('ApprovePaymentRequest');

export const RejectPaymentRequestSchema = z
  .object({
    note: z.string().trim().min(1).max(500),
  })
  .openapi('RejectPaymentRequest');

export const ReasonOptionalSchema = z
  .object({
    reason: z.string().trim().max(500).nullable().optional(),
  })
  .openapi('ReasonOptional');

export const EmergencyOverrideRequestSchema = z
  .object({
    reason: z.string().trim().min(3).max(500),
  })
  .openapi('EmergencyOverrideRequest');

export const PaymentRequestResponseSchema = z
  .object({ data: PaymentRequestSchema })
  .openapi('PaymentRequestResponse');
export const PaginatedPaymentRequestsSchema = createPaginatedEnvelopeSchema(
  PaymentRequestSchema,
  'PaginatedPaymentRequests',
);

// 5. Commitments & Installments
export const InstallmentSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    commitment_id: z.string().uuid(),
    sequence_no: z.number().int(),
    title: z.string(),
    deliverable: z.string().nullable(),
    due_date: z.string(),
    percentage: z.string().nullable(),
    amount: z.string(),
    base_amount: z.string(),
    paid_amount: z.string(),
    remaining_amount: z.string(),
    is_retention_release: z.boolean(),
    status: z.enum(['SCHEDULED', 'DUE', 'OVERDUE', 'PARTIALLY_PAID', 'PAID', 'CANCELLED']),
    custom_fields: z.unknown(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('Installment');

export const CommitmentSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    commitment_no: z.string(),
    payment_request_id: z.string().uuid().nullable(),
    department_id: z.string().uuid(),
    budget_line_id: z.string().uuid().nullable(),
    payee_id: z.string().uuid(),
    title: z.string(),
    description: z.string().nullable(),
    status: z.enum(['ACTIVE', 'PARTIALLY_PAID', 'COMPLETED', 'CANCELLED']),
    subtotal_amount: z.string(),
    tax_amount: z.string(),
    total_amount: z.string(),
    tax_invoice_no: z.string().nullable(),
    tax_note: z.string().nullable(),
    retention_percent: z.string(),
    retention_amount: z.string(),
    retention_released: z.boolean(),
    currency_code: z.string(),
    exchange_rate_to_base: z.string(),
    base_currency_code: z.string(),
    base_amount: z.string(),
    paid_amount: z.string(),
    paid_base_amount: z.string(),
    remaining_to_pay_amount: z.string(),
    remaining_to_pay_base: z.string(),
    start_date: z.string().nullable(),
    end_date: z.string().nullable(),
    cancelled_at: z.string().nullable(),
    cancel_reason: z.string().nullable(),
    custom_fields: z.unknown(),
    installments: z.array(InstallmentSchema).optional(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('Commitment');

export const CreateInstallmentInputSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    deliverable: z.string().trim().max(400).nullable().optional(),
    due_date: z.string(),
    percentage: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
    amount: DecimalAmountString,
    is_retention_release: z.boolean().optional(),
  })
  .openapi('CreateInstallmentInput');

export const CreateCommitmentRequestSchema = z
  .object({
    payment_request_id: z.string().uuid().nullable().optional(),
    department_id: z.string().uuid().optional(),
    budget_line_id: z.string().uuid().nullable().optional(),
    payee_id: z.string().uuid(),
    title: z.string().trim().min(1).max(240).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    subtotal_amount: DecimalAmountString.optional(),
    tax_amount: DecimalAmountString.optional(),
    total_amount: DecimalAmountString.optional(),
    tax_invoice_no: z.string().trim().max(100).nullable().optional(),
    tax_note: z.string().trim().max(300).nullable().optional(),
    retention_percent: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
    currency_code: z.string().trim().min(3).max(8).optional(),
    start_date: z.string().nullable().optional(),
    end_date: z.string().nullable().optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
    installments: z.array(CreateInstallmentInputSchema).optional(),
  })
  .openapi('CreateCommitmentRequest');

export const CommitmentResponseSchema = z
  .object({ data: CommitmentSchema })
  .openapi('CommitmentResponse');
export const InstallmentResponseSchema = z
  .object({ data: InstallmentSchema })
  .openapi('InstallmentResponse');
export const PaginatedCommitmentsSchema = createPaginatedEnvelopeSchema(
  CommitmentSchema,
  'PaginatedCommitments',
);

// 6. Payments
export const PaymentSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    voucher_no: z.string(),
    department_id: z.string().uuid(),
    payment_request_id: z.string().uuid().nullable(),
    commitment_id: z.string().uuid().nullable(),
    installment_id: z.string().uuid().nullable(),
    payee_id: z.string().uuid().nullable(),
    budget_line_id: z.string().uuid().nullable(),
    payment_type: z.enum(['STANDARD', 'REFUND', 'CREDIT_NOTE']),
    parent_payment_id: z.string().uuid().nullable(),
    payment_method: z.enum(['BANK_TRANSFER', 'CASH', 'CHEQUE', 'ABA', 'ACLEDA', 'WING', 'OTHER']),
    bank_reference: z.string().nullable(),
    paid_at: z.string(),
    status: z.enum(['POSTED', 'VOIDED']),
    void_reason: z.string().nullable(),
    voided_at: z.string().nullable(),
    description: z.string().nullable(),
    subtotal_amount: z.string(),
    tax_amount: z.string(),
    total_amount: z.string(),
    tax_invoice_no: z.string().nullable(),
    tax_note: z.string().nullable(),
    currency_code: z.string(),
    exchange_rate_to_base: z.string(),
    base_currency_code: z.string(),
    base_amount: z.string(),
    custom_fields: z.unknown(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('Payment');

export const CreatePaymentDisbursementRequestSchema = z
  .object({
    department_id: z.string().uuid().optional(),
    payment_request_id: z.string().uuid().nullable().optional(),
    commitment_id: z.string().uuid().nullable().optional(),
    installment_id: z.string().uuid().nullable().optional(),
    payee_id: z.string().uuid().nullable().optional(),
    budget_line_id: z.string().uuid().nullable().optional(),
    payment_type: z.enum(['STANDARD', 'REFUND', 'CREDIT_NOTE']).optional(),
    parent_payment_id: z.string().uuid().nullable().optional(),
    payment_method: z
      .enum(['BANK_TRANSFER', 'CASH', 'CHEQUE', 'ABA', 'ACLEDA', 'WING', 'OTHER'])
      .optional(),
    bank_reference: z.string().trim().max(120).nullable().optional(),
    paid_at: z.string().optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    subtotal_amount: DecimalAmountString,
    tax_amount: DecimalAmountString.optional(),
    total_amount: DecimalAmountString.optional(),
    tax_invoice_no: z.string().trim().max(100).nullable().optional(),
    tax_note: z.string().trim().max(300).nullable().optional(),
    currency_code: z.string().trim().min(3).max(8).optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('CreatePaymentDisbursementRequest');

export const VoidPaymentRequestSchema = z
  .object({
    reason: z.string().trim().min(3).max(500),
  })
  .openapi('VoidPaymentRequest');

export const PaymentResponseSchema = z
  .object({ data: PaymentSchema })
  .openapi('PaymentResponse');
export const PaginatedPaymentsSchema = createPaginatedEnvelopeSchema(
  PaymentSchema,
  'PaginatedPayments',
);

// 7. Document Attachments & R2 Presign
export const DocumentAttachmentSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    entity_type: z.string(),
    entity_id: z.string(),
    doc_type: z.string(),
    file_name: z.string(),
    mime_type: z.string(),
    size_bytes: z.number().int(),
    storage_key: z.string(),
    storage_provider: z.string(),
    status: z.enum(['PENDING_UPLOAD', 'UPLOADED', 'DELETED']),
    uploaded_by_user_id: z.string().uuid().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('DocumentAttachment');

export const PresignDocumentRequestSchema = z
  .object({
    entity_type: z.string().trim().min(1).max(64),
    entity_id: z.string().trim().min(1).max(128),
    doc_type: z.string().trim().min(1).max(64).optional(),
    file_name: z.string().trim().min(1).max(240),
    mime_type: z.string().trim().min(1).max(120),
    size_bytes: z.number().int().nonnegative().optional(),
    mark_uploaded: z.boolean().optional(),
  })
  .openapi('PresignDocumentRequest');

export const PresignDocumentResponseSchema = z
  .object({
    data: z.object({
      attachment: DocumentAttachmentSchema,
      uploadUrl: z.string(),
      downloadUrl: z.string(),
      expiresInSeconds: z.number().int(),
      storageProvider: z.enum(['R2', 'LOCAL_TEST']),
    }),
  })
  .openapi('PresignDocumentResponse');

export const DocumentAttachmentResponseSchema = z
  .object({ data: DocumentAttachmentSchema })
  .openapi('DocumentAttachmentResponse');

export const DocumentDownloadResponseSchema = z
  .object({
    data: z.object({
      attachment: DocumentAttachmentSchema,
      downloadUrl: z.string(),
      expiresInSeconds: z.number().int(),
    }),
  })
  .openapi('DocumentDownloadResponse');

export const PaginatedDocumentsSchema = createPaginatedEnvelopeSchema(
  DocumentAttachmentSchema,
  'PaginatedDocuments',
);

// 8. Dashboard Overview
export const DashboardOverviewQuerySchema = z.object({
  dept: z.string().trim().min(1).max(64).optional(),
  currency: z.string().trim().min(1).max(16).optional(),
  fiscalYear: z.coerce.number().int().min(2000).max(2100).optional(),
});

export const DashboardOverviewResponseSchema = z
  .object({
    data: z.object({
      fiscalYear: z.number().int(),
      departmentFilter: z.string(),
      baseCurrencyCode: z.string(),
      displayCurrencyCode: z.string(),
      displayRateToBase: z.string(),
      kpis: z.object({
        totalBudget: z.string(),
        committed: z.string(),
        actualPaid: z.string(),
        approvedNotCommitted: z.string(),
        availableBalance: z.string(),
        remainingToPay: z.string(),
      }),
      monthlySeries: z.array(
        z.object({
          month: z.number().int(),
          label: z.string(),
          budgetPlanned: z.string(),
          actualCashOut: z.string(),
        }),
      ),
      spendByDepartment: z.array(
        z.object({
          departmentId: z.string(),
          departmentCode: z.string(),
          departmentName: z.string(),
          approved: z.string(),
          committed: z.string(),
          actualPaid: z.string(),
        }),
      ),
      spendByCategory: z.array(
        z.object({
          categoryCode: z.string(),
          categoryName: z.string(),
          approved: z.string(),
          committed: z.string(),
          actualPaid: z.string(),
        }),
      ),
      actionQueue: z.object({
        pendingApprovals: z.array(
          z.object({
            id: z.string().uuid(),
            request_no: z.string(),
            title: z.string(),
            department_name: z.string(),
            total_amount: z.string(),
            currency_code: z.string(),
            display_amount: z.string(),
            over_budget: z.boolean(),
            submitted_at: z.string().nullable(),
          }),
        ),
        overdueInstallments: z.array(
          z.object({
            id: z.string().uuid(),
            commitment_id: z.string().uuid(),
            commitment_no: z.string(),
            title: z.string(),
            due_date: z.string(),
            remaining_amount: z.string(),
            currency_code: z.string(),
            display_remaining_amount: z.string(),
          }),
        ),
      }),
    }),
  })
  .openapi('DashboardOverviewResponse');
