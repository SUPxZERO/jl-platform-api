import { CompanyRole, PaymentRequestStatus, Prisma } from '../generated/prisma/client.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import {
  formatMoney,
  formatRate,
  resolveCurrencySnapshot,
  validateManualTax,
} from '../lib/money.js';
import {
  buildPaginationMeta,
  type ListQueryInput,
  type PaginatedResult,
} from '../lib/pagination.js';
import { recordAuditLog } from './audit.service.js';
import {
  allocateNextSequence,
  resolveMatchingApprovalRuleSteps,
} from './admin-studio.service.js';
import { getBudgetLineAvailability } from './budget.service.js';
import { validateCustomFieldsForEntity } from './custom-fields.service.js';
import { sendBudgetOverrunAlert, sendPendingApprovalAlert } from './telegram.service.js';

export interface ApprovalStepDto {
  id: string;
  step_order: number;
  required_role: CompanyRole;
  approver_user_id: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SKIPPED';
  decision_note: string | null;
  decided_at: string | null;
}

export interface PaymentRequestDto {
  id: string;
  company_id: string;
  request_no: string;
  department_id: string;
  budget_line_id: string | null;
  request_type_id: string | null;
  payee_id: string | null;
  requester_user_id: string;
  title: string;
  description: string | null;
  status: PaymentRequestStatus;
  subtotal_amount: string;
  tax_amount: string;
  total_amount: string;
  tax_invoice_no: string | null;
  tax_note: string | null;
  currency_code: string;
  exchange_rate_to_base: string;
  base_currency_code: string;
  base_amount: string;
  over_budget_justification: string | null;
  emergency_override_by_user_id: string | null;
  emergency_override_reason: string | null;
  emergency_override_at: string | null;
  needed_by_date: string | null;
  submitted_at: string | null;
  approved_at: string | null;
  rejected_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  custom_fields: Prisma.JsonValue;
  approval_steps?: ApprovalStepDto[];
  created_at: string;
  updated_at: string;
}

