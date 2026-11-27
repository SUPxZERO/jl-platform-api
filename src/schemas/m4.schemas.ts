import { z } from '@hono/zod-openapi';
import { createPaginatedEnvelopeSchema } from '../lib/pagination.js';

const DecimalAmountString = z
  .string()
  .regex(/^\d+(\.\d{1,4})?$/, 'Must be a non-negative decimal with up to 4 decimal places');

const SignedDecimalAmountString = z
  .string()
  .regex(/^-?\d+(\.\d{1,4})?$/, 'Must be a valid decimal with up to 4 decimal places');

const DateYmdOrIsoSchema = z
  .string()
  .trim()
  .refine((v) => !Number.isNaN(Date.parse(v)), 'Invalid date or ISO datetime');

// ==========================================
// 1. Telegram Bot Interactive Workflow
// ==========================================

export const TelegramLinkStatusSchema = z
  .object({
    linked: z.boolean(),
    telegram_chat_id: z.string().nullable(),
    telegram_username: z.string().nullable(),
    verified_at: z.string().nullable(),
    pending_token_expires_at: z.string().nullable(),
  })
  .openapi('TelegramLinkStatus');

export const TelegramLinkStatusResponseSchema = z
  .object({ data: TelegramLinkStatusSchema })
  .openapi('TelegramLinkStatusResponse');

export const TelegramLinkTokenSchema = z
  .object({
    link_token: z.string(),
    expires_at: z.string(),
    bot_username: z.string().nullable(),
    deep_link: z.string().nullable(),
    command: z.string(),
  })
  .openapi('TelegramLinkToken');

export const TelegramLinkTokenResponseSchema = z
  .object({ data: TelegramLinkTokenSchema })
  .openapi('TelegramLinkTokenResponse');

export const TelegramUnlinkResponseSchema = z
  .object({
    data: z.object({
      unlinked: z.boolean(),
    }),
  })
  .openapi('TelegramUnlinkResponse');

export const TelegramWebhookRequestSchema = z
  .object({
    update_id: z.number().int().optional(),
    message: z
      .object({
        message_id: z.number().int().optional(),
        text: z.string().optional(),
        chat: z.object({
          id: z.union([z.number(), z.string()]),
          username: z.string().optional(),
        }),
        from: z
          .object({
            id: z.union([z.number(), z.string()]),
            username: z.string().optional(),
          })
          .optional(),
      })
      .optional(),
    callback_query: z
      .object({
        id: z.string(),
        data: z.string().optional(),
        from: z.object({
          id: z.union([z.number(), z.string()]),
          username: z.string().optional(),
        }),
        message: z
          .object({
            message_id: z.number().int().optional(),
            chat: z.object({
              id: z.union([z.number(), z.string()]),
            }),
          })
          .optional(),
      })
      .optional(),
  })
  .openapi('TelegramWebhookRequest');

export const TelegramWebhookResponseSchema = z
  .object({
    ok: z.boolean(),
    handled: z.string(),
    action: z.enum(['LINK', 'APPROVE', 'REJECT', 'IGNORE']).optional(),
    status: z.string().optional(),
    request_id: z.string().uuid().optional(),
    reason: z.string().optional(),
  })
  .openapi('TelegramWebhookResponse');

// ==========================================
// 2. Excel / CSV / JSON Import Wizard
// ==========================================

export const ImportEntityTypeSchema = z.enum(['PAYEE', 'BUDGET_LINE', 'PAYMENT_REQUEST']);
export const ImportJobStatusSchema = z.enum(['PREVIEWED', 'COMMITTED', 'FAILED']);
export const ImportSourceFormatSchema = z.enum(['JSON', 'CSV', 'XLSX']);

export const ImportRowErrorSchema = z
  .object({
    row_number: z.number().int().positive(),
    field: z.string(),
    code: z.string(),
    message: z.string(),
  })
  .openapi('ImportRowError');

