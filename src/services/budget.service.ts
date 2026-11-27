import { Prisma } from '../generated/prisma/client.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import {
  formatMoney,
  formatRate,
  resolveCurrencySnapshot,
  toDecimal,
} from '../lib/money.js';
import {
  buildPaginationMeta,
  type ListQueryInput,
  type PaginatedResult,
} from '../lib/pagination.js';
import { recordAuditLog } from './audit.service.js';

export interface BudgetLineMetrics {
  approvedBase: Prisma.Decimal;
  committedBase: Prisma.Decimal;
  approvedNotCommittedBase: Prisma.Decimal;
  directPaidBase: Prisma.Decimal;
  committedPaidBase: Prisma.Decimal;
  paidBase: Prisma.Decimal;
  availableBase: Prisma.Decimal;
  remainingToPayBase: Prisma.Decimal;
}

export interface BudgetDto {
  id: string;
  company_id: string;
  department_id: string | null;
  fiscal_year: number;
  period_start: string;
  period_end: string;
  code: string;
  name: string;
  description: string | null;
  currency_code: string;
  status: 'DRAFT' | 'APPROVED' | 'CLOSED' | 'CANCELLED';
  guardrail_mode: 'SOFT_WARNING' | 'HARD_BLOCK';
  version: number;
  total_approved_amount: string;
  custom_fields: Prisma.JsonValue;
  created_at: string;
  updated_at: string;
}

export interface BudgetLineDto {
  id: string;
  company_id: string;
  budget_id: string;
  department_id: string | null;
  category_code: string;
  name: string;
  description: string | null;
  currency_code: string;
  exchange_rate_to_base: string;
  base_currency_code: string;
  approved_amount: string;
  approved_base_amount: string;
  guardrail_mode: 'SOFT_WARNING' | 'HARD_BLOCK' | null;
  effective_guardrail_mode: 'SOFT_WARNING' | 'HARD_BLOCK';
  committed_base: string;
  approved_not_committed_base: string;
  paid_base: string;
  available_base: string;
  remaining_to_pay_base: string;
  custom_fields: Prisma.JsonValue;
  created_at: string;
  updated_at: string;
}

export interface PlanItemDto {
  id: string;
  company_id: string;
  department_id: string;
  budget_line_id: string | null;
  title: string;
  description: string | null;
  planned_quarter: string | null;
  target_date: string | null;
  currency_code: string;
  estimated_amount: string;
  estimated_base_amount: string;
  status: 'PLANNED' | 'CONVERTED' | 'CANCELLED';
  converted_request_id: string | null;
  custom_fields: Prisma.JsonValue;
  created_at: string;
  updated_at: string;
}

export interface BudgetTransferDto {
  id: string;
  company_id: string;
  from_budget_line_id: string;
  to_budget_line_id: string;
  currency_code: string;
  amount: string;
  base_amount: string;
  reason: string;
  status: 'APPROVED' | 'CANCELLED';
  approved_by_user_id: string | null;
  created_at: string;
}

