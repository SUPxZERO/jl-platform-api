import { z } from '@hono/zod-openapi';
import { createPaginatedEnvelopeSchema } from '../lib/pagination.js';
import {
  CompanyResponseSchema,
  CompanyRoleSchema,
  CompanySchema,
  CurrencySchema,
  DepartmentSchema,
  MembershipSummarySchema,
} from './api.schemas.js';
import { PaymentRequestSchema } from './m1.schemas.js';

const DecimalAmountString = z
  .string()
  .regex(/^\d+(\.\d{1,4})?$/, 'Must be a non-negative decimal with up to 4 decimal places');

const WeightDecimalString = z
  .string()
  .regex(/^\d+(\.\d{1,4})?$/, 'Must be a non-negative weight with up to 4 decimal places');

const PercentDecimalString = z
  .string()
  .regex(/^\d+(\.\d{1,2})?$/, 'Must be a percentage between 0 and 100')
  .refine((v) => Number(v) >= 0 && Number(v) <= 100, 'Percentage must be between 0 and 100');

const DateYmdOrIsoSchema = z
  .string()
  .trim()
  .refine((v) => !Number.isNaN(Date.parse(v)), 'Invalid date or ISO datetime');

// ==========================================
// 1. IT Department: SaaS, Domains/SSL, Hardware, Tickets & Alerts
// ==========================================

export const BillingCycleSchema = z.enum(['MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM']);
export const SaasSubscriptionStatusSchema = z.enum(['ACTIVE', 'PAUSED', 'CANCELLED', 'EXPIRED']);

export const SaasSubscriptionSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    department_id: z.string().uuid().nullable(),
    name: z.string(),
    vendor: z.string(),
    billing_cycle: BillingCycleSchema,
    seat_count: z.number().int().positive(),
    cost: z.string(),
    currency_code: z.string(),
    exchange_rate_to_base: z.string(),
    base_currency_code: z.string(),
    base_cost: z.string(),
    renewal_date: z.string(),
    auto_renew: z.boolean(),
    status: SaasSubscriptionStatusSchema,
    notes: z.string().nullable(),
    custom_fields: z.unknown(),
    created_by_user_id: z.string().uuid().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('SaasSubscription');