export const ImportSummarySchema = z
  .object({
    total_rows: z.number().int().nonnegative(),
    valid_rows: z.number().int().nonnegative(),
    error_rows: z.number().int().nonnegative(),
    duplicate_rows: z.number().int().nonnegative(),
    total_base_amount: z.string(),
    base_currency_code: z.string(),
    committed_count: z.number().int().nonnegative().optional(),
  })
  .openapi('ImportSummary');

export const ImportJobSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    created_by_user_id: z.string().uuid().nullable(),
    entity_type: ImportEntityTypeSchema,
    filename: z.string(),
    source_format: z.string(),
    status: ImportJobStatusSchema,
    column_mapping_json: z.record(z.string(), z.string()),
    summary_json: ImportSummarySchema,
    errors_json: z.array(ImportRowErrorSchema),
    committed_at: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('ImportJob');

export const ImportPreviewRequestSchema = z
  .object({
    entity_type: ImportEntityTypeSchema,
    filename: z.string().trim().min(1).max(255).default('import.json'),
    source_format: ImportSourceFormatSchema.optional(),
    column_mapping: z.record(z.string(), z.string()).optional(),
    budget_id: z.string().uuid().optional(),
    rows: z.array(z.record(z.string(), z.unknown())).optional(),
    csv_text: z.string().optional(),
    content_base64: z.string().optional(),
  })
  .openapi('ImportPreviewRequest');

export const ImportPreviewResponseSchema = z
  .object({
    data: ImportJobSchema,
    preview_rows: z.array(z.record(z.string(), z.unknown())),
  })
  .openapi('ImportPreviewResponse');

export const ImportJobResponseSchema = z
  .object({
    data: ImportJobSchema,
  })
  .openapi('ImportJobResponse');

export const ImportCommitResponseSchema = z
  .object({
    data: ImportJobSchema,
    committed_ids: z.array(z.string().uuid()),
  })
  .openapi('ImportCommitResponse');

export const PaginatedImportJobsSchema = createPaginatedEnvelopeSchema(
  ImportJobSchema,
  'PaginatedImportJobs',
);

// ==========================================
// 3. Commitment Change Orders
// ==========================================

export const ChangeOrderStatusSchema = z.enum(['PENDING', 'APPROVED', 'REJECTED']);

export const ChangeOrderSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    change_order_no: z.string(),
    commitment_id: z.string().uuid(),
    delta_amount: z.string(),
    delta_base_amount: z.string(),
    currency_code: z.string(),
    exchange_rate_to_base: z.string(),
    base_currency_code: z.string(),
    reason: z.string(),
    status: ChangeOrderStatusSchema,
    over_budget_justification: z.string().nullable(),
    requested_by_user_id: z.string().uuid().nullable(),
    approved_by_user_id: z.string().uuid().nullable(),
    approved_at: z.string().nullable(),
    rejected_by_user_id: z.string().uuid().nullable(),
    rejected_at: z.string().nullable(),
    rejection_reason: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('ChangeOrder');

export const CreateChangeOrderRequestSchema = z
  .object({
    commitment_id: z.string().uuid(),
    delta_amount: SignedDecimalAmountString,
    reason: z.string().trim().min(2).max(1000),
    over_budget_justification: z.string().trim().max(1000).nullable().optional(),
  })
  .openapi('CreateChangeOrderRequest');

export const ApproveChangeOrderRequestSchema = z
  .object({
    over_budget_justification: z.string().trim().max(1000).nullable().optional(),
  })
  .openapi('ApproveChangeOrderRequest');

export const RejectChangeOrderRequestSchema = z
  .object({
    reason: z.string().trim().min(2).max(1000),
  })
  .openapi('RejectChangeOrderRequest');

export const ChangeOrderResponseSchema = z
  .object({ data: ChangeOrderSchema })
  .openapi('ChangeOrderResponse');

export const PaginatedChangeOrdersSchema = createPaginatedEnvelopeSchema(
  ChangeOrderSchema,
  'PaginatedChangeOrders',
);