function serializeBudget(row: {
  id: string;
  company_id: string;
  department_id: string | null;
  fiscal_year: number;
  period_start: Date;
  period_end: Date;
  code: string;
  name: string;
  description: string | null;
  currency_code: string;
  status: 'DRAFT' | 'APPROVED' | 'CLOSED' | 'CANCELLED';
  guardrail_mode: 'SOFT_WARNING' | 'HARD_BLOCK';
  version: number;
  total_approved_amount: Prisma.Decimal;
  custom_fields: Prisma.JsonValue;
  created_at: Date;
  updated_at: Date;
}): BudgetDto {
  return {
    id: row.id,
    company_id: row.company_id,
    department_id: row.department_id,
    fiscal_year: row.fiscal_year,
    period_start: row.period_start.toISOString(),
    period_end: row.period_end.toISOString(),
    code: row.code,
    name: row.name,
    description: row.description,
    currency_code: row.currency_code,
    status: row.status,
    guardrail_mode: row.guardrail_mode,
    version: row.version,
    total_approved_amount: formatMoney(row.total_approved_amount),
    custom_fields: row.custom_fields,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function serializePlanItem(row: {
  id: string;
  company_id: string;
  department_id: string;
  budget_line_id: string | null;
  title: string;
  description: string | null;
  planned_quarter: string | null;
  target_date: Date | null;
  currency_code: string;
  estimated_amount: Prisma.Decimal;
  estimated_base_amount: Prisma.Decimal;
  status: 'PLANNED' | 'CONVERTED' | 'CANCELLED';
  converted_request_id: string | null;
  custom_fields: Prisma.JsonValue;
  created_at: Date;
  updated_at: Date;
}): PlanItemDto {
  return {
    id: row.id,
    company_id: row.company_id,
    department_id: row.department_id,
    budget_line_id: row.budget_line_id,
    title: row.title,
    description: row.description,
    planned_quarter: row.planned_quarter,
    target_date: row.target_date ? row.target_date.toISOString() : null,
    currency_code: row.currency_code,
    estimated_amount: formatMoney(row.estimated_amount),
    estimated_base_amount: formatMoney(row.estimated_base_amount),
    status: row.status,
    converted_request_id: row.converted_request_id,
    custom_fields: row.custom_fields,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function serializeTransfer(row: {
  id: string;
  company_id: string;
  from_budget_line_id: string;
  to_budget_line_id: string;
  currency_code: string;
  amount: Prisma.Decimal;
  base_amount: Prisma.Decimal;
  reason: string;
  status: 'APPROVED' | 'CANCELLED';
  approved_by_user_id: string | null;
  created_at: Date;
}): BudgetTransferDto {
  return {
    id: row.id,
    company_id: row.company_id,
    from_budget_line_id: row.from_budget_line_id,
    to_budget_line_id: row.to_budget_line_id,
    currency_code: row.currency_code,
    amount: formatMoney(row.amount),
    base_amount: formatMoney(row.base_amount),
    reason: row.reason,
    status: row.status,
    approved_by_user_id: row.approved_by_user_id,
    created_at: row.created_at.toISOString(),
  };
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function resolveDepartmentIdFilter(
  tx: Prisma.TransactionClient,
  companyId: string,
  dept?: string,
): Promise<string | undefined> {
  if (!dept || dept.toLowerCase() === 'all') {
    return undefined;
  }
  if (UUID_REGEX.test(dept)) {
    return dept;
  }
  const found = await tx.department.findFirst({
    where: { company_id: companyId, code: dept },
    select: { id: true },
  });
  return found?.id ?? '00000000-0000-0000-0000-000000000000';
}

/**
 * Status-aware budget math per BudgetLine (excluding CANCELLED commitments/requests and VOIDED payments):
 * - Available = Approved - Committed - ApprovedNotCommitted (- DirectPaidWithoutCommitment)
 * - RemainingToPay = Committed - CommittedPaid
 */
export async function computeBudgetLineMetricsMap(
  tx: Prisma.TransactionClient,
  companyId: string,
  lines: Array<{ id: string; approved_base_amount: Prisma.Decimal }>,
): Promise<Map<string, BudgetLineMetrics>> {
  const result = new Map<string, BudgetLineMetrics>();
  if (lines.length === 0) {
    return result;
  }

  const lineIds = lines.map((l) => l.id);

  const [commitments, approvedRequests, payments] = await Promise.all([
    tx.commitment.findMany({
      where: {
        company_id: companyId,
        budget_line_id: { in: lineIds },
        status: { not: 'CANCELLED' },
      },
      select: { budget_line_id: true, base_amount: true },
    }),
    tx.paymentRequest.findMany({
      where: {
        company_id: companyId,
        budget_line_id: { in: lineIds },
        status: 'APPROVED',
      },
      select: { budget_line_id: true, base_amount: true },
    }),
    tx.payment.findMany({
      where: {
        company_id: companyId,
        budget_line_id: { in: lineIds },
        status: 'POSTED',
      },
      select: {
        budget_line_id: true,
        commitment_id: true,
        payment_type: true,
        base_amount: true,
      },
    }),
  ]);

  const committedMap = new Map<string, Prisma.Decimal>();
  for (const c of commitments) {
    if (!c.budget_line_id) continue;
    const prev = committedMap.get(c.budget_line_id) ?? new Prisma.Decimal(0);
    committedMap.set(c.budget_line_id, prev.plus(c.base_amount));
  }

  const ancMap = new Map<string, Prisma.Decimal>();
  for (const r of approvedRequests) {
    if (!r.budget_line_id) continue;
    const prev = ancMap.get(r.budget_line_id) ?? new Prisma.Decimal(0);
    ancMap.set(r.budget_line_id, prev.plus(r.base_amount));
  }

  const committedPaidMap = new Map<string, Prisma.Decimal>();
  const directPaidMap = new Map<string, Prisma.Decimal>();
  for (const p of payments) {
    if (!p.budget_line_id) continue;
    const signed = p.payment_type === 'STANDARD' ? p.base_amount : p.base_amount.neg();
    if (p.commitment_id) {
      const prev = committedPaidMap.get(p.budget_line_id) ?? new Prisma.Decimal(0);
      committedPaidMap.set(p.budget_line_id, prev.plus(signed));
    } else {
      const prev = directPaidMap.get(p.budget_line_id) ?? new Prisma.Decimal(0);
      directPaidMap.set(p.budget_line_id, prev.plus(signed));
    }
  }

  for (const line of lines) {
    const approvedBase = line.approved_base_amount;
    const committedBase = committedMap.get(line.id) ?? new Prisma.Decimal(0);
    const approvedNotCommittedBase = ancMap.get(line.id) ?? new Prisma.Decimal(0);
    const committedPaidBase = committedPaidMap.get(line.id) ?? new Prisma.Decimal(0);
    const directPaidBase = directPaidMap.get(line.id) ?? new Prisma.Decimal(0);
    const paidBase = committedPaidBase.plus(directPaidBase);

    const availableBase = approvedBase
      .minus(committedBase)
      .minus(approvedNotCommittedBase)
      .minus(directPaidBase)
      .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);

    const remainingToPayBase = committedBase
      .minus(committedPaidBase)
      .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);

    result.set(line.id, {
      approvedBase,
      committedBase,
      approvedNotCommittedBase,
      directPaidBase,
      committedPaidBase,
      paidBase,
      availableBase,
      remainingToPayBase,
    });
  }

  return result;
}

export async function getBudgetLineAvailability(
  tx: Prisma.TransactionClient,
  companyId: string,
  budgetLineId: string,
): Promise<{
  line: {
    id: string;
    name: string;
    category_code: string;
    approved_base_amount: Prisma.Decimal;
    guardrail_mode: 'SOFT_WARNING' | 'HARD_BLOCK' | null;
    budget_guardrail_mode: 'SOFT_WARNING' | 'HARD_BLOCK';
    effective_guardrail_mode: 'SOFT_WARNING' | 'HARD_BLOCK';
  };
  metrics: BudgetLineMetrics;
}> {
  const row = await tx.budgetLine.findFirst({
    where: { id: budgetLineId, company_id: companyId },
    include: {
      budget: {
        select: { guardrail_mode: true },
      },
    },
  });
  if (!row) {
    throw new AppError('NOT_FOUND', 'Budget line not found');
  }
  const metricsMap = await computeBudgetLineMetricsMap(tx, companyId, [row]);
  const metrics = metricsMap.get(row.id)!;
  const effectiveMode = row.guardrail_mode ?? row.budget.guardrail_mode;

  return {
    line: {
      id: row.id,
      name: row.name,
      category_code: row.category_code,
      approved_base_amount: row.approved_base_amount,
      guardrail_mode: row.guardrail_mode,
      budget_guardrail_mode: row.budget.guardrail_mode,
      effective_guardrail_mode: effectiveMode,
    },
    metrics,
  };
}

function assertBudgetManageRole(role: string): void {
  if (
    role !== 'DEVELOPER_ADMIN' &&
    role !== 'COMPANY_OWNER' &&
    role !== 'FINANCE_OFFICER' &&
    role !== 'DEPARTMENT_LEAD'
  ) {
    throw new AppError('FORBIDDEN', 'Insufficient permissions to manage budgets');
  }
}

const BUDGET_SORT_FIELDS = new Set(['fiscal_year', 'code', 'name', 'status', 'created_at', 'total_approved_amount']);

export async function listBudgets(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<BudgetDto>> {
  const ctx = requireTenantContext();
  const sortBy = BUDGET_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'created_at';
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const deptId = await resolveDepartmentIdFilter(tx, ctx.companyId, query.dept);

    const baseWhere: Prisma.BudgetWhereInput = {
      company_id: ctx.companyId,
      ...(deptId ? { department_id: deptId } : {}),
      ...(query.currency ? { currency_code: query.currency.toUpperCase() } : {}),
      ...(query.q
        ? {
            OR: [
              { name: { contains: query.q, mode: 'insensitive' } },
              { code: { contains: query.q, mode: 'insensitive' } },
              { description: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const statusParam = (query.status ?? (query.tab && query.tab !== 'all' ? query.tab : undefined))?.toUpperCase();
    const validStatus =
      statusParam === 'DRAFT' ||
      statusParam === 'APPROVED' ||
      statusParam === 'CLOSED' ||
      statusParam === 'CANCELLED'
        ? statusParam
        : undefined;

    const filteredWhere: Prisma.BudgetWhereInput = {
      ...baseWhere,
      ...(validStatus ? { status: validStatus } : {}),
    };

    const [total, rows, draftCount, approvedCount, closedCount, cancelledCount, allLines] =
      await Promise.all([
        tx.budget.count({ where: filteredWhere }),
        tx.budget.findMany({
          where: filteredWhere,
          orderBy: { [sortBy]: sortDir },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        tx.budget.count({ where: { ...baseWhere, status: 'DRAFT' } }),
        tx.budget.count({ where: { ...baseWhere, status: 'APPROVED' } }),
        tx.budget.count({ where: { ...baseWhere, status: 'CLOSED' } }),
        tx.budget.count({ where: { ...baseWhere, status: 'CANCELLED' } }),
        tx.budgetLine.findMany({
          where: {
            company_id: ctx.companyId,
            budget: { status: { not: 'CANCELLED' }, ...(deptId ? { department_id: deptId } : {}) },
          },
          select: { id: true, approved_base_amount: true },
        }),
      ]);

    const metricsMap = await computeBudgetLineMetricsMap(tx, ctx.companyId, allLines);
    let totalApprovedBase = new Prisma.Decimal(0);
    let totalCommittedBase = new Prisma.Decimal(0);
    let totalAvailableBase = new Prisma.Decimal(0);
    let totalPaidBase = new Prisma.Decimal(0);
    for (const m of metricsMap.values()) {
      totalApprovedBase = totalApprovedBase.plus(m.approvedBase);
      totalCommittedBase = totalCommittedBase.plus(m.committedBase);
      totalAvailableBase = totalAvailableBase.plus(m.availableBase);
      totalPaidBase = totalPaidBase.plus(m.paidBase);
    }

    return {
      data: rows.map(serializeBudget),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: draftCount + approvedCount + closedCount + cancelledCount,
          DRAFT: draftCount,
          APPROVED: approvedCount,
          CLOSED: closedCount,
          CANCELLED: cancelledCount,
        },
        aggregates: {
          totalApprovedBase: formatMoney(totalApprovedBase),
          totalCommittedBase: formatMoney(totalCommittedBase),
          totalAvailableBase: formatMoney(totalAvailableBase),
          totalPaidBase: formatMoney(totalPaidBase),
        },
      }),
    };
  });
}

export async function createBudget(
  basePrisma: BasePrismaClient,
  input: {
    department_id?: string | null;
    fiscal_year: number;
    period_start: string;
    period_end: string;
    code: string;
    name: string;
    description?: string | null;
    currency_code?: string;
    status?: 'DRAFT' | 'APPROVED';
    guardrail_mode?: 'SOFT_WARNING' | 'HARD_BLOCK';
    custom_fields?: Record<string, unknown>;
    lines?: Array<{
      category_code: string;
      name: string;
      description?: string | null;
      department_id?: string | null;
      currency_code?: string;
      approved_amount: string;
      guardrail_mode?: 'SOFT_WARNING' | 'HARD_BLOCK' | null;
      custom_fields?: Record<string, unknown>;
    }>;
  },
): Promise<BudgetDto> {
  const ctx = requireTenantContext();
  assertBudgetManageRole(ctx.role);

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.budget.findFirst({
      where: { company_id: ctx.companyId, code: input.code },
    });
    if (existing) {
      throw new AppError('CONFLICT', `Budget code '${input.code}' already exists`);
    }

    if (input.department_id) {
      const dept = await tx.department.findFirst({
        where: { id: input.department_id, company_id: ctx.companyId },
      });
      if (!dept) {
        throw new AppError('NOT_FOUND', 'Department not found');
      }
    }

    const baseCurrency = await tx.currency.findFirst({
      where: { company_id: ctx.companyId, is_base: true },
    });
    const budgetCurrencyCode = (input.currency_code ?? baseCurrency?.code ?? 'USD').toUpperCase();

    const created = await tx.budget.create({
      data: {
        company_id: ctx.companyId,
        department_id: input.department_id ?? null,
        fiscal_year: input.fiscal_year,
        period_start: new Date(input.period_start),
        period_end: new Date(input.period_end),
        code: input.code,
        name: input.name,
        description: input.description ?? null,
        currency_code: budgetCurrencyCode,
        status: input.status ?? 'DRAFT',
        guardrail_mode: input.guardrail_mode ?? 'SOFT_WARNING',
        total_approved_amount: new Prisma.Decimal(0),
        custom_fields: (input.custom_fields ?? {}) as Prisma.InputJsonValue,
        created_by_user_id: ctx.userId,
        ...(input.status === 'APPROVED'
          ? { approved_by_user_id: ctx.userId, approved_at: new Date() }
          : {}),
      },
    });

    let totalBase = new Prisma.Decimal(0);
    if (input.lines && input.lines.length > 0) {
      for (const line of input.lines) {
        const lineCurr = (line.currency_code ?? budgetCurrencyCode).toUpperCase();
        const lineAmt = toDecimal(line.approved_amount).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
        const snap = await resolveCurrencySnapshot(tx, ctx.companyId, lineCurr, lineAmt);

        await tx.budgetLine.create({
          data: {
            company_id: ctx.companyId,
            budget_id: created.id,
            department_id: line.department_id ?? input.department_id ?? null,
            category_code: line.category_code,
            name: line.name,
            description: line.description ?? null,
            currency_code: snap.currencyCode,
            exchange_rate_to_base: snap.exchangeRateToBase,
            base_currency_code: snap.baseCurrencyCode,
            approved_amount: lineAmt,
            approved_base_amount: snap.baseAmount,
            guardrail_mode: line.guardrail_mode ?? null,
            custom_fields: (line.custom_fields ?? {}) as Prisma.InputJsonValue,
          },
        });
        totalBase = totalBase.plus(snap.baseAmount);
      }
    }

    const updated = await tx.budget.update({
      where: { id: created.id },
      data: { total_approved_amount: totalBase },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'Budget',
      entityId: updated.id,
      action: 'budget.create',
      afterJson: {
        code: updated.code,
        fiscal_year: updated.fiscal_year,
        status: updated.status,
        guardrail_mode: updated.guardrail_mode,
        total_approved_amount: formatMoney(updated.total_approved_amount),
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeBudget(updated);
  });
}

const BUDGET_LINE_SORT_FIELDS = new Set(['category_code', 'name', 'approved_base_amount', 'created_at']);

export async function listBudgetLines(
  basePrisma: BasePrismaClient,
  query: ListQueryInput & { budget_id?: string },
): Promise<PaginatedResult<BudgetLineDto>> {
  const ctx = requireTenantContext();
  const sortBy = BUDGET_LINE_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'category_code';
  const sortDir = query.sortDir === 'desc' ? 'desc' : 'asc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const deptId = await resolveDepartmentIdFilter(tx, ctx.companyId, query.dept);

    const baseWhere: Prisma.BudgetLineWhereInput = {
      company_id: ctx.companyId,
      ...(query.budget_id ? { budget_id: query.budget_id } : {}),
      ...(deptId ? { department_id: deptId } : {}),
      ...(query.currency ? { currency_code: query.currency.toUpperCase() } : {}),
      ...(query.q
        ? {
            OR: [
              { name: { contains: query.q, mode: 'insensitive' } },
              { category_code: { contains: query.q, mode: 'insensitive' } },
              { description: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const filteredWhere: Prisma.BudgetLineWhereInput = {
      ...baseWhere,
      ...(query.tab && query.tab !== 'all'
        ? {
            OR: [
              { guardrail_mode: query.tab.toUpperCase() as 'SOFT_WARNING' | 'HARD_BLOCK' },
              {
                guardrail_mode: null,
                budget: { guardrail_mode: query.tab.toUpperCase() as 'SOFT_WARNING' | 'HARD_BLOCK' },
              },
            ],
          }
        : {}),
    };

    const [total, rows, allMatching] = await Promise.all([
      tx.budgetLine.count({ where: filteredWhere }),
      tx.budgetLine.findMany({
        where: filteredWhere,
        include: { budget: { select: { guardrail_mode: true } } },
        orderBy: { [sortBy]: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.budgetLine.findMany({
        where: baseWhere,
        include: { budget: { select: { guardrail_mode: true } } },
      }),
    ]);

    const metricsMap = await computeBudgetLineMetricsMap(tx, ctx.companyId, allMatching);

    let softCount = 0;
    let hardCount = 0;
    let sumApproved = new Prisma.Decimal(0);
    let sumCommitted = new Prisma.Decimal(0);
    let sumAvailable = new Prisma.Decimal(0);
    let sumPaid = new Prisma.Decimal(0);

    for (const l of allMatching) {
      const mode = l.guardrail_mode ?? l.budget.guardrail_mode;
      if (mode === 'SOFT_WARNING') softCount += 1;
      else hardCount += 1;

      const m = metricsMap.get(l.id)!;
      sumApproved = sumApproved.plus(m.approvedBase);
      sumCommitted = sumCommitted.plus(m.committedBase);
      sumAvailable = sumAvailable.plus(m.availableBase);
      sumPaid = sumPaid.plus(m.paidBase);
    }

    const data: BudgetLineDto[] = rows.map((r) => {
      const m = metricsMap.get(r.id)!;
      return {
        id: r.id,
        company_id: r.company_id,
        budget_id: r.budget_id,
        department_id: r.department_id,
        category_code: r.category_code,
        name: r.name,
        description: r.description,
        currency_code: r.currency_code,
        exchange_rate_to_base: formatRate(r.exchange_rate_to_base),
        base_currency_code: r.base_currency_code,
        approved_amount: formatMoney(r.approved_amount),
        approved_base_amount: formatMoney(r.approved_base_amount),
        guardrail_mode: r.guardrail_mode,
        effective_guardrail_mode: r.guardrail_mode ?? r.budget.guardrail_mode,
        committed_base: formatMoney(m.committedBase),
        approved_not_committed_base: formatMoney(m.approvedNotCommittedBase),
        paid_base: formatMoney(m.paidBase),
        available_base: formatMoney(m.availableBase),
        remaining_to_pay_base: formatMoney(m.remainingToPayBase),
        custom_fields: r.custom_fields,
        created_at: r.created_at.toISOString(),
        updated_at: r.updated_at.toISOString(),
      };
    });

    return {
      data,
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: softCount + hardCount,
          SOFT_WARNING: softCount,
          HARD_BLOCK: hardCount,
        },
        aggregates: {
          totalApprovedBase: formatMoney(sumApproved),
          totalCommittedBase: formatMoney(sumCommitted),
          totalAvailableBase: formatMoney(sumAvailable),
          totalPaidBase: formatMoney(sumPaid),
        },
      }),
    };
  });
}

export async function createBudgetLine(
  basePrisma: BasePrismaClient,
  input: {
    budget_id: string;
    department_id?: string | null;
    category_code: string;
    name: string;
    description?: string | null;
    currency_code?: string;
    approved_amount: string;
    guardrail_mode?: 'SOFT_WARNING' | 'HARD_BLOCK' | null;
    custom_fields?: Record<string, unknown>;
  },
): Promise<BudgetLineDto> {
  const ctx = requireTenantContext();
  assertBudgetManageRole(ctx.role);

  return runWithTenantDb(basePrisma, async (tx) => {
    const budget = await tx.budget.findFirst({
      where: { id: input.budget_id, company_id: ctx.companyId },
    });
    if (!budget) {
      throw new AppError('NOT_FOUND', 'Budget not found');
    }

    const existing = await tx.budgetLine.findFirst({
      where: { budget_id: budget.id, category_code: input.category_code },
    });
    if (existing) {
      throw new AppError('CONFLICT', `Category '${input.category_code}' already exists on this budget`);
    }

    const lineAmt = toDecimal(input.approved_amount).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
    if (lineAmt.lt(0)) {
      throw new AppError('VALIDATION_ERROR', 'approved_amount cannot be negative');
    }

    const lineCurr = (input.currency_code ?? budget.currency_code).toUpperCase();
    const snap = await resolveCurrencySnapshot(tx, ctx.companyId, lineCurr, lineAmt);

    const created = await tx.budgetLine.create({
      data: {
        company_id: ctx.companyId,
        budget_id: budget.id,
        department_id: input.department_id ?? budget.department_id,
        category_code: input.category_code,
        name: input.name,
        description: input.description ?? null,
        currency_code: snap.currencyCode,
        exchange_rate_to_base: snap.exchangeRateToBase,
        base_currency_code: snap.baseCurrencyCode,
        approved_amount: lineAmt,
        approved_base_amount: snap.baseAmount,
        guardrail_mode: input.guardrail_mode ?? null,
        custom_fields: (input.custom_fields ?? {}) as Prisma.InputJsonValue,
      },
    });

    await recalculateBudgetTotal(tx, budget.id);

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'BudgetLine',
      entityId: created.id,
      action: 'budget_line.create',
      afterJson: {
        budget_id: budget.id,
        category_code: created.category_code,
        approved_base_amount: formatMoney(created.approved_base_amount),
      },
      ipAddress: ctx.ipAddress,
    });

    return {
      id: created.id,
      company_id: created.company_id,
      budget_id: created.budget_id,
      department_id: created.department_id,
      category_code: created.category_code,
      name: created.name,
      description: created.description,
      currency_code: created.currency_code,
      exchange_rate_to_base: formatRate(created.exchange_rate_to_base),
      base_currency_code: created.base_currency_code,
      approved_amount: formatMoney(created.approved_amount),
      approved_base_amount: formatMoney(created.approved_base_amount),
      guardrail_mode: created.guardrail_mode,
      effective_guardrail_mode: created.guardrail_mode ?? budget.guardrail_mode,
      committed_base: '0.0000',
      approved_not_committed_base: '0.0000',
      paid_base: '0.0000',
      available_base: formatMoney(created.approved_base_amount),
      remaining_to_pay_base: '0.0000',
      custom_fields: created.custom_fields,
      created_at: created.created_at.toISOString(),
      updated_at: created.updated_at.toISOString(),
    };
  });
}

async function recalculateBudgetTotal(tx: Prisma.TransactionClient, budgetId: string): Promise<void> {
  const agg = await tx.budgetLine.aggregate({
    where: { budget_id: budgetId },
    _sum: { approved_base_amount: true },
  });
  await tx.budget.update({
    where: { id: budgetId },
    data: {
      total_approved_amount: agg._sum.approved_base_amount ?? new Prisma.Decimal(0),
    },
  });
}

export async function createBudgetTransfer(
  basePrisma: BasePrismaClient,
  input: {
    from_budget_line_id: string;
    to_budget_line_id: string;
    currency_code?: string;
    amount: string;
    reason: string;
  },
): Promise<BudgetTransferDto> {
  const ctx = requireTenantContext();
  if (
    ctx.role !== 'DEVELOPER_ADMIN' &&
    ctx.role !== 'COMPANY_OWNER' &&
    ctx.role !== 'FINANCE_OFFICER'
  ) {
    throw new AppError('FORBIDDEN', 'Only Finance Officer, Company Owner, or Developer Admin can transfer budgets');
  }

  if (input.from_budget_line_id === input.to_budget_line_id) {
    throw new AppError('VALIDATION_ERROR', 'Source and destination budget lines must be different');
  }

  const rawAmt = toDecimal(input.amount).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
  if (rawAmt.lte(0)) {
    throw new AppError('VALIDATION_ERROR', 'Transfer amount must be greater than zero');
  }

  return runWithTenantDb(basePrisma, async (tx) => {
    const [fromLine, toLine] = await Promise.all([
      tx.budgetLine.findFirst({ where: { id: input.from_budget_line_id, company_id: ctx.companyId } }),
      tx.budgetLine.findFirst({ where: { id: input.to_budget_line_id, company_id: ctx.companyId } }),
    ]);

    if (!fromLine || !toLine) {
      throw new AppError('NOT_FOUND', 'Source or destination budget line not found');
    }

    const baseCurrency = await tx.currency.findFirst({
      where: { company_id: ctx.companyId, is_base: true },
    });
    const currCode = (input.currency_code ?? baseCurrency?.code ?? 'USD').toUpperCase();
    const snap = await resolveCurrencySnapshot(tx, ctx.companyId, currCode, rawAmt);

    const metricsMap = await computeBudgetLineMetricsMap(tx, ctx.companyId, [fromLine]);
    const fromMetrics = metricsMap.get(fromLine.id)!;

    if (fromMetrics.availableBase.lt(snap.baseAmount)) {
      throw new AppError(
        'BUDGET_HARD_BLOCK',
        'Source budget line does not have enough available balance for transfer',
        {
          availableBase: formatMoney(fromMetrics.availableBase),
          requestedTransferBase: formatMoney(snap.baseAmount),
        },
      );
    }

    const fromNewBase = fromLine.approved_base_amount.minus(snap.baseAmount);
    const toNewBase = toLine.approved_base_amount.plus(snap.baseAmount);
    const fromNewLineAmt = fromNewBase
      .mul(fromLine.exchange_rate_to_base)
      .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
    const toNewLineAmt = toNewBase
      .mul(toLine.exchange_rate_to_base)
      .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);

    await Promise.all([
      tx.budgetLine.update({
        where: { id: fromLine.id },
        data: {
          approved_base_amount: fromNewBase,
          approved_amount: fromNewLineAmt,
        },
      }),
      tx.budgetLine.update({
        where: { id: toLine.id },
        data: {
          approved_base_amount: toNewBase,
          approved_amount: toNewLineAmt,
        },
      }),
    ]);

    await recalculateBudgetTotal(tx, fromLine.budget_id);
    if (toLine.budget_id !== fromLine.budget_id) {
      await recalculateBudgetTotal(tx, toLine.budget_id);
    }

    const transfer = await tx.budgetTransfer.create({
      data: {
        company_id: ctx.companyId,
        from_budget_line_id: fromLine.id,
        to_budget_line_id: toLine.id,
        currency_code: snap.currencyCode,
        amount: rawAmt,
        base_amount: snap.baseAmount,
        reason: input.reason,
        status: 'APPROVED',
        approved_by_user_id: ctx.userId,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'BudgetTransfer',
      entityId: transfer.id,
      action: 'budget_transfer.create',
      beforeJson: {
        from_approved_base: formatMoney(fromLine.approved_base_amount),
        to_approved_base: formatMoney(toLine.approved_base_amount),
      },
      afterJson: {
        from_budget_line_id: fromLine.id,
        to_budget_line_id: toLine.id,
        base_amount: formatMoney(snap.baseAmount),
        from_approved_base: formatMoney(fromNewBase),
        to_approved_base: formatMoney(toNewBase),
        reason: input.reason,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeTransfer(transfer);
  });
}

export async function listBudgetTransfers(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<BudgetTransferDto>> {
  const ctx = requireTenantContext();
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const where: Prisma.BudgetTransferWhereInput = {
      company_id: ctx.companyId,
      ...(query.q ? { reason: { contains: query.q, mode: 'insensitive' } } : {}),
    };

    const [total, rows, allCount] = await Promise.all([
      tx.budgetTransfer.count({ where }),
      tx.budgetTransfer.findMany({
        where,
        orderBy: { created_at: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.budgetTransfer.count({ where: { company_id: ctx.companyId } }),
    ]);

    return {
      data: rows.map(serializeTransfer),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: { all: allCount },
        aggregates: {},
      }),
    };
  });
}

const PLAN_SORT_FIELDS = new Set(['created_at', 'title', 'status', 'target_date', 'estimated_base_amount']);

export async function listPlanItems(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<PlanItemDto>> {
  const ctx = requireTenantContext();
  const sortBy = PLAN_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'created_at';
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const deptId = await resolveDepartmentIdFilter(tx, ctx.companyId, query.dept);

    const baseWhere: Prisma.PlanItemWhereInput = {
      company_id: ctx.companyId,
      ...(deptId ? { department_id: deptId } : {}),
      ...(query.currency ? { currency_code: query.currency.toUpperCase() } : {}),
      ...(query.q
        ? {
            OR: [
              { title: { contains: query.q, mode: 'insensitive' } },
              { description: { contains: query.q, mode: 'insensitive' } },
              { planned_quarter: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const statusParam = (query.status ?? (query.tab && query.tab !== 'all' ? query.tab : undefined))?.toUpperCase();
    const validStatus =
      statusParam === 'PLANNED' || statusParam === 'CONVERTED' || statusParam === 'CANCELLED'
        ? statusParam
        : undefined;

    const filteredWhere: Prisma.PlanItemWhereInput = {
      ...baseWhere,
      ...(validStatus ? { status: validStatus } : {}),
    };

    const [total, rows, plannedCount, convertedCount, cancelledCount, plannedAgg] =
      await Promise.all([
        tx.planItem.count({ where: filteredWhere }),
        tx.planItem.findMany({
          where: filteredWhere,
          orderBy: { [sortBy]: sortDir },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        tx.planItem.count({ where: { ...baseWhere, status: 'PLANNED' } }),
        tx.planItem.count({ where: { ...baseWhere, status: 'CONVERTED' } }),
        tx.planItem.count({ where: { ...baseWhere, status: 'CANCELLED' } }),
        tx.planItem.aggregate({
          where: { ...baseWhere, status: 'PLANNED' },
          _sum: { estimated_base_amount: true },
        }),
      ]);

    return {
      data: rows.map(serializePlanItem),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: plannedCount + convertedCount + cancelledCount,
          PLANNED: plannedCount,
          CONVERTED: convertedCount,
          CANCELLED: cancelledCount,
        },
        aggregates: {
          totalPlannedBase: formatMoney(plannedAgg._sum.estimated_base_amount ?? new Prisma.Decimal(0)),
        },
      }),
    };
  });
}

export async function createPlanItem(
  basePrisma: BasePrismaClient,
  input: {
    department_id: string;
    budget_line_id?: string | null;
    title: string;
    description?: string | null;
    planned_quarter?: string | null;
    target_date?: string | null;
    currency_code?: string;
    estimated_amount: string;
    custom_fields?: Record<string, unknown>;
  },
): Promise<PlanItemDto> {
  const ctx = requireTenantContext();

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

    const baseCurrency = await tx.currency.findFirst({
      where: { company_id: ctx.companyId, is_base: true },
    });
    const currCode = (input.currency_code ?? baseCurrency?.code ?? 'USD').toUpperCase();
    const estAmt = toDecimal(input.estimated_amount).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
    if (estAmt.lt(0)) {
      throw new AppError('VALIDATION_ERROR', 'estimated_amount cannot be negative');
    }
    const snap = await resolveCurrencySnapshot(tx, ctx.companyId, currCode, estAmt);

    const created = await tx.planItem.create({
      data: {
        company_id: ctx.companyId,
        department_id: input.department_id,
        budget_line_id: input.budget_line_id ?? null,
        title: input.title,
        description: input.description ?? null,
        planned_quarter: input.planned_quarter ?? null,
        target_date: input.target_date ? new Date(input.target_date) : null,
        currency_code: snap.currencyCode,
        estimated_amount: estAmt,
        estimated_base_amount: snap.baseAmount,
        status: 'PLANNED',
        custom_fields: (input.custom_fields ?? {}) as Prisma.InputJsonValue,
        created_by_user_id: ctx.userId,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'PlanItem',
      entityId: created.id,
      action: 'plan_item.create',
      afterJson: {
        title: created.title,
        estimated_base_amount: formatMoney(created.estimated_base_amount),
      },
      ipAddress: ctx.ipAddress,
    });

    return serializePlanItem(created);
  });
}

export async function convertPlanItemToRequest(
  basePrisma: BasePrismaClient,
  planItemId: string,
  input?: {
    request_type_id?: string | null;
    payee_id?: string | null;
    subtotal_amount?: string;
    tax_amount?: string;
    total_amount?: string;
    tax_invoice_no?: string | null;
  },
): Promise<{ planItem: PlanItemDto; requestId: string; requestNo: string }> {
  const ctx = requireTenantContext();

  return runWithTenantDb(basePrisma, async (tx) => {
    const planItem = await tx.planItem.findFirst({
      where: { id: planItemId, company_id: ctx.companyId },
    });
    if (!planItem) {
      throw new AppError('NOT_FOUND', 'Plan item not found');
    }
    if (planItem.status !== 'PLANNED') {
      throw new AppError('INVALID_TRANSITION', `Cannot convert plan item with status '${planItem.status}'`);
    }

    const subtotal = toDecimal(input?.subtotal_amount ?? planItem.estimated_amount).toDecimalPlaces(
      4,
      Prisma.Decimal.ROUND_HALF_UP,
    );
    const tax = toDecimal(input?.tax_amount ?? '0').toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
    const total = toDecimal(input?.total_amount ?? subtotal.plus(tax)).toDecimalPlaces(
      4,
      Prisma.Decimal.ROUND_HALF_UP,
    );

    const snap = await resolveCurrencySnapshot(tx, ctx.companyId, planItem.currency_code, total);
    const existingCount = await tx.paymentRequest.count({ where: { company_id: ctx.companyId } });
    const year = new Date().getUTCFullYear();
    const requestNo = `REQ-${year}-${String(existingCount + 1).padStart(4, '0')}`;

    const request = await tx.paymentRequest.create({
      data: {
        company_id: ctx.companyId,
        request_no: requestNo,
        department_id: planItem.department_id,
        budget_line_id: planItem.budget_line_id,
        request_type_id: input?.request_type_id ?? null,
        payee_id: input?.payee_id ?? null,
        requester_user_id: ctx.userId,
        title: planItem.title,
        description: planItem.description,
        status: 'DRAFT',
        subtotal_amount: subtotal,
        tax_amount: tax,
        total_amount: total,
        tax_invoice_no: input?.tax_invoice_no ?? null,
        currency_code: snap.currencyCode,
        exchange_rate_to_base: snap.exchangeRateToBase,
        base_currency_code: snap.baseCurrencyCode,
        base_amount: snap.baseAmount,
        needed_by_date: planItem.target_date,
        custom_fields: planItem.custom_fields as Prisma.InputJsonValue,
      },
    });

    const updatedPlan = await tx.planItem.update({
      where: { id: planItem.id },
      data: {
        status: 'CONVERTED',
        converted_request_id: request.id,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'PlanItem',
      entityId: updatedPlan.id,
      action: 'plan_item.convert',
      beforeJson: { status: planItem.status },
      afterJson: {
        status: updatedPlan.status,
        converted_request_id: request.id,
        request_no: request.request_no,
      },
      ipAddress: ctx.ipAddress,
    });

    return {
      planItem: serializePlanItem(updatedPlan),
      requestId: request.id,
      requestNo: request.request_no,
    };
  });
}