export const CreateSaasSubscriptionRequestSchema = z
  .object({
    department_id: z.string().uuid().nullable().optional(),
    name: z.string().trim().min(1).max(200).optional(),
    vendor: z.string().trim().min(1).max(200),
    billing_cycle: BillingCycleSchema.default('MONTHLY'),
    seat_count: z.number().int().positive().default(1),
    cost: DecimalAmountString,
    currency_code: z.string().trim().min(2).max(12).optional(),
    renewal_date: DateYmdOrIsoSchema,
    auto_renew: z.boolean().default(true),
    status: SaasSubscriptionStatusSchema.default('ACTIVE'),
    notes: z.string().trim().max(1000).nullable().optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('CreateSaasSubscriptionRequest');

export const UpdateSaasSubscriptionRequestSchema = z
  .object({
    department_id: z.string().uuid().nullable().optional(),
    name: z.string().trim().min(1).max(200).optional(),
    vendor: z.string().trim().min(1).max(200).optional(),
    billing_cycle: BillingCycleSchema.optional(),
    seat_count: z.number().int().positive().optional(),
    cost: DecimalAmountString.optional(),
    currency_code: z.string().trim().min(2).max(12).optional(),
    renewal_date: DateYmdOrIsoSchema.optional(),
    auto_renew: z.boolean().optional(),
    status: SaasSubscriptionStatusSchema.optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('UpdateSaasSubscriptionRequest');

export const SaasSubscriptionResponseSchema = z
  .object({ data: SaasSubscriptionSchema })
  .openapi('SaasSubscriptionResponse');

export const PaginatedSaasSubscriptionsSchema = createPaginatedEnvelopeSchema(
  SaasSubscriptionSchema,
  'PaginatedSaasSubscriptions',
);

export const DomainSslStatusSchema = z.enum([
  'ACTIVE',
  'EXPIRING_SOON',
  'EXPIRED',
  'TRANSFERRED',
  'CANCELLED',
]);

export const DomainSslAssetSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    department_id: z.string().uuid().nullable(),
    domain_name: z.string(),
    registrar: z.string(),
    ssl_expiry_date: z.string().nullable(),
    domain_expiry_date: z.string(),
    auto_renew: z.boolean(),
    cost: z.string(),
    currency_code: z.string(),
    exchange_rate_to_base: z.string(),
    base_currency_code: z.string(),
    base_cost: z.string(),
    status: DomainSslStatusSchema,
    notes: z.string().nullable(),
    custom_fields: z.unknown(),
    created_by_user_id: z.string().uuid().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('DomainSslAsset');

export const CreateDomainSslAssetRequestSchema = z
  .object({
    department_id: z.string().uuid().nullable().optional(),
    domain_name: z.string().trim().min(3).max(255),
    registrar: z.string().trim().min(1).max(160),
    ssl_expiry_date: DateYmdOrIsoSchema.nullable().optional(),
    domain_expiry_date: DateYmdOrIsoSchema,
    auto_renew: z.boolean().default(true),
    cost: DecimalAmountString.default('0.0000'),
    currency_code: z.string().trim().min(2).max(12).optional(),
    status: DomainSslStatusSchema.default('ACTIVE'),
    notes: z.string().trim().max(1000).nullable().optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('CreateDomainSslAssetRequest');

export const UpdateDomainSslAssetRequestSchema = z
  .object({
    department_id: z.string().uuid().nullable().optional(),
    registrar: z.string().trim().min(1).max(160).optional(),
    ssl_expiry_date: DateYmdOrIsoSchema.nullable().optional(),
    domain_expiry_date: DateYmdOrIsoSchema.optional(),
    auto_renew: z.boolean().optional(),
    cost: DecimalAmountString.optional(),
    currency_code: z.string().trim().min(2).max(12).optional(),
    status: DomainSslStatusSchema.optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('UpdateDomainSslAssetRequest');

export const DomainSslAssetResponseSchema = z
  .object({ data: DomainSslAssetSchema })
  .openapi('DomainSslAssetResponse');

export const PaginatedDomainSslAssetsSchema = createPaginatedEnvelopeSchema(
  DomainSslAssetSchema,
  'PaginatedDomainSslAssets',
);

export const HardwareAssetStatusSchema = z.enum([
  'IN_STOCK',
  'ASSIGNED',
  'MAINTENANCE',
  'RETIRED',
  'LOST',
]);

export const HardwareAssetSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    department_id: z.string().uuid().nullable(),
    asset_tag: z.string(),
    category: z.string(),
    model_name: z.string(),
    serial_number: z.string().nullable(),
    warranty_expiry: z.string().nullable(),
    purchase_cost: z.string().nullable(),
    currency_code: z.string(),
    purchase_commitment_id: z.string().uuid().nullable(),
    assigned_employee_id: z.string().uuid().nullable(),
    assigned_employee_name: z.string().nullable().optional(),
    status: HardwareAssetStatusSchema,
    notes: z.string().nullable(),
    custom_fields: z.unknown(),
    created_by_user_id: z.string().uuid().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('HardwareAsset');

export const CreateHardwareAssetRequestSchema = z
  .object({
    department_id: z.string().uuid().nullable().optional(),
    asset_tag: z.string().trim().min(1).max(64),
    category: z.string().trim().min(1).max(64),
    model_name: z.string().trim().min(1).max(200),
    serial_number: z.string().trim().max(120).nullable().optional(),
    warranty_expiry: DateYmdOrIsoSchema.nullable().optional(),
    purchase_cost: DecimalAmountString.nullable().optional(),
    currency_code: z.string().trim().min(2).max(12).optional(),
    purchase_commitment_id: z.string().uuid().nullable().optional(),
    assigned_employee_id: z.string().uuid().nullable().optional(),
    status: HardwareAssetStatusSchema.optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('CreateHardwareAssetRequest');

export const UpdateHardwareAssetRequestSchema = z
  .object({
    department_id: z.string().uuid().nullable().optional(),
    category: z.string().trim().min(1).max(64).optional(),
    model_name: z.string().trim().min(1).max(200).optional(),
    serial_number: z.string().trim().max(120).nullable().optional(),
    warranty_expiry: DateYmdOrIsoSchema.nullable().optional(),
    purchase_cost: DecimalAmountString.nullable().optional(),
    currency_code: z.string().trim().min(2).max(12).optional(),
    purchase_commitment_id: z.string().uuid().nullable().optional(),
    assigned_employee_id: z.string().uuid().nullable().optional(),
    status: HardwareAssetStatusSchema.optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('UpdateHardwareAssetRequest');

export const HardwareAssetResponseSchema = z
  .object({ data: HardwareAssetSchema })
  .openapi('HardwareAssetResponse');

export const PaginatedHardwareAssetsSchema = createPaginatedEnvelopeSchema(
  HardwareAssetSchema,
  'PaginatedHardwareAssets',
);

export const ItRequestKindSchema = z.enum(['PURCHASE', 'SUPPORT']);
export const ItTicketPrioritySchema = z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']);
export const ItTicketStatusSchema = z.enum([
  'OPEN',
  'IN_PROGRESS',
  'PENDING_FINANCE',
  'RESOLVED',
  'CLOSED',
  'CANCELLED',
]);

export const ItTicketRequestSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    ticket_no: z.string(),
    department_id: z.string().uuid().nullable(),
    requester_user_id: z.string().uuid(),
    assigned_to_user_id: z.string().uuid().nullable(),
    title: z.string(),
    description: z.string().nullable(),
    request_kind: ItRequestKindSchema,
    priority: ItTicketPrioritySchema,
    estimated_cost: z.string().nullable(),
    currency_code: z.string(),
    budget_line_id: z.string().uuid().nullable(),
    linked_payment_request_id: z.string().uuid().nullable(),
    status: ItTicketStatusSchema,
    resolved_at: z.string().nullable(),
    custom_fields: z.unknown(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('ItTicketRequest');

export const CreateItTicketRequestSchema = z
  .object({
    department_id: z.string().uuid().nullable().optional(),
    assigned_to_user_id: z.string().uuid().nullable().optional(),
    title: z.string().trim().min(1).max(240),
    description: z.string().trim().max(2000).nullable().optional(),
    request_kind: ItRequestKindSchema,
    priority: ItTicketPrioritySchema.default('MEDIUM'),
    estimated_cost: DecimalAmountString.nullable().optional(),
    currency_code: z.string().trim().min(2).max(12).optional(),
    budget_line_id: z.string().uuid().nullable().optional(),
    route_to_finance: z.boolean().default(false),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('CreateItTicketRequest');

export const UpdateItTicketRequestSchema = z
  .object({
    assigned_to_user_id: z.string().uuid().nullable().optional(),
    title: z.string().trim().min(1).max(240).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    priority: ItTicketPrioritySchema.optional(),
    estimated_cost: DecimalAmountString.nullable().optional(),
    budget_line_id: z.string().uuid().nullable().optional(),
    status: ItTicketStatusSchema.optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('UpdateItTicketRequest');

export const RouteItTicketToFinanceRequestSchema = z
  .object({
    budget_line_id: z.string().uuid().nullable().optional(),
    department_id: z.string().uuid().optional(),
    estimated_cost: DecimalAmountString.optional(),
    currency_code: z.string().trim().min(2).max(12).optional(),
  })
  .openapi('RouteItTicketToFinanceRequest');

export const ItTicketRequestResponseSchema = z
  .object({ data: ItTicketRequestSchema })
  .openapi('ItTicketRequestResponse');

export const PaginatedItTicketRequestsSchema = createPaginatedEnvelopeSchema(
  ItTicketRequestSchema,
  'PaginatedItTicketRequests',
);

export const InAppNotificationSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    user_id: z.string().uuid().nullable(),
    category: z.string(),
    entity_type: z.string(),
    entity_id: z.string(),
    alert_threshold_days: z.number().int().nullable(),
    dedupe_key: z.string(),
    title: z.string(),
    message: z.string(),
    severity: z.string(),
    deep_link: z.string().nullable(),
    is_read: z.boolean(),
    telegram_sent: z.boolean(),
    created_at: z.string(),
  })
  .openapi('InAppNotification');

export const PaginatedInAppNotificationsSchema = createPaginatedEnvelopeSchema(
  InAppNotificationSchema,
  'PaginatedInAppNotifications',
);

export const InAppNotificationResponseSchema = z
  .object({ data: InAppNotificationSchema })
  .openapi('InAppNotificationResponse');

export const CheckRenewalsRequestSchema = z
  .object({
    reference_date: DateYmdOrIsoSchema.optional(),
  })
  .openapi('CheckRenewalsRequest');

export const CheckRenewalsResponseSchema = z
  .object({
    data: z.object({
      reference_date: z.string(),
      checked_subscriptions: z.number().int().nonnegative(),
      checked_domains: z.number().int().nonnegative(),
      dispatched_count: z.number().int().nonnegative(),
      skipped_duplicates: z.number().int().nonnegative(),
      telegram_sent_count: z.number().int().nonnegative(),
      alerts: z.array(InAppNotificationSchema),
    }),
  })
  .openapi('CheckRenewalsResponse');

// ==========================================
// 2. Projects, WBS Weighted Progress, Gantt & Kanban
// ==========================================

export const ProjectStatusSchema = z.enum([
  'PLANNING',
  'ACTIVE',
  'ON_HOLD',
  'COMPLETED',
  'CANCELLED',
]);
export const ProjectActivityStatusSchema = z.enum(['TODO', 'IN_PROGRESS', 'BLOCKED', 'DONE']);
export const RiskLevelSchema = z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
export const RiskStatusSchema = z.enum(['OPEN', 'MITIGATING', 'CLOSED']);

export const ProjectActivitySchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    project_id: z.string().uuid(),
    phase_id: z.string().uuid(),
    name: z.string(),
    description: z.string().nullable(),
    weight: z.string(),
    percent_complete: z.string(),
    baseline_start: z.string().nullable(),
    baseline_end: z.string().nullable(),
    actual_start: z.string().nullable(),
    actual_end: z.string().nullable(),
    status: ProjectActivityStatusSchema,
    sort_order: z.number().int(),
    assignee_user_id: z.string().uuid().nullable(),
    custom_fields: z.unknown(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('ProjectActivity');

export const ProjectPhaseSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    project_id: z.string().uuid(),
    name: z.string(),
    sort_order: z.number().int(),
    weight: z.string(),
    weighted_progress: z.string().optional(),
    activities: z.array(ProjectActivitySchema).optional(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('ProjectPhase');

export const RiskItemSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    project_id: z.string().uuid(),
    title: z.string(),
    description: z.string().nullable(),
    likelihood: RiskLevelSchema,
    impact: RiskLevelSchema,
    mitigation_plan: z.string().nullable(),
    owner_user_id: z.string().uuid().nullable(),
    due_date: z.string().nullable(),
    status: RiskStatusSchema,
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('RiskItem');

export const ProjectSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    project_no: z.string(),
    department_id: z.string().uuid(),
    department_name: z.string().optional(),
    budget_id: z.string().uuid().nullable(),
    name: z.string(),
    description: z.string().nullable(),
    status: ProjectStatusSchema,
    start_date: z.string().nullable(),
    target_end_date: z.string().nullable(),
    actual_end_date: z.string().nullable(),
    weighted_progress: z.string(),
    custom_fields: z.unknown(),
    created_by_user_id: z.string().uuid().nullable(),
    phases: z.array(ProjectPhaseSchema).optional(),
    risks: z.array(RiskItemSchema).optional(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('Project');

export const CreateProjectActivityInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(1000).nullable().optional(),
  weight: WeightDecimalString.default('1.0000'),
  percent_complete: PercentDecimalString.default('0.00'),
  baseline_start: DateYmdOrIsoSchema.nullable().optional(),
  baseline_end: DateYmdOrIsoSchema.nullable().optional(),
  actual_start: DateYmdOrIsoSchema.nullable().optional(),
  actual_end: DateYmdOrIsoSchema.nullable().optional(),
  status: ProjectActivityStatusSchema.default('TODO'),
  sort_order: z.number().int().default(0),
  assignee_user_id: z.string().uuid().nullable().optional(),
  custom_fields: z.record(z.string(), z.unknown()).optional(),
});

export const CreateProjectPhaseInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  sort_order: z.number().int().default(0),
  weight: WeightDecimalString.default('1.0000'),
  activities: z.array(CreateProjectActivityInputSchema).optional(),
});

export const CreateProjectRequestSchema = z
  .object({
    department_id: z.string().uuid(),
    budget_id: z.string().uuid().nullable().optional(),
    name: z.string().trim().min(1).max(240),
    description: z.string().trim().max(2000).nullable().optional(),
    status: ProjectStatusSchema.default('PLANNING'),
    start_date: DateYmdOrIsoSchema.nullable().optional(),
    target_end_date: DateYmdOrIsoSchema.nullable().optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
    phases: z.array(CreateProjectPhaseInputSchema).optional(),
  })
  .openapi('CreateProjectRequest');

export const UpdateProjectRequestSchema = z
  .object({
    department_id: z.string().uuid().optional(),
    budget_id: z.string().uuid().nullable().optional(),
    name: z.string().trim().min(1).max(240).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    status: ProjectStatusSchema.optional(),
    start_date: DateYmdOrIsoSchema.nullable().optional(),
    target_end_date: DateYmdOrIsoSchema.nullable().optional(),
    actual_end_date: DateYmdOrIsoSchema.nullable().optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('UpdateProjectRequest');

export const UpdateProjectPhaseRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    sort_order: z.number().int().optional(),
    weight: WeightDecimalString.optional(),
  })
  .openapi('UpdateProjectPhaseRequest');

export const CreateActivityForProjectRequestSchema = CreateProjectActivityInputSchema.extend({
  phase_id: z.string().uuid(),
}).openapi('CreateActivityForProjectRequest');

export const UpdateProjectActivityRequestSchema = z
  .object({
    phase_id: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    weight: WeightDecimalString.optional(),
    percent_complete: PercentDecimalString.optional(),
    baseline_start: DateYmdOrIsoSchema.nullable().optional(),
    baseline_end: DateYmdOrIsoSchema.nullable().optional(),
    actual_start: DateYmdOrIsoSchema.nullable().optional(),
    actual_end: DateYmdOrIsoSchema.nullable().optional(),
    status: ProjectActivityStatusSchema.optional(),
    sort_order: z.number().int().optional(),
    assignee_user_id: z.string().uuid().nullable().optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('UpdateProjectActivityRequest');

export const CreateRiskItemRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(240),
    description: z.string().trim().max(2000).nullable().optional(),
    likelihood: RiskLevelSchema.default('MEDIUM'),
    impact: RiskLevelSchema.default('MEDIUM'),
    mitigation_plan: z.string().trim().max(2000).nullable().optional(),
    owner_user_id: z.string().uuid().nullable().optional(),
    due_date: DateYmdOrIsoSchema.nullable().optional(),
    status: RiskStatusSchema.default('OPEN'),
  })
  .openapi('CreateRiskItemRequest');

export const UpdateRiskItemRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(240).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    likelihood: RiskLevelSchema.optional(),
    impact: RiskLevelSchema.optional(),
    mitigation_plan: z.string().trim().max(2000).nullable().optional(),
    owner_user_id: z.string().uuid().nullable().optional(),
    due_date: DateYmdOrIsoSchema.nullable().optional(),
    status: RiskStatusSchema.optional(),
  })
  .openapi('UpdateRiskItemRequest');

export const ProjectResponseSchema = z.object({ data: ProjectSchema }).openapi('ProjectResponse');
export const ProjectPhaseResponseSchema = z
  .object({ data: ProjectPhaseSchema })
  .openapi('ProjectPhaseResponse');
export const ProjectActivityResponseSchema = z
  .object({ data: ProjectActivitySchema })
  .openapi('ProjectActivityResponse');
export const RiskItemResponseSchema = z.object({ data: RiskItemSchema }).openapi('RiskItemResponse');

export const PaginatedProjectsSchema = createPaginatedEnvelopeSchema(
  ProjectSchema,
  'PaginatedProjects',
);
export const PaginatedRiskItemsSchema = createPaginatedEnvelopeSchema(
  RiskItemSchema,
  'PaginatedRiskItems',
);

export const GanttActivityItemSchema = z.object({
  id: z.string().uuid(),
  phase_id: z.string().uuid(),
  name: z.string(),
  weight: z.string(),
  percent_complete: z.string(),
  status: ProjectActivityStatusSchema,
  baseline_start: z.string().nullable(),
  baseline_end: z.string().nullable(),
  actual_start: z.string().nullable(),
  actual_end: z.string().nullable(),
  slippage_days: z.number().int(),
  is_delayed: z.boolean(),
  assignee_user_id: z.string().uuid().nullable(),
});

export const GanttPhaseItemSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  sort_order: z.number().int(),
  weight: z.string(),
  weighted_progress: z.string(),
  baseline_start: z.string().nullable(),
  baseline_end: z.string().nullable(),
  actual_start: z.string().nullable(),
  actual_end: z.string().nullable(),
  activities: z.array(GanttActivityItemSchema),
});

export const ProjectGanttResponseSchema = z
  .object({
    data: z.object({
      project: ProjectSchema,
      weighted_progress: z.string(),
      phases: z.array(GanttPhaseItemSchema),
      summary: z.object({
        total_phases: z.number().int().nonnegative(),
        total_activities: z.number().int().nonnegative(),
        completed_activities: z.number().int().nonnegative(),
        delayed_activities: z.number().int().nonnegative(),
      }),
    }),
  })
  .openapi('ProjectGanttResponse');

export const KanbanQuerySchema = z.object({
  project_id: z.string().uuid().optional(),
  dept: z.string().trim().min(1).max(64).optional(),
  q: z.string().trim().max(200).optional(),
  currency: z.string().trim().min(1).max(16).optional(),
  column: z.string().trim().min(1).max(64).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
});

export const ProjectKanbanColumnSchema = z.object({
  status: ProjectActivityStatusSchema,
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  totalPages: z.number().int().nonnegative(),
  items: z.array(
    ProjectActivitySchema.extend({
      project_no: z.string(),
      project_name: z.string(),
      phase_name: z.string(),
    }),
  ),
});

export const ProjectsKanbanResponseSchema = z
  .object({
    data: z.object({
      columns: z.array(ProjectKanbanColumnSchema),
    }),
  })
  .openapi('ProjectsKanbanResponse');

export const RequestKanbanColumnSchema = z.object({
  status: z.enum([
    'DRAFT',
    'PENDING_APPROVAL',
    'APPROVED',
    'COMMITTED',
    'PAID',
    'REJECTED',
  ]),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  totalPages: z.number().int().nonnegative(),
  totalBaseAmount: z.string(),
  items: z.array(PaymentRequestSchema),
});

export const RequestsKanbanResponseSchema = z
  .object({
    data: z.object({
      columns: z.array(RequestKanbanColumnSchema),
    }),
  })
  .openapi('RequestsKanbanResponse');

// ==========================================
// 3. Admin Configuration Studio & Company 2 Provisioning
// ==========================================

export const CustomFieldStatusSchema = z.enum(['DRAFT', 'PUBLISHED']);
export const CustomFieldTypeSchema = z.enum([
  'TEXT',
  'TEXTAREA',
  'NUMBER',
  'DECIMAL',
  'BOOLEAN',
  'DATE',
  'SELECT',
  'MULTI_SELECT',
  'EMAIL',
  'URL',
]);

export const CustomFieldDefinitionSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    entity_type: z.string(),
    field_key: z.string(),
    label: z.string(),
    field_type: z.string(),
    is_required: z.boolean(),
    options_json: z.unknown().nullable(),
    validation_rules_json: z.unknown().nullable(),
    sort_order: z.number().int(),
    version: z.number().int(),
    status: CustomFieldStatusSchema,
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('CustomFieldDefinition');

export const CreateCustomFieldDefinitionRequestSchema = z
  .object({
    entity_type: z.string().trim().min(1).max(64),
    field_key: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-z][a-z0-9_]*$/, 'field_key must be snake_case starting with lowercase letter'),
    label: z.string().trim().min(1).max(160),
    field_type: CustomFieldTypeSchema,
    is_required: z.boolean().default(false),
    options_json: z.unknown().nullable().optional(),
    validation_rules_json: z.record(z.string(), z.unknown()).nullable().optional(),
    sort_order: z.number().int().default(0),
    status: CustomFieldStatusSchema.default('DRAFT'),
  })
  .openapi('CreateCustomFieldDefinitionRequest');

export const UpdateCustomFieldDefinitionRequestSchema = z
  .object({
    label: z.string().trim().min(1).max(160).optional(),
    field_type: CustomFieldTypeSchema.optional(),
    is_required: z.boolean().optional(),
    options_json: z.unknown().nullable().optional(),
    validation_rules_json: z.record(z.string(), z.unknown()).nullable().optional(),
    sort_order: z.number().int().optional(),
    status: CustomFieldStatusSchema.optional(),
  })
  .openapi('UpdateCustomFieldDefinitionRequest');

export const ReorderCustomFieldsRequestSchema = z
  .object({
    entity_type: z.string().trim().min(1).max(64),
    ordered_ids: z.array(z.string().uuid()).min(1),
  })
  .openapi('ReorderCustomFieldsRequest');

export const CustomFieldDefinitionResponseSchema = z
  .object({ data: CustomFieldDefinitionSchema })
  .openapi('CustomFieldDefinitionResponse');

export const CustomFieldListResponseSchema = z
  .object({ data: z.array(CustomFieldDefinitionSchema) })
  .openapi('CustomFieldListResponse');

export const PaginatedCustomFieldDefinitionsSchema = createPaginatedEnvelopeSchema(
  CustomFieldDefinitionSchema,
  'PaginatedCustomFieldDefinitions',
);

export const ApprovalRuleStepSchema = z.object({
  step_order: z.number().int().positive(),
  required_role: CompanyRoleSchema,
});

export const ApprovalRuleSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    name: z.string(),
    department_id: z.string().uuid().nullable(),
    request_type_id: z.string().uuid().nullable(),
    min_amount_base: z.string(),
    max_amount_base: z.string().nullable(),
    steps_json: z.array(ApprovalRuleStepSchema),
    priority: z.number().int(),
    is_active: z.boolean(),
    version: z.number().int(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('ApprovalRule');

export const CreateApprovalRuleRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    department_id: z.string().uuid().nullable().optional(),
    request_type_id: z.string().uuid().nullable().optional(),
    min_amount_base: DecimalAmountString.default('0.0000'),
    max_amount_base: DecimalAmountString.nullable().optional(),
    steps_json: z.array(ApprovalRuleStepSchema).min(1),
    priority: z.number().int().default(0),
    is_active: z.boolean().default(true),
  })
  .openapi('CreateApprovalRuleRequest');

export const UpdateApprovalRuleRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    department_id: z.string().uuid().nullable().optional(),
    request_type_id: z.string().uuid().nullable().optional(),
    min_amount_base: DecimalAmountString.optional(),
    max_amount_base: DecimalAmountString.nullable().optional(),
    steps_json: z.array(ApprovalRuleStepSchema).min(1).optional(),
    priority: z.number().int().optional(),
    is_active: z.boolean().optional(),
  })
  .openapi('UpdateApprovalRuleRequest');

export const ApprovalRuleResponseSchema = z
  .object({ data: ApprovalRuleSchema })
  .openapi('ApprovalRuleResponse');

export const PaginatedApprovalRulesSchema = createPaginatedEnvelopeSchema(
  ApprovalRuleSchema,
  'PaginatedApprovalRules',
);

export const NumberingSequenceSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    entity_type: z.string(),
    prefix: z.string(),
    include_year: z.boolean(),
    current_seq: z.number().int().nonnegative(),
    padding: z.number().int().min(1).max(10),
    preview: z.string(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('NumberingSequence');

export const UpsertNumberingSequenceRequestSchema = z
  .object({
    entity_type: z.string().trim().min(1).max(64),
    prefix: z.string().trim().min(1).max(16),
    include_year: z.boolean().default(true),
    current_seq: z.number().int().min(0).optional(),
    padding: z.number().int().min(1).max(10).default(4),
  })
  .openapi('UpsertNumberingSequenceRequest');

export const NumberingSequenceResponseSchema = z
  .object({ data: NumberingSequenceSchema })
  .openapi('NumberingSequenceResponse');

export const PaginatedNumberingSequencesSchema = createPaginatedEnvelopeSchema(
  NumberingSequenceSchema,
  'PaginatedNumberingSequences',
);

export const RolePolicySchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    role: CompanyRoleSchema,
    display_name: z.string(),
    default_approval_limit_base: z.string(),
    max_approval_limit_base: z.string().nullable(),
    can_approve_over_budget: z.boolean(),
    can_manage_studio: z.boolean(),
    permissions_json: z.record(z.string(), z.unknown()),
    member_count: z.number().int().nonnegative().optional(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('RolePolicy');

export const UpdateRolePolicyRequestSchema = z
  .object({
    display_name: z.string().trim().min(1).max(120).optional(),
    default_approval_limit_base: DecimalAmountString.optional(),
    max_approval_limit_base: DecimalAmountString.nullable().optional(),
    can_approve_over_budget: z.boolean().optional(),
    can_manage_studio: z.boolean().optional(),
    permissions_json: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('UpdateRolePolicyRequest');

export const RolePolicyListResponseSchema = z
  .object({ data: z.array(RolePolicySchema) })
  .openapi('RolePolicyListResponse');

export const RolePolicyResponseSchema = z
  .object({ data: RolePolicySchema })
  .openapi('RolePolicyResponse');

export const BrandingPresignRequestSchema = z
  .object({
    file_name: z.string().trim().min(1).max(200),
    mime_type: z.string().trim().min(1).max(120),
    size_bytes: z.number().int().nonnegative().optional(),
  })
  .openapi('BrandingPresignRequest');

export const UpdateBrandingRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    legal_name: z.string().trim().min(1).max(240).optional(),
    logo_url: z.string().trim().max(1000).nullable().optional(),
    accent_color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, 'Accent color must be a 6-digit hex code')
      .optional(),
    fiscal_year_start_month: z.number().int().min(1).max(12).optional(),
  })
  .openapi('UpdateBrandingRequest');

export const BrandingResponseSchema = CompanyResponseSchema;

export const ProvisionCompanyRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    legal_name: z.string().trim().min(1).max(240),
    accent_color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, 'Accent color must be a 6-digit hex code')
      .default('#1E293B'),
    fiscal_year_start_month: z.number().int().min(1).max(12).default(1),
    khr_rate_to_base: z
      .string()
      .regex(/^\d+(\.\d{1,6})?$/, 'Invalid exchange rate')
      .default('4065.000000'),
    departments: z
      .array(
        z.object({
          code: z.string().trim().min(1).max(16),
          name: z.string().trim().min(1).max(120),
        }),
      )
      .optional(),
    owner_email: z.string().trim().email().optional(),
    owner_name: z.string().trim().min(1).max(160).optional(),
    owner_password: z.string().min(8).optional(),
  })
  .openapi('ProvisionCompanyRequest');

export const ProvisionCompanyResponseSchema = z
  .object({
    data: z.object({
      company: CompanySchema,
      departments: z.array(DepartmentSchema),
      currencies: z.array(CurrencySchema),
      numbering_sequences: z.array(NumberingSequenceSchema),
      role_policies: z.array(RolePolicySchema),
      owner_membership: MembershipSummarySchema,
    }),
  })
  .openapi('ProvisionCompanyResponse');

export const DeleteResultResponseSchema = z
  .object({
    data: z.object({
      deleted: z.literal(true),
      id: z.string().uuid(),
    }),
  })
  .openapi('DeleteResultResponse');