// ==========================================
// 4. Bank Statement Matching / Reconciliation
// ==========================================

export const BankMatchStatusSchema = z.enum(['UNMATCHED', 'SUGGESTED', 'MATCHED']);

export const BankStatementBatchSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    batch_no: z.string(),
    bank_name: z.string(),
    account_no: z.string().nullable(),
    filename: z.string(),
    currency_code: z.string(),
    statement_from: z.string().nullable(),
    statement_to: z.string().nullable(),
    total_lines: z.number().int().nonnegative(),
    matched_lines: z.number().int().nonnegative(),
    total_amount: z.string(),
    uploaded_by_user_id: z.string().uuid().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('BankStatementBatch');

export const BankPaymentSummarySchema = z
  .object({
    id: z.string().uuid(),
    voucher_no: z.string(),
    bank_reference: z.string().nullable(),
    total_amount: z.string(),
    currency_code: z.string(),
    paid_at: z.string(),
    payee_name: z.string().nullable(),
  })
  .openapi('BankPaymentSummary');

export const BankStatementLineSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    batch_id: z.string().uuid(),
    line_no: z.number().int().positive(),
    statement_date: z.string(),
    reference: z.string().nullable(),
    description: z.string(),
    amount: z.string(),
    currency_code: z.string(),
    matched_payment_id: z.string().uuid().nullable(),
    suggested_payment_id: z.string().uuid().nullable(),
    match_status: BankMatchStatusSchema,
    match_confidence: z.string().nullable(),
    matched_by_user_id: z.string().uuid().nullable(),
    matched_at: z.string().nullable(),
    matched_payment: BankPaymentSummarySchema.nullable().optional(),
    suggested_payment: BankPaymentSummarySchema.nullable().optional(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('BankStatementLine');

export const BankStatementLineInputSchema = z.object({
  statement_date: DateYmdOrIsoSchema,
  reference: z.string().trim().max(200).nullable().optional(),
  description: z.string().trim().min(1).max(500),
  amount: DecimalAmountString,
  currency_code: z.string().trim().min(2).max(12).optional(),
});

export const CreateBankBatchRequestSchema = z
  .object({
    bank_name: z.string().trim().min(1).max(120),
    account_no: z.string().trim().max(80).nullable().optional(),
    filename: z.string().trim().min(1).max(255).default('statement.csv'),
    currency_code: z.string().trim().min(2).max(12).optional(),
    source_format: ImportSourceFormatSchema.optional(),
    lines: z.array(BankStatementLineInputSchema).optional(),
    csv_text: z.string().optional(),
    content_base64: z.string().optional(),
  })
  .openapi('CreateBankBatchRequest');

export const BankBatchDetailResponseSchema = z
  .object({
    data: BankStatementBatchSchema,
    lines: z.array(BankStatementLineSchema),
  })
  .openapi('BankBatchDetailResponse');

export const PaginatedBankBatchesSchema = createPaginatedEnvelopeSchema(
  BankStatementBatchSchema,
  'PaginatedBankBatches',
);

export const PaginatedBankLinesSchema = createPaginatedEnvelopeSchema(
  BankStatementLineSchema,
  'PaginatedBankLines',
);

export const ReconciliationSuggestRequestSchema = z
  .object({
    batch_id: z.string().uuid().optional(),
  })
  .openapi('ReconciliationSuggestRequest');

export const ReconciliationSuggestionItemSchema = z
  .object({
    line_id: z.string().uuid(),
    suggested_payment_id: z.string().uuid(),
    confidence: z.string(),
    voucher_no: z.string(),
  })
  .openapi('ReconciliationSuggestionItem');

export const ReconciliationSuggestResponseSchema = z
  .object({
    data: z.object({
      evaluated: z.number().int().nonnegative(),
      suggested: z.number().int().nonnegative(),
      suggestions: z.array(ReconciliationSuggestionItemSchema),
    }),
  })
  .openapi('ReconciliationSuggestResponse');

export const MatchBankLineRequestSchema = z
  .object({
    payment_id: z.string().uuid(),
  })
  .openapi('MatchBankLineRequest');

export const BankLineResponseSchema = z
  .object({ data: BankStatementLineSchema })
  .openapi('BankLineResponse');

// ==========================================
// 5. Cash-Flow Forecast, Saved Filter Presets & Cmd+K Search
// ==========================================

export const CashFlowForecastQuerySchema = z.object({
  months: z.coerce.number().int().min(1).max(12).default(6),
  currency: z.string().trim().min(2).max(12).optional(),
});

export const CashFlowMonthBucketSchema = z
  .object({
    month: z.string(),
    label: z.string(),
    installments_amount: z.string(),
    saas_renewals_amount: z.string(),
    payroll_amount: z.string(),
    commitments_amount: z.string(),
    total_projected_amount: z.string(),
  })
  .openapi('CashFlowMonthBucket');

export const CashFlowForecastResponseSchema = z
  .object({
    data: z.object({
      months: z.number().int().positive(),
      base_currency_code: z.string(),
      display_currency_code: z.string(),
      display_rate_to_base: z.string(),
      buckets: z.array(CashFlowMonthBucketSchema),
      totals: z.object({
        installments_amount: z.string(),
        saas_renewals_amount: z.string(),
        payroll_amount: z.string(),
        commitments_amount: z.string(),
        total_projected_amount: z.string(),
      }),
    }),
  })
  .openapi('CashFlowForecastResponse');

export const SavedFilterPresetSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    user_id: z.string().uuid(),
    page_key: z.string(),
    name: z.string(),
    query_params_json: z.record(z.string(), z.unknown()),
    is_shared: z.boolean(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('SavedFilterPreset');

export const CreateFilterPresetRequestSchema = z
  .object({
    page_key: z.string().trim().min(1).max(80),
    name: z.string().trim().min(1).max(120),
    query_params_json: z.record(z.string(), z.unknown()),
    is_shared: z.boolean().default(false),
  })
  .openapi('CreateFilterPresetRequest');

export const FilterPresetListQuerySchema = z.object({
  page_key: z.string().trim().min(1).max(80).optional(),
});

export const FilterPresetResponseSchema = z
  .object({ data: SavedFilterPresetSchema })
  .openapi('FilterPresetResponse');

export const FilterPresetListResponseSchema = z
  .object({ data: z.array(SavedFilterPresetSchema) })
  .openapi('FilterPresetListResponse');

export const DeleteFilterPresetResponseSchema = z
  .object({
    data: z.object({
      deleted: z.boolean(),
      id: z.string().uuid(),
    }),
  })
  .openapi('DeleteFilterPresetResponse');

export const GlobalSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(20).default(5),
});

export const SearchEntityTypeSchema = z.enum([
  'PaymentRequest',
  'Payee',
  'Employee',
  'Project',
  'HardwareAsset',
  'SaasSubscription',
]);

export const SearchResultItemSchema = z
  .object({
    id: z.string().uuid(),
    entity_type: SearchEntityTypeSchema,
    title: z.string(),
    subtitle: z.string().nullable(),
    code: z.string().nullable(),
    status: z.string(),
    deep_link: z.string(),
  })
  .openapi('SearchResultItem');

export const GlobalSearchResponseSchema = z
  .object({
    data: z.object({
      query: z.string(),
      total: z.number().int().nonnegative(),
      groups: z.object({
        payment_requests: z.array(SearchResultItemSchema),
        payees: z.array(SearchResultItemSchema),
        employees: z.array(SearchResultItemSchema),
        projects: z.array(SearchResultItemSchema),
        hardware_assets: z.array(SearchResultItemSchema),
        saas_subscriptions: z.array(SearchResultItemSchema),
      }),
      items: z.array(SearchResultItemSchema),
    }),
  })
  .openapi('GlobalSearchResponse');