function serializeRequest(
  row: {
    id: string;
    company_id: string;
    request_no: string;
    department_id: string;
    budget_line_id: string | null;
    request_type_id: string | null;
    payee_id: string | null;
    requester_user_id: string;
    title: string;
    description: string | null;
    status: PaymentRequestStatus;
    subtotal_amount: Prisma.Decimal;
    tax_amount: Prisma.Decimal;
    total_amount: Prisma.Decimal;
    tax_invoice_no: string | null;
    tax_note: string | null;
    currency_code: string;
    exchange_rate_to_base: Prisma.Decimal;
    base_currency_code: string;
    base_amount: Prisma.Decimal;
    over_budget_justification: string | null;
    emergency_override_by_user_id: string | null;
    emergency_override_reason: string | null;
    emergency_override_at: Date | null;
    needed_by_date: Date | null;
    submitted_at: Date | null;
    approved_at: Date | null;
    rejected_at: Date | null;
    cancelled_at: Date | null;
    cancel_reason: string | null;
    custom_fields: Prisma.JsonValue;
    created_at: Date;
    updated_at: Date;
  },
  steps?: Array<{
    id: string;
    step_order: number;
    required_role: CompanyRole;
    approver_user_id: string | null;
    status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SKIPPED';
    decision_note: string | null;
    decided_at: Date | null;
  }>,
): PaymentRequestDto {
  return {
    id: row.id,
    company_id: row.company_id,
    request_no: row.request_no,
    department_id: row.department_id,
    budget_line_id: row.budget_line_id,
    request_type_id: row.request_type_id,
    payee_id: row.payee_id,
    requester_user_id: row.requester_user_id,
    title: row.title,
    description: row.description,
    status: row.status,
    subtotal_amount: formatMoney(row.subtotal_amount),
    tax_amount: formatMoney(row.tax_amount),
    total_amount: formatMoney(row.total_amount),
    tax_invoice_no: row.tax_invoice_no,
    tax_note: row.tax_note,
    currency_code: row.currency_code,
    exchange_rate_to_base: formatRate(row.exchange_rate_to_base),
    base_currency_code: row.base_currency_code,
    base_amount: formatMoney(row.base_amount),
    over_budget_justification: row.over_budget_justification,
    emergency_override_by_user_id: row.emergency_override_by_user_id,
    emergency_override_reason: row.emergency_override_reason,
    emergency_override_at: row.emergency_override_at
      ? row.emergency_override_at.toISOString()
      : null,
    needed_by_date: row.needed_by_date ? row.needed_by_date.toISOString() : null,
    submitted_at: row.submitted_at ? row.submitted_at.toISOString() : null,
    approved_at: row.approved_at ? row.approved_at.toISOString() : null,
    rejected_at: row.rejected_at ? row.rejected_at.toISOString() : null,
    cancelled_at: row.cancelled_at ? row.cancelled_at.toISOString() : null,
    cancel_reason: row.cancel_reason,
    custom_fields: row.custom_fields,
    ...(steps
      ? {
          approval_steps: steps.map((s) => ({
            id: s.id,
            step_order: s.step_order,
            required_role: s.required_role,
            approver_user_id: s.approver_user_id,
            status: s.status,
            decision_note: s.decision_note,
            decided_at: s.decided_at ? s.decided_at.toISOString() : null,
          })),
        }
      : {}),
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REQUEST_SORT_FIELDS = new Set([
  'created_at',
  'request_no',
  'title',
  'status',
  'total_amount',
  'base_amount',
  'submitted_at',
]);

export async function listPaymentRequests(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<PaymentRequestDto>> {
  const ctx = requireTenantContext();
  const sortBy = REQUEST_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'created_at';
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    let deptId: string | undefined;
    if (query.dept && query.dept.toLowerCase() !== 'all') {
      if (UUID_REGEX.test(query.dept)) {
        deptId = query.dept;
      } else {
        const d = await tx.department.findFirst({
          where: { company_id: ctx.companyId, code: query.dept },
          select: { id: true },
        });
        deptId = d?.id ?? '00000000-0000-0000-0000-000000000000';
      }
    }

    const baseWhere: Prisma.PaymentRequestWhereInput = {
      company_id: ctx.companyId,
      ...(deptId ? { department_id: deptId } : {}),
      ...(query.currency ? { currency_code: query.currency.toUpperCase() } : {}),
      ...(query.q
        ? {
            OR: [
              { request_no: { contains: query.q, mode: 'insensitive' } },
              { title: { contains: query.q, mode: 'insensitive' } },
              { description: { contains: query.q, mode: 'insensitive' } },
              { tax_invoice_no: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const statusParam = (query.status ?? (query.tab && query.tab !== 'all' ? query.tab : undefined))?.toUpperCase();
    const validStatuses = new Set<PaymentRequestStatus>([
      'DRAFT',
      'PENDING_APPROVAL',
      'APPROVED',
      'REJECTED',
      'CANCELLED',
      'COMMITTED',
      'PAID',
    ]);
    const statusFilter =
      statusParam && validStatuses.has(statusParam as PaymentRequestStatus)
        ? (statusParam as PaymentRequestStatus)
        : undefined;

    const filteredWhere: Prisma.PaymentRequestWhereInput = {
      ...baseWhere,
      ...(statusFilter ? { status: statusFilter } : {}),
    };

    const [
      total,
      rows,
      draftCount,
      pendingCount,
      approvedCount,
      committedCount,
      paidCount,
      rejectedCount,
      cancelledCount,
      approvedSum,
      pendingSum,
    ] = await Promise.all([
      tx.paymentRequest.count({ where: filteredWhere }),
      tx.paymentRequest.findMany({
        where: filteredWhere,
        orderBy: { [sortBy]: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.paymentRequest.count({ where: { ...baseWhere, status: 'DRAFT' } }),
      tx.paymentRequest.count({ where: { ...baseWhere, status: 'PENDING_APPROVAL' } }),
      tx.paymentRequest.count({ where: { ...baseWhere, status: 'APPROVED' } }),
      tx.paymentRequest.count({ where: { ...baseWhere, status: 'COMMITTED' } }),
      tx.paymentRequest.count({ where: { ...baseWhere, status: 'PAID' } }),
      tx.paymentRequest.count({ where: { ...baseWhere, status: 'REJECTED' } }),
      tx.paymentRequest.count({ where: { ...baseWhere, status: 'CANCELLED' } }),
      tx.paymentRequest.aggregate({
        where: { ...baseWhere, status: { in: ['APPROVED', 'COMMITTED', 'PAID'] } },
        _sum: { base_amount: true },
      }),
      tx.paymentRequest.aggregate({
        where: { ...baseWhere, status: 'PENDING_APPROVAL' },
        _sum: { base_amount: true },
      }),
    ]);

    const allCount =
      draftCount +
      pendingCount +
      approvedCount +
      committedCount +
      paidCount +
      rejectedCount +
      cancelledCount;

    return {
      data: rows.map((r) => serializeRequest(r)),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: allCount,
          DRAFT: draftCount,
          PENDING_APPROVAL: pendingCount,
          APPROVED: approvedCount,
          COMMITTED: committedCount,
          PAID: paidCount,
          REJECTED: rejectedCount,
          CANCELLED: cancelledCount,
        },
        aggregates: {
          totalApprovedBase: formatMoney(approvedSum._sum.base_amount ?? new Prisma.Decimal(0)),
          totalPendingBase: formatMoney(pendingSum._sum.base_amount ?? new Prisma.Decimal(0)),
        },
      }),
    };
  });
}

export async function getPaymentRequestById(
  basePrisma: BasePrismaClient,
  requestId: string,
): Promise<PaymentRequestDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const req = await tx.paymentRequest.findFirst({
      where: { id: requestId, company_id: ctx.companyId },
      include: {
        approval_steps: {
          orderBy: { step_order: 'asc' },
        },
      },
    });
    if (!req) {
      throw new AppError('NOT_FOUND', 'Payment request not found');
    }
    return serializeRequest(req, req.approval_steps);
  });
}

export async function createPaymentRequest(
  basePrisma: BasePrismaClient,
  input: {
    department_id: string;
    budget_line_id?: string | null;
    request_type_id?: string | null;
    payee_id?: string | null;
    title: string;
    description?: string | null;
    subtotal_amount: string;
    tax_amount?: string;
    total_amount?: string;
    tax_invoice_no?: string | null;
    tax_note?: string | null;
    currency_code?: string;
    over_budget_justification?: string | null;
    needed_by_date?: string | null;
    custom_fields?: Record<string, unknown>;
  },
): Promise<PaymentRequestDto> {
  const ctx = requireTenantContext();

  const amounts = validateManualTax({
    subtotal: input.subtotal_amount,
    tax: input.tax_amount,
    total: input.total_amount,
  });

  return runWithTenantDb(basePrisma, async (tx) => {
    const dept = await tx.department.findFirst({
      where: { id: input.department_id, company_id: ctx.companyId },
    });
    if (!dept) {
      throw new AppError('NOT_FOUND', 'Department not found');
    }

    if (input.budget_line_id) {
      const line = await tx.budgetLine.findFirst({
        where: { id: input.budget_line_id, company_id: ctx.companyId },
      });
      if (!line) {
        throw new AppError('NOT_FOUND', 'Budget line not found');
      }
    }

    if (input.request_type_id) {
      const rt = await tx.requestType.findFirst({
        where: { id: input.request_type_id, company_id: ctx.companyId, is_active: true },
      });
      if (!rt) {
        throw new AppError('NOT_FOUND', 'Active request type not found');
      }
    }

    if (input.payee_id) {
      const payee = await tx.payee.findFirst({
        where: { id: input.payee_id, company_id: ctx.companyId },
      });
      if (!payee) {
        throw new AppError('NOT_FOUND', 'Payee not found');
      }
    }

    const validatedCustomFields = await validateCustomFieldsForEntity(
      tx,
      ctx.companyId,
      'PAYMENT_REQUEST',
      input.custom_fields,
    );

    const baseCurr = await tx.currency.findFirst({
      where: { company_id: ctx.companyId, is_base: true },
    });
    const currCode = (input.currency_code ?? baseCurr?.code ?? 'USD').toUpperCase();
    const snapshot = await resolveCurrencySnapshot(tx, ctx.companyId, currCode, amounts.total);

    const existingCount = await tx.paymentRequest.count({ where: { company_id: ctx.companyId } });
    const requestNo = await allocateNextSequence(
      tx,
      ctx.companyId,
      'PAYMENT_REQUEST',
      'REQ',
      existingCount,
    );

    const created = await tx.paymentRequest.create({
      data: {
        company_id: ctx.companyId,
        request_no: requestNo,
        department_id: input.department_id,
        budget_line_id: input.budget_line_id ?? null,
        request_type_id: input.request_type_id ?? null,
        payee_id: input.payee_id ?? null,
        requester_user_id: ctx.userId,
        title: input.title,
        description: input.description ?? null,
        status: 'DRAFT',
        subtotal_amount: amounts.subtotal,
        tax_amount: amounts.tax,
        total_amount: amounts.total,
        tax_invoice_no: input.tax_invoice_no ?? null,
        tax_note: input.tax_note ?? null,
        currency_code: snapshot.currencyCode,
        exchange_rate_to_base: snapshot.exchangeRateToBase,
        base_currency_code: snapshot.baseCurrencyCode,
        base_amount: snapshot.baseAmount,
        over_budget_justification: input.over_budget_justification ?? null,
        needed_by_date: input.needed_by_date ? new Date(input.needed_by_date) : null,
        custom_fields: validatedCustomFields as Prisma.InputJsonValue,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'PaymentRequest',
      entityId: created.id,
      action: 'payment_request.create',
      afterJson: {
        request_no: created.request_no,
        currency_code: created.currency_code,
        exchange_rate_to_base: formatRate(created.exchange_rate_to_base),
        base_currency_code: created.base_currency_code,
        base_amount: formatMoney(created.base_amount),
        total_amount: formatMoney(created.total_amount),
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeRequest(created);
  });
}

function parseApprovalFlow(
  flowJson: Prisma.JsonValue | null | undefined,
  baseAmount: Prisma.Decimal,
): Array<{ step_order: number; required_role: CompanyRole }> {
  if (Array.isArray(flowJson) && flowJson.length > 0) {
    const parsed: Array<{ step_order: number; required_role: CompanyRole }> = [];
    for (const item of flowJson) {
      if (
        typeof item === 'object' &&
        item !== null &&
        'step_order' in item &&
        'required_role' in item &&
        typeof item.step_order === 'number' &&
        typeof item.required_role === 'string'
      ) {
        parsed.push({
          step_order: item.step_order,
          required_role: item.required_role as CompanyRole,
        });
      }
    }
    if (parsed.length > 0) {
      return parsed.sort((a, b) => a.step_order - b.step_order);
    }
  }

  if (baseAmount.gt(new Prisma.Decimal('1000.0000'))) {
    return [
      { step_order: 1, required_role: 'DEPARTMENT_LEAD' },
      { step_order: 2, required_role: 'COMPANY_OWNER' },
    ];
  }
  return [{ step_order: 1, required_role: 'DEPARTMENT_LEAD' }];
}

export async function submitPaymentRequest(
  basePrisma: BasePrismaClient,
  requestId: string,
  input?: {
    over_budget_justification?: string | null;
  },
): Promise<PaymentRequestDto> {
  const ctx = requireTenantContext();

  const submitResult = await runWithTenantDb(basePrisma, async (tx) => {
    const req = await tx.paymentRequest.findFirst({
      where: { id: requestId, company_id: ctx.companyId },
      include: {
        department: { select: { name: true } },
        company: { select: { name: true } },
        request_type: true,
      },
    });
    if (!req) {
      throw new AppError('NOT_FOUND', 'Payment request not found');
    }
    if (req.status !== 'DRAFT' && req.status !== 'REJECTED') {
      throw new AppError(
        'INVALID_TRANSITION',
        `Cannot submit request in status '${req.status}'`,
      );
    }

    // 1. Required-document enforcement
    if (req.request_type) {
      const reqDocTypes = Array.isArray(req.request_type.required_doc_types)
        ? (req.request_type.required_doc_types as string[])
        : [];
      if (req.request_type.requires_attachment || reqDocTypes.length > 0) {
        const uploadedDocs = await tx.documentAttachment.findMany({
          where: {
            company_id: ctx.companyId,
            entity_type: 'PaymentRequest',
            entity_id: req.id,
            status: 'UPLOADED',
          },
          select: { doc_type: true },
        });
        if (uploadedDocs.length === 0) {
          throw new AppError(
            'VALIDATION_ERROR',
            'Required supporting document attachment must be uploaded before submission',
            { required_doc_types: reqDocTypes },
          );
        }
        const uploadedTypes = new Set(uploadedDocs.map((d) => d.doc_type.toUpperCase()));
        const missingTypes = reqDocTypes.filter((t) => !uploadedTypes.has(t.toUpperCase()));
        if (missingTypes.length > 0) {
          throw new AppError(
            'VALIDATION_ERROR',
            `Missing required document types: ${missingTypes.join(', ')}`,
            { missing_doc_types: missingTypes },
          );
        }
      }
    }

    // 2. Budget Guardrails enforcement
    let justification =
      input?.over_budget_justification !== undefined
        ? input.over_budget_justification
        : req.over_budget_justification;
    let overBudgetWarning: {
      budgetLineName: string;
      availableBase: string;
      mode: 'SOFT_WARNING' | 'HARD_BLOCK';
    } | null = null;

    if (req.budget_line_id) {
      const { line, metrics } = await getBudgetLineAvailability(tx, ctx.companyId, req.budget_line_id);
      if (req.base_amount.gt(metrics.availableBase)) {
        const mode = line.effective_guardrail_mode;
        if (mode === 'SOFT_WARNING') {
          if (!justification || justification.trim().length === 0) {
            throw new AppError(
              'VALIDATION_ERROR',
              'over_budget_justification is required when exceeding available budget under SOFT_WARNING guardrail',
              {
                availableBase: formatMoney(metrics.availableBase),
                requestedBase: formatMoney(req.base_amount),
                overrunBase: formatMoney(req.base_amount.minus(metrics.availableBase)),
              },
            );
          }
          justification = justification.trim();
          overBudgetWarning = {
            budgetLineName: line.name,
            availableBase: formatMoney(metrics.availableBase),
            mode,
          };
        } else if (mode === 'HARD_BLOCK') {
          if (!req.emergency_override_at) {
            throw new AppError(
              'BUDGET_HARD_BLOCK',
              'Requested amount exceeds available budget under HARD_BLOCK guardrail',
              {
                budgetLineId: line.id,
                availableBase: formatMoney(metrics.availableBase),
                requestedBase: formatMoney(req.base_amount),
                overrunBase: formatMoney(req.base_amount.minus(metrics.availableBase)),
              },
            );
          }
          overBudgetWarning = {
            budgetLineName: line.name,
            availableBase: formatMoney(metrics.availableBase),
            mode,
          };
        }
      }
    }

    // 3. Create approval steps (replace prior rejected steps if re-submitting)
    await tx.approvalStep.deleteMany({
      where: { payment_request_id: req.id, company_id: ctx.companyId },
    });

    const ruleSteps = await resolveMatchingApprovalRuleSteps(tx, {
      companyId: ctx.companyId,
      departmentId: req.department_id,
      requestTypeId: req.request_type_id,
      baseAmount: req.base_amount,
    });
    const stepDefs =
      ruleSteps ?? parseApprovalFlow(req.request_type?.approval_flow_json, req.base_amount);
    const createdSteps = [];
    for (const def of stepDefs) {
      const step = await tx.approvalStep.create({
        data: {
          company_id: ctx.companyId,
          payment_request_id: req.id,
          step_order: def.step_order,
          required_role: def.required_role,
          status: 'PENDING',
        },
      });
      createdSteps.push(step);
    }

    const updated = await tx.paymentRequest.update({
      where: { id: req.id },
      data: {
        status: 'PENDING_APPROVAL',
        over_budget_justification: justification ?? null,
        submitted_at: new Date(),
        rejected_at: null,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'PaymentRequest',
      entityId: updated.id,
      action: 'payment_request.submit',
      beforeJson: { status: req.status },
      afterJson: {
        status: updated.status,
        over_budget_justification: updated.over_budget_justification,
        steps: createdSteps.map((s) => ({
          step_order: s.step_order,
          required_role: s.required_role,
        })),
      },
      ipAddress: ctx.ipAddress,
    });

    return {
      dto: serializeRequest(updated, createdSteps),
      companyName: req.company.name,
      departmentName: req.department.name,
      overBudgetWarning,
    };
  });

  // Fire Telegram notifications outside DB transaction (safe no-op if unconfigured)
  if (submitResult.overBudgetWarning) {
    await sendBudgetOverrunAlert({
      companyName: submitResult.companyName,
      requestId: submitResult.dto.id,
      requestNo: submitResult.dto.request_no,
      budgetLineName: submitResult.overBudgetWarning.budgetLineName,
      requestedBase: submitResult.dto.base_amount,
      availableBase: submitResult.overBudgetWarning.availableBase,
      baseCurrencyCode: submitResult.dto.base_currency_code,
      mode: submitResult.overBudgetWarning.mode,
    });
  }

  await sendPendingApprovalAlert({
    companyName: submitResult.companyName,
    requestId: submitResult.dto.id,
    requestNo: submitResult.dto.request_no,
    title: submitResult.dto.title,
    totalAmount: submitResult.dto.total_amount,
    currencyCode: submitResult.dto.currency_code,
    departmentName: submitResult.departmentName,
    overBudget: submitResult.overBudgetWarning !== null,
  });

  return submitResult.dto;
}

export async function emergencyOverridePaymentRequest(
  basePrisma: BasePrismaClient,
  requestId: string,
  input: { reason: string },
): Promise<PaymentRequestDto> {
  const ctx = requireTenantContext();
  if (ctx.role !== 'COMPANY_OWNER' && ctx.role !== 'DEVELOPER_ADMIN') {
    throw new AppError(
      'FORBIDDEN',
      'Only Company Owner / Manager or Developer Admin can grant an emergency budget override',
    );
  }

  return runWithTenantDb(basePrisma, async (tx) => {
    const req = await tx.paymentRequest.findFirst({
      where: { id: requestId, company_id: ctx.companyId },
    });
    if (!req) {
      throw new AppError('NOT_FOUND', 'Payment request not found');
    }
    if (req.status === 'CANCELLED' || req.status === 'PAID') {
      throw new AppError('INVALID_TRANSITION', `Cannot override request in status '${req.status}'`);
    }

    const updated = await tx.paymentRequest.update({
      where: { id: req.id },
      data: {
        emergency_override_by_user_id: ctx.userId,
        emergency_override_reason: input.reason.trim(),
        emergency_override_at: new Date(),
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'PaymentRequest',
      entityId: updated.id,
      action: 'payment_request.emergency_override',
      beforeJson: {
        emergency_override_at: req.emergency_override_at?.toISOString() ?? null,
      },
      afterJson: {
        emergency_override_by_user_id: updated.emergency_override_by_user_id,
        emergency_override_reason: updated.emergency_override_reason,
        emergency_override_at: updated.emergency_override_at?.toISOString(),
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeRequest(updated);
  });
}

export async function approvePaymentRequestInTx(
  tx: Prisma.TransactionClient,
  actor: {
    companyId: string;
    userId: string;
    ipAddress: string | null;
    source?: string;
    extraAudit?: Record<string, unknown>;
  },
  requestId: string,
  input?: { note?: string | null },
): Promise<PaymentRequestDto> {
  const [req, member] = await Promise.all([
    tx.paymentRequest.findFirst({
      where: { id: requestId, company_id: actor.companyId },
      include: {
        approval_steps: { orderBy: { step_order: 'asc' } },
      },
    }),
    tx.companyMember.findFirst({
      where: { company_id: actor.companyId, user_id: actor.userId, is_active: true },
    }),
  ]);

  if (!req) {
    throw new AppError('NOT_FOUND', 'Payment request not found');
  }
  if (req.status !== 'PENDING_APPROVAL') {
    throw new AppError('INVALID_TRANSITION', `Cannot approve request in status '${req.status}'`);
  }
  if (!member) {
    throw new AppError('FORBIDDEN', 'Active company membership is required to approve');
  }

  // Server-enforced approval limit check
  if (member.approval_limit_base.lt(req.base_amount)) {
    throw new AppError(
      'FORBIDDEN',
      'Request amount exceeds your server-enforced approval limit',
      {
        approvalLimitBase: formatMoney(member.approval_limit_base),
        requestedBase: formatMoney(req.base_amount),
      },
    );
  }

  const nextPending = req.approval_steps.find((s) => s.status === 'PENDING');
  if (!nextPending) {
    throw new AppError('INVALID_TRANSITION', 'No pending approval step found');
  }

  const isSuperApprover = member.role === 'COMPANY_OWNER' || member.role === 'DEVELOPER_ADMIN';
  if (!isSuperApprover && member.role !== nextPending.required_role) {
    throw new AppError(
      'FORBIDDEN',
      `Step ${nextPending.step_order} requires role '${nextPending.required_role}'`,
    );
  }

  const now = new Date();
  await tx.approvalStep.update({
    where: { id: nextPending.id },
    data: {
      status: 'APPROVED',
      approver_user_id: actor.userId,
      decision_note: input?.note ?? null,
      decided_at: now,
    },
  });

  const remainingPending = req.approval_steps.filter(
    (s) => s.id !== nextPending.id && s.status === 'PENDING',
  );

  const isFullyApproved = remainingPending.length === 0;
  const updated = await tx.paymentRequest.update({
    where: { id: req.id },
    data: {
      ...(isFullyApproved ? { status: 'APPROVED', approved_at: now } : {}),
    },
    include: {
      approval_steps: { orderBy: { step_order: 'asc' } },
    },
  });

  await recordAuditLog(tx, {
    companyId: actor.companyId,
    actorUserId: actor.userId,
    entityType: 'PaymentRequest',
    entityId: updated.id,
    action: isFullyApproved ? 'payment_request.approve' : 'payment_request.approve_step',
    beforeJson: { status: req.status, step_order: nextPending.step_order },
    afterJson: {
      status: updated.status,
      step_order: nextPending.step_order,
      decision_note: input?.note ?? null,
      ...(actor.source ? { source: actor.source } : {}),
      ...(actor.extraAudit ?? {}),
    },
    ipAddress: actor.ipAddress,
  });

  return serializeRequest(updated, updated.approval_steps);
}

export async function approvePaymentRequest(
  basePrisma: BasePrismaClient,
  requestId: string,
  input?: { note?: string | null },
): Promise<PaymentRequestDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) =>
    approvePaymentRequestInTx(
      tx,
      {
        companyId: ctx.companyId,
        userId: ctx.userId,
        ipAddress: ctx.ipAddress,
      },
      requestId,
      input,
    ),
  );
}

export async function rejectPaymentRequestInTx(
  tx: Prisma.TransactionClient,
  actor: {
    companyId: string;
    userId: string;
    role: CompanyRole;
    ipAddress: string | null;
    source?: string;
    extraAudit?: Record<string, unknown>;
  },
  requestId: string,
  input: { note: string },
): Promise<PaymentRequestDto> {
  const req = await tx.paymentRequest.findFirst({
    where: { id: requestId, company_id: actor.companyId },
    include: { approval_steps: { orderBy: { step_order: 'asc' } } },
  });
  if (!req) {
    throw new AppError('NOT_FOUND', 'Payment request not found');
  }
  if (req.status !== 'PENDING_APPROVAL') {
    throw new AppError('INVALID_TRANSITION', `Cannot reject request in status '${req.status}'`);
  }
  if (actor.role === 'MEMBER') {
    throw new AppError('FORBIDDEN', 'Members cannot reject approval requests');
  }

  const now = new Date();
  const pendingStep = req.approval_steps.find((s) => s.status === 'PENDING');
  if (pendingStep) {
    await tx.approvalStep.update({
      where: { id: pendingStep.id },
      data: {
        status: 'REJECTED',
        approver_user_id: actor.userId,
        decision_note: input.note,
        decided_at: now,
      },
    });
  }

  const updated = await tx.paymentRequest.update({
    where: { id: req.id },
    data: {
      status: 'REJECTED',
      rejected_at: now,
    },
    include: { approval_steps: { orderBy: { step_order: 'asc' } } },
  });

  await recordAuditLog(tx, {
    companyId: actor.companyId,
    actorUserId: actor.userId,
    entityType: 'PaymentRequest',
    entityId: updated.id,
    action: 'payment_request.reject',
    beforeJson: { status: req.status },
    afterJson: {
      status: updated.status,
      note: input.note,
      ...(actor.source ? { source: actor.source } : {}),
      ...(actor.extraAudit ?? {}),
    },
    ipAddress: actor.ipAddress,
  });

  return serializeRequest(updated, updated.approval_steps);
}

export async function rejectPaymentRequest(
  basePrisma: BasePrismaClient,
  requestId: string,
  input: { note: string },
): Promise<PaymentRequestDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) =>
    rejectPaymentRequestInTx(
      tx,
      {
        companyId: ctx.companyId,
        userId: ctx.userId,
        role: ctx.role,
        ipAddress: ctx.ipAddress,
      },
      requestId,
      input,
    ),
  );
}

export async function cancelPaymentRequest(
  basePrisma: BasePrismaClient,
  requestId: string,
  input?: { reason?: string | null },
): Promise<PaymentRequestDto> {
  const ctx = requireTenantContext();

  return runWithTenantDb(basePrisma, async (tx) => {
    const req = await tx.paymentRequest.findFirst({
      where: { id: requestId, company_id: ctx.companyId },
    });
    if (!req) {
      throw new AppError('NOT_FOUND', 'Payment request not found');
    }
    if (req.status === 'CANCELLED' || req.status === 'PAID') {
      throw new AppError('INVALID_TRANSITION', `Cannot cancel request in status '${req.status}'`);
    }

    const activeCommitmentCount = await tx.commitment.count({
      where: {
        company_id: ctx.companyId,
        payment_request_id: req.id,
        status: { not: 'CANCELLED' },
      },
    });
    if (activeCommitmentCount > 0) {
      throw new AppError(
        'INVALID_TRANSITION',
        'Cancel linked active commitments before cancelling this payment request',
      );
    }

    const updated = await tx.paymentRequest.update({
      where: { id: req.id },
      data: {
        status: 'CANCELLED',
        cancelled_at: new Date(),
        cancel_reason: input?.reason ?? null,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'PaymentRequest',
      entityId: updated.id,
      action: 'payment_request.cancel',
      beforeJson: { status: req.status },
      afterJson: { status: updated.status, cancel_reason: updated.cancel_reason },
      ipAddress: ctx.ipAddress,
    });

    return serializeRequest(updated);
  });
}
