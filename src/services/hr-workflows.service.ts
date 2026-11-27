import {
  CashAdvanceStatus,
  ClaimStatus,
  LeaveRequestStatus,
  LeaveType,
  Prisma,
} from '../generated/prisma/client.js';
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
import { hasHrSalaryAccess, resolveDepartmentFilter } from './hr-employee.service.js';

async function requireHrOrApproverRole(tx: Prisma.TransactionClient): Promise<void> {
  const ctx = requireTenantContext();
  if (
    ctx.role === 'COMPANY_OWNER' ||
    ctx.role === 'DEVELOPER_ADMIN' ||
    ctx.role === 'FINANCE_OFFICER' ||
    ctx.role === 'DEPARTMENT_LEAD'
  ) {
    return;
  }
  const isHr = await hasHrSalaryAccess(tx, ctx);
  if (!isHr) {
    throw new AppError('FORBIDDEN', 'Manager, HR, Finance, or Department Lead role required');
  }
}

// ---------------------------------------------------------------------------
// 1. Employee Expense Claims
// ---------------------------------------------------------------------------

export interface ExpenseClaimDto {
  id: string;
  company_id: string;
  claim_no: string;
  employee_id: string;
  employee_name?: string;
  department_id: string;
  title: string;
  description: string | null;
  claim_date: string;
  amount: string;
  currency_code: string;
  exchange_rate_to_base: string;
  base_currency_code: string;
  base_amount: string;
  receipt_doc_key: string | null;
  status: ClaimStatus;
  approved_by_user_id: string | null;
  approved_at: string | null;
  rejection_reason: string | null;
  payment_request_id: string | null;
  custom_fields: Prisma.JsonValue;
  created_at: string;
  updated_at: string;
}

function serializeExpenseClaim(row: {
  id: string;
  company_id: string;
  claim_no: string;
  employee_id: string;
  employee?: { name: string };
  department_id: string;
  title: string;
  description: string | null;
  claim_date: Date;
  amount: Prisma.Decimal;
  currency_code: string;
  exchange_rate_to_base: Prisma.Decimal;
  base_currency_code: string;
  base_amount: Prisma.Decimal;
  receipt_doc_key: string | null;
  status: ClaimStatus;
  approved_by_user_id: string | null;
  approved_at: Date | null;
  rejection_reason: string | null;
  payment_request_id: string | null;
  custom_fields: Prisma.JsonValue;
  created_at: Date;
  updated_at: Date;
}): ExpenseClaimDto {
  return {
    id: row.id,
    company_id: row.company_id,
    claim_no: row.claim_no,
    employee_id: row.employee_id,
    ...(row.employee ? { employee_name: row.employee.name } : {}),
    department_id: row.department_id,
    title: row.title,
    description: row.description,
    claim_date: row.claim_date.toISOString(),
    amount: formatMoney(row.amount),
    currency_code: row.currency_code,
    exchange_rate_to_base: formatRate(row.exchange_rate_to_base),
    base_currency_code: row.base_currency_code,
    base_amount: formatMoney(row.base_amount),
    receipt_doc_key: row.receipt_doc_key,
    status: row.status,
    approved_by_user_id: row.approved_by_user_id,
    approved_at: row.approved_at ? row.approved_at.toISOString() : null,
    rejection_reason: row.rejection_reason,
    payment_request_id: row.payment_request_id,
    custom_fields: row.custom_fields,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

const CLAIM_SORT_FIELDS = new Set(['created_at', 'claim_no', 'claim_date', 'amount', 'status']);

export async function listExpenseClaims(
  basePrisma: BasePrismaClient,
  query: ListQueryInput & { employee_id?: string },
): Promise<PaginatedResult<ExpenseClaimDto>> {
  const ctx = requireTenantContext();
  const sortBy = CLAIM_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'created_at';
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const deptId = await resolveDepartmentFilter(tx, ctx.companyId, query.dept);
    const baseWhere: Prisma.ExpenseClaimWhereInput = {
      company_id: ctx.companyId,
      ...(deptId ? { department_id: deptId } : {}),
      ...(query.employee_id ? { employee_id: query.employee_id } : {}),
      ...(query.currency ? { currency_code: query.currency.toUpperCase() } : {}),
      ...(query.q
        ? {
            OR: [
              { claim_no: { contains: query.q, mode: 'insensitive' } },
              { title: { contains: query.q, mode: 'insensitive' } },
              { description: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const statusParam = (
      query.status ?? (query.tab && query.tab !== 'all' ? query.tab : undefined)
    )?.toUpperCase();
    const validStatuses = new Set<ClaimStatus>(['PENDING', 'APPROVED', 'REJECTED', 'PAID']);
    const statusFilter =
      statusParam && validStatuses.has(statusParam as ClaimStatus)
        ? (statusParam as ClaimStatus)
        : undefined;

    const filteredWhere: Prisma.ExpenseClaimWhereInput = {
      ...baseWhere,
      ...(statusFilter ? { status: statusFilter } : {}),
    };

    const [total, rows, pendingCount, approvedCount, rejectedCount, paidCount, approvedSum] =
      await Promise.all([
        tx.expenseClaim.count({ where: filteredWhere }),
        tx.expenseClaim.findMany({
          where: filteredWhere,
          include: { employee: { select: { name: true } } },
          orderBy: { [sortBy]: sortDir },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        tx.expenseClaim.count({ where: { ...baseWhere, status: 'PENDING' } }),
        tx.expenseClaim.count({ where: { ...baseWhere, status: 'APPROVED' } }),
        tx.expenseClaim.count({ where: { ...baseWhere, status: 'REJECTED' } }),
        tx.expenseClaim.count({ where: { ...baseWhere, status: 'PAID' } }),
        tx.expenseClaim.aggregate({
          where: { ...baseWhere, status: { in: ['APPROVED', 'PAID'] } },
          _sum: { base_amount: true },
        }),
      ]);

    return {
      data: rows.map(serializeExpenseClaim),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: pendingCount + approvedCount + rejectedCount + paidCount,
          PENDING: pendingCount,
          APPROVED: approvedCount,
          REJECTED: rejectedCount,
          PAID: paidCount,
        },
        aggregates: {
          totalApprovedBase: formatMoney(approvedSum._sum.base_amount ?? new Prisma.Decimal(0)),
        },
      }),
    };
  });
}

export async function createExpenseClaim(
  basePrisma: BasePrismaClient,
  input: {
    employee_id: string;
    department_id?: string;
    title: string;
    description?: string | null;
    claim_date?: string;
    amount: string;
    currency_code?: string;
    receipt_doc_key?: string | null;
    custom_fields?: Record<string, unknown>;
  },
): Promise<ExpenseClaimDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const employee = await tx.employee.findFirst({
      where: { id: input.employee_id, company_id: ctx.companyId },
    });
    if (!employee) {
      throw new AppError('NOT_FOUND', 'Employee not found');
    }

    const deptId = input.department_id ?? employee.department_id;
    const dept = await tx.department.findFirst({
      where: { id: deptId, company_id: ctx.companyId },
      select: { id: true },
    });
    if (!dept) {
      throw new AppError('NOT_FOUND', 'Department not found');
    }

    const baseCurr = await tx.currency.findFirst({
      where: { company_id: ctx.companyId, is_base: true },
      select: { code: true },
    });
    const currCode = (input.currency_code ?? baseCurr?.code ?? 'USD').toUpperCase();
    const amountDecimal = toDecimal(input.amount).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
    const snapshot = await resolveCurrencySnapshot(tx, ctx.companyId, currCode, amountDecimal);

    const seq = (await tx.expenseClaim.count({ where: { company_id: ctx.companyId } })) + 1;
    const claimNo = `CLM-${new Date().getUTCFullYear()}-${String(seq).padStart(4, '0')}`;

    const created = await tx.expenseClaim.create({
      data: {
        company_id: ctx.companyId,
        claim_no: claimNo,
        employee_id: employee.id,
        department_id: dept.id,
        title: input.title,
        description: input.description ?? null,
        claim_date: input.claim_date ? new Date(input.claim_date) : new Date(),
        amount: amountDecimal,
        currency_code: snapshot.currencyCode,
        exchange_rate_to_base: snapshot.exchangeRateToBase,
        base_currency_code: snapshot.baseCurrencyCode,
        base_amount: snapshot.baseAmount,
        receipt_doc_key: input.receipt_doc_key ?? null,
        status: 'PENDING',
        created_by_user_id: ctx.userId,
        custom_fields: (input.custom_fields ?? {}) as Prisma.InputJsonValue,
      },
      include: { employee: { select: { name: true } } },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'ExpenseClaim',
      entityId: created.id,
      action: 'expense_claim.create',
      afterJson: {
        claim_no: created.claim_no,
        employee_id: created.employee_id,
        amount: formatMoney(created.amount),
        currency_code: created.currency_code,
        exchange_rate_to_base: formatRate(created.exchange_rate_to_base),
        base_amount: formatMoney(created.base_amount),
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeExpenseClaim(created);
  });
}

export async function approveExpenseClaim(
  basePrisma: BasePrismaClient,
  claimId: string,
  input?: {
    create_payment_request?: boolean;
    budget_line_id?: string | null;
  },
): Promise<ExpenseClaimDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    await requireHrOrApproverRole(tx);

    const claim = await tx.expenseClaim.findFirst({
      where: { id: claimId, company_id: ctx.companyId },
      include: { employee: { select: { name: true, employee_code: true } } },
    });
    if (!claim) {
      throw new AppError('NOT_FOUND', 'Expense claim not found');
    }
    if (claim.status !== 'PENDING') {
      throw new AppError(
        'INVALID_TRANSITION',
        `Cannot approve expense claim in status '${claim.status}'`,
      );
    }

    let paymentRequestId = claim.payment_request_id;
    if (input?.create_payment_request) {
      const seq = (await tx.paymentRequest.count({ where: { company_id: ctx.companyId } })) + 1;
      const requestNo = `REQ-${new Date().getUTCFullYear()}-${String(seq).padStart(4, '0')}`;
      const pr = await tx.paymentRequest.create({
        data: {
          company_id: ctx.companyId,
          request_no: requestNo,
          department_id: claim.department_id,
          budget_line_id: input.budget_line_id ?? null,
          requester_user_id: ctx.userId,
          title: `Expense Claim ${claim.claim_no}: ${claim.title}`,
          description: `Reimbursement for ${claim.employee.name} (${claim.employee.employee_code})`,
          status: 'PENDING_APPROVAL',
          subtotal_amount: claim.amount,
          tax_amount: new Prisma.Decimal(0),
          total_amount: claim.amount,
          currency_code: claim.currency_code,
          exchange_rate_to_base: claim.exchange_rate_to_base,
          base_currency_code: claim.base_currency_code,
          base_amount: claim.base_amount,
          submitted_at: new Date(),
          custom_fields: {
            source: 'EXPENSE_CLAIM',
            expense_claim_id: claim.id,
            claim_no: claim.claim_no,
          },
          approval_steps: {
            create: [
              {
                company_id: ctx.companyId,
                step_order: 1,
                required_role: 'COMPANY_OWNER',
                status: 'PENDING',
              },
            ],
          },
        },
      });
      paymentRequestId = pr.id;
    }

    const updated = await tx.expenseClaim.update({
      where: { id: claim.id },
      data: {
        status: 'APPROVED',
        approved_by_user_id: ctx.userId,
        approved_at: new Date(),
        payment_request_id: paymentRequestId,
      },
      include: { employee: { select: { name: true } } },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'ExpenseClaim',
      entityId: updated.id,
      action: 'expense_claim.approve',
      beforeJson: { status: claim.status },
      afterJson: {
        status: updated.status,
        payment_request_id: updated.payment_request_id,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeExpenseClaim(updated);
  });
}

export async function rejectExpenseClaim(
  basePrisma: BasePrismaClient,
  claimId: string,
  reason: string,
): Promise<ExpenseClaimDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    await requireHrOrApproverRole(tx);

    const claim = await tx.expenseClaim.findFirst({
      where: { id: claimId, company_id: ctx.companyId },
    });
    if (!claim) {
      throw new AppError('NOT_FOUND', 'Expense claim not found');
    }
    if (claim.status !== 'PENDING') {
      throw new AppError(
        'INVALID_TRANSITION',
        `Cannot reject expense claim in status '${claim.status}'`,
      );
    }

    const updated = await tx.expenseClaim.update({
      where: { id: claim.id },
      data: {
        status: 'REJECTED',
        approved_by_user_id: ctx.userId,
        approved_at: new Date(),
        rejection_reason: reason,
      },
      include: { employee: { select: { name: true } } },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'ExpenseClaim',
      entityId: updated.id,
      action: 'expense_claim.reject',
      beforeJson: { status: claim.status },
      afterJson: { status: updated.status, reason },
      ipAddress: ctx.ipAddress,
    });

    return serializeExpenseClaim(updated);
  });
}

// ---------------------------------------------------------------------------
// 2. Cash Advances
// ---------------------------------------------------------------------------

export interface CashAdvanceDto {
  id: string;
  company_id: string;
  advance_no: string;
  employee_id: string;
  employee_name?: string;
  department_id: string;
  title: string;
  reason: string | null;
  requested_date: string;
  amount: string;
  settled_amount: string;
  remaining_amount: string;
  currency_code: string;
  exchange_rate_to_base: string;
  base_currency_code: string;
  base_amount: string;
  status: CashAdvanceStatus;
  settlement_method: string | null;
  settlement_note: string | null;
  approved_by_user_id: string | null;
  approved_at: string | null;
  settled_at: string | null;
  payroll_batch_id: string | null;
  custom_fields: Prisma.JsonValue;
  created_at: string;
  updated_at: string;
}

function serializeCashAdvance(row: {
  id: string;
  company_id: string;
  advance_no: string;
  employee_id: string;
  employee?: { name: string };
  department_id: string;
  title: string;
  reason: string | null;
  requested_date: Date;
  amount: Prisma.Decimal;
  settled_amount: Prisma.Decimal;
  currency_code: string;
  exchange_rate_to_base: Prisma.Decimal;
  base_currency_code: string;
  base_amount: Prisma.Decimal;
  status: CashAdvanceStatus;
  settlement_method: string | null;
  settlement_note: string | null;
  approved_by_user_id: string | null;
  approved_at: Date | null;
  settled_at: Date | null;
  payroll_batch_id: string | null;
  custom_fields: Prisma.JsonValue;
  created_at: Date;
  updated_at: Date;
}): CashAdvanceDto {
  const remaining = row.amount.minus(row.settled_amount);
  return {
    id: row.id,
    company_id: row.company_id,
    advance_no: row.advance_no,
    employee_id: row.employee_id,
    ...(row.employee ? { employee_name: row.employee.name } : {}),
    department_id: row.department_id,
    title: row.title,
    reason: row.reason,
    requested_date: row.requested_date.toISOString(),
    amount: formatMoney(row.amount),
    settled_amount: formatMoney(row.settled_amount),
    remaining_amount: formatMoney(remaining.lt(0) ? 0 : remaining),
    currency_code: row.currency_code,
    exchange_rate_to_base: formatRate(row.exchange_rate_to_base),
    base_currency_code: row.base_currency_code,
    base_amount: formatMoney(row.base_amount),
    status: row.status,
    settlement_method: row.settlement_method,
    settlement_note: row.settlement_note,
    approved_by_user_id: row.approved_by_user_id,
    approved_at: row.approved_at ? row.approved_at.toISOString() : null,
    settled_at: row.settled_at ? row.settled_at.toISOString() : null,
    payroll_batch_id: row.payroll_batch_id,
    custom_fields: row.custom_fields,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

const ADVANCE_SORT_FIELDS = new Set(['created_at', 'advance_no', 'requested_date', 'amount', 'status']);

export async function listCashAdvances(
  basePrisma: BasePrismaClient,
  query: ListQueryInput & { employee_id?: string },
): Promise<PaginatedResult<CashAdvanceDto>> {
  const ctx = requireTenantContext();
  const sortBy = ADVANCE_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'created_at';
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const deptId = await resolveDepartmentFilter(tx, ctx.companyId, query.dept);
    const baseWhere: Prisma.CashAdvanceWhereInput = {
      company_id: ctx.companyId,
      ...(deptId ? { department_id: deptId } : {}),
      ...(query.employee_id ? { employee_id: query.employee_id } : {}),
      ...(query.currency ? { currency_code: query.currency.toUpperCase() } : {}),
      ...(query.q
        ? {
            OR: [
              { advance_no: { contains: query.q, mode: 'insensitive' } },
              { title: { contains: query.q, mode: 'insensitive' } },
              { reason: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const statusParam = (
      query.status ?? (query.tab && query.tab !== 'all' ? query.tab : undefined)
    )?.toUpperCase();
    const validStatuses = new Set<CashAdvanceStatus>([
      'PENDING',
      'APPROVED',
      'PARTIALLY_SETTLED',
      'SETTLED',
      'REJECTED',
    ]);
    const statusFilter =
      statusParam && validStatuses.has(statusParam as CashAdvanceStatus)
        ? (statusParam as CashAdvanceStatus)
        : undefined;

    const filteredWhere: Prisma.CashAdvanceWhereInput = {
      ...baseWhere,
      ...(statusFilter ? { status: statusFilter } : {}),
    };

    const [total, rows, pendingCount, approvedCount, partialCount, settledCount, rejectedCount, outstandingSum] =
      await Promise.all([
        tx.cashAdvance.count({ where: filteredWhere }),
        tx.cashAdvance.findMany({
          where: filteredWhere,
          include: { employee: { select: { name: true } } },
          orderBy: { [sortBy]: sortDir },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        tx.cashAdvance.count({ where: { ...baseWhere, status: 'PENDING' } }),
        tx.cashAdvance.count({ where: { ...baseWhere, status: 'APPROVED' } }),
        tx.cashAdvance.count({ where: { ...baseWhere, status: 'PARTIALLY_SETTLED' } }),
        tx.cashAdvance.count({ where: { ...baseWhere, status: 'SETTLED' } }),
        tx.cashAdvance.count({ where: { ...baseWhere, status: 'REJECTED' } }),
        tx.cashAdvance.aggregate({
          where: { ...baseWhere, status: { in: ['APPROVED', 'PARTIALLY_SETTLED'] } },
          _sum: { base_amount: true },
        }),
      ]);

    return {
      data: rows.map(serializeCashAdvance),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: pendingCount + approvedCount + partialCount + settledCount + rejectedCount,
          PENDING: pendingCount,
          APPROVED: approvedCount,
          PARTIALLY_SETTLED: partialCount,
          SETTLED: settledCount,
          REJECTED: rejectedCount,
        },
        aggregates: {
          totalOutstandingBase: formatMoney(
            outstandingSum._sum.base_amount ?? new Prisma.Decimal(0),
          ),
        },
      }),
    };
  });
}

export async function createCashAdvance(
  basePrisma: BasePrismaClient,
  input: {
    employee_id: string;
    department_id?: string;
    title: string;
    reason?: string | null;
    requested_date?: string;
    amount: string;
    currency_code?: string;
    custom_fields?: Record<string, unknown>;
  },
): Promise<CashAdvanceDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const employee = await tx.employee.findFirst({
      where: { id: input.employee_id, company_id: ctx.companyId },
    });
    if (!employee) {
      throw new AppError('NOT_FOUND', 'Employee not found');
    }

    const deptId = input.department_id ?? employee.department_id;
    const dept = await tx.department.findFirst({
      where: { id: deptId, company_id: ctx.companyId },
      select: { id: true },
    });
    if (!dept) {
      throw new AppError('NOT_FOUND', 'Department not found');
    }

    const baseCurr = await tx.currency.findFirst({
      where: { company_id: ctx.companyId, is_base: true },
      select: { code: true },
    });
    const currCode = (input.currency_code ?? baseCurr?.code ?? 'USD').toUpperCase();
    const amountDecimal = toDecimal(input.amount).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
    const snapshot = await resolveCurrencySnapshot(tx, ctx.companyId, currCode, amountDecimal);

    const seq = (await tx.cashAdvance.count({ where: { company_id: ctx.companyId } })) + 1;
    const advanceNo = `ADV-${new Date().getUTCFullYear()}-${String(seq).padStart(4, '0')}`;

    const created = await tx.cashAdvance.create({
      data: {
        company_id: ctx.companyId,
        advance_no: advanceNo,
        employee_id: employee.id,
        department_id: dept.id,
        title: input.title,
        reason: input.reason ?? null,
        requested_date: input.requested_date ? new Date(input.requested_date) : new Date(),
        amount: amountDecimal,
        settled_amount: new Prisma.Decimal(0),
        currency_code: snapshot.currencyCode,
        exchange_rate_to_base: snapshot.exchangeRateToBase,
        base_currency_code: snapshot.baseCurrencyCode,
        base_amount: snapshot.baseAmount,
        status: 'PENDING',
        created_by_user_id: ctx.userId,
        custom_fields: (input.custom_fields ?? {}) as Prisma.InputJsonValue,
      },
      include: { employee: { select: { name: true } } },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'CashAdvance',
      entityId: created.id,
      action: 'cash_advance.create',
      afterJson: {
        advance_no: created.advance_no,
        employee_id: created.employee_id,
        amount: formatMoney(created.amount),
        currency_code: created.currency_code,
        base_amount: formatMoney(created.base_amount),
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeCashAdvance(created);
  });
}

export async function approveCashAdvance(
  basePrisma: BasePrismaClient,
  advanceId: string,
): Promise<CashAdvanceDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    await requireHrOrApproverRole(tx);

    const adv = await tx.cashAdvance.findFirst({
      where: { id: advanceId, company_id: ctx.companyId },
    });
    if (!adv) {
      throw new AppError('NOT_FOUND', 'Cash advance not found');
    }
    if (adv.status !== 'PENDING') {
      throw new AppError(
        'INVALID_TRANSITION',
        `Cannot approve cash advance in status '${adv.status}'`,
      );
    }

    const updated = await tx.cashAdvance.update({
      where: { id: adv.id },
      data: {
        status: 'APPROVED',
        approved_by_user_id: ctx.userId,
        approved_at: new Date(),
      },
      include: { employee: { select: { name: true } } },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'CashAdvance',
      entityId: updated.id,
      action: 'cash_advance.approve',
      beforeJson: { status: adv.status },
      afterJson: { status: updated.status },
      ipAddress: ctx.ipAddress,
    });

    return serializeCashAdvance(updated);
  });
}

export async function settleCashAdvance(
  basePrisma: BasePrismaClient,
  advanceId: string,
  input: {
    settled_amount: string;
    settlement_method: 'RECEIPT' | 'PAYROLL_DEDUCTION' | 'CASH_RETURN';
    settlement_note?: string | null;
    payroll_batch_id?: string | null;
  },
): Promise<CashAdvanceDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    await requireHrOrApproverRole(tx);

    const adv = await tx.cashAdvance.findFirst({
      where: { id: advanceId, company_id: ctx.companyId },
    });
    if (!adv) {
      throw new AppError('NOT_FOUND', 'Cash advance not found');
    }
    if (adv.status !== 'APPROVED' && adv.status !== 'PARTIALLY_SETTLED') {
      throw new AppError(
        'INVALID_TRANSITION',
        `Cannot settle cash advance in status '${adv.status}'`,
      );
    }

    const addAmount = toDecimal(input.settled_amount).toDecimalPlaces(
      4,
      Prisma.Decimal.ROUND_HALF_UP,
    );
    const remaining = adv.amount.minus(adv.settled_amount);
    if (addAmount.gt(remaining.plus(new Prisma.Decimal('0.01')))) {
      throw new AppError('VALIDATION_ERROR', 'Settlement amount exceeds remaining advance balance', {
        remaining: formatMoney(remaining),
        requested: formatMoney(addAmount),
      });
    }

    const newSettled = adv.settled_amount.plus(addAmount);
    const finalSettled = newSettled.gte(adv.amount) ? adv.amount : newSettled;
    const nextStatus: CashAdvanceStatus = finalSettled.gte(adv.amount)
      ? 'SETTLED'
      : 'PARTIALLY_SETTLED';

    const updated = await tx.cashAdvance.update({
      where: { id: adv.id },
      data: {
        settled_amount: finalSettled,
        status: nextStatus,
        settlement_method: input.settlement_method,
        settlement_note: input.settlement_note ?? null,
        payroll_batch_id: input.payroll_batch_id ?? adv.payroll_batch_id,
        ...(nextStatus === 'SETTLED' ? { settled_at: new Date() } : {}),
      },
      include: { employee: { select: { name: true } } },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'CashAdvance',
      entityId: updated.id,
      action: 'cash_advance.settle',
      beforeJson: {
        status: adv.status,
        settled_amount: formatMoney(adv.settled_amount),
      },
      afterJson: {
        status: updated.status,
        settled_amount: formatMoney(updated.settled_amount),
        settlement_method: input.settlement_method,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeCashAdvance(updated);
  });
}

// ---------------------------------------------------------------------------
// 3. Leave Requests
// ---------------------------------------------------------------------------

export interface LeaveRequestDto {
  id: string;
  company_id: string;
  request_no: string;
  employee_id: string;
  employee_name?: string;
  department_id: string;
  leave_type: LeaveType;
  start_date: string;
  end_date: string;
  days_count: string;
  reason: string | null;
  status: LeaveRequestStatus;
  reviewed_by_user_id: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  custom_fields: Prisma.JsonValue;
  created_at: string;
  updated_at: string;
}

function serializeLeaveRequest(row: {
  id: string;
  company_id: string;
  request_no: string;
  employee_id: string;
  employee?: { name: string };
  department_id: string;
  leave_type: LeaveType;
  start_date: Date;
  end_date: Date;
  days_count: Prisma.Decimal;
  reason: string | null;
  status: LeaveRequestStatus;
  reviewed_by_user_id: string | null;
  reviewed_at: Date | null;
  review_note: string | null;
  custom_fields: Prisma.JsonValue;
  created_at: Date;
  updated_at: Date;
}): LeaveRequestDto {
  return {
    id: row.id,
    company_id: row.company_id,
    request_no: row.request_no,
    employee_id: row.employee_id,
    ...(row.employee ? { employee_name: row.employee.name } : {}),
    department_id: row.department_id,
    leave_type: row.leave_type,
    start_date: row.start_date.toISOString(),
    end_date: row.end_date.toISOString(),
    days_count: row.days_count.toFixed(2),
    reason: row.reason,
    status: row.status,
    reviewed_by_user_id: row.reviewed_by_user_id,
    reviewed_at: row.reviewed_at ? row.reviewed_at.toISOString() : null,
    review_note: row.review_note,
    custom_fields: row.custom_fields,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

const LEAVE_SORT_FIELDS = new Set(['created_at', 'request_no', 'start_date', 'end_date', 'status']);

export async function listLeaveRequests(
  basePrisma: BasePrismaClient,
  query: ListQueryInput & { employee_id?: string },
): Promise<PaginatedResult<LeaveRequestDto>> {
  const ctx = requireTenantContext();
  const sortBy = LEAVE_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'created_at';
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const deptId = await resolveDepartmentFilter(tx, ctx.companyId, query.dept);
    const baseWhere: Prisma.LeaveRequestWhereInput = {
      company_id: ctx.companyId,
      ...(deptId ? { department_id: deptId } : {}),
      ...(query.employee_id ? { employee_id: query.employee_id } : {}),
      ...(query.q
        ? {
            OR: [
              { request_no: { contains: query.q, mode: 'insensitive' } },
              { reason: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const statusParam = (
      query.status ?? (query.tab && query.tab !== 'all' ? query.tab : undefined)
    )?.toUpperCase();
    const validStatuses = new Set<LeaveRequestStatus>([
      'PENDING',
      'APPROVED',
      'REJECTED',
      'CANCELLED',
    ]);
    const statusFilter =
      statusParam && validStatuses.has(statusParam as LeaveRequestStatus)
        ? (statusParam as LeaveRequestStatus)
        : undefined;

    const filteredWhere: Prisma.LeaveRequestWhereInput = {
      ...baseWhere,
      ...(statusFilter ? { status: statusFilter } : {}),
    };

    const [total, rows, pendingCount, approvedCount, rejectedCount, cancelledCount] =
      await Promise.all([
        tx.leaveRequest.count({ where: filteredWhere }),
        tx.leaveRequest.findMany({
          where: filteredWhere,
          include: { employee: { select: { name: true } } },
          orderBy: { [sortBy]: sortDir },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        tx.leaveRequest.count({ where: { ...baseWhere, status: 'PENDING' } }),
        tx.leaveRequest.count({ where: { ...baseWhere, status: 'APPROVED' } }),
        tx.leaveRequest.count({ where: { ...baseWhere, status: 'REJECTED' } }),
        tx.leaveRequest.count({ where: { ...baseWhere, status: 'CANCELLED' } }),
      ]);

    return {
      data: rows.map(serializeLeaveRequest),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: pendingCount + approvedCount + rejectedCount + cancelledCount,
          PENDING: pendingCount,
          APPROVED: approvedCount,
          REJECTED: rejectedCount,
          CANCELLED: cancelledCount,
        },
        aggregates: {
          approvedLeaves: approvedCount,
        },
      }),
    };
  });
}

function normalizeUtcDay(raw: string): Date {
  const ymd = raw.slice(0, 10);
  return new Date(`${ymd}T00:00:00.000Z`);
}

export async function createLeaveRequest(
  basePrisma: BasePrismaClient,
  input: {
    employee_id: string;
    department_id?: string;
    leave_type: LeaveType;
    start_date: string;
    end_date: string;
    days_count?: number;
    reason?: string | null;
    custom_fields?: Record<string, unknown>;
  },
): Promise<LeaveRequestDto> {
  const ctx = requireTenantContext();
  const startDate = normalizeUtcDay(input.start_date);
  const endDate = normalizeUtcDay(input.end_date);
  if (endDate.getTime() < startDate.getTime()) {
    throw new AppError('VALIDATION_ERROR', 'end_date cannot be earlier than start_date');
  }

  const computedDays = Math.round((endDate.getTime() - startDate.getTime()) / 86_400_000) + 1;
  const daysCount = input.days_count ?? computedDays;

  return runWithTenantDb(basePrisma, async (tx) => {
    const employee = await tx.employee.findFirst({
      where: { id: input.employee_id, company_id: ctx.companyId },
    });
    if (!employee) {
      throw new AppError('NOT_FOUND', 'Employee not found');
    }

    const deptId = input.department_id ?? employee.department_id;
    const dept = await tx.department.findFirst({
      where: { id: deptId, company_id: ctx.companyId },
      select: { id: true },
    });
    if (!dept) {
      throw new AppError('NOT_FOUND', 'Department not found');
    }

    const seq = (await tx.leaveRequest.count({ where: { company_id: ctx.companyId } })) + 1;
    const requestNo = `LVE-${new Date().getUTCFullYear()}-${String(seq).padStart(4, '0')}`;

    const created = await tx.leaveRequest.create({
      data: {
        company_id: ctx.companyId,
        request_no: requestNo,
        employee_id: employee.id,
        department_id: dept.id,
        leave_type: input.leave_type,
        start_date: startDate,
        end_date: endDate,
        days_count: new Prisma.Decimal(daysCount).toDecimalPlaces(2),
        reason: input.reason ?? null,
        status: 'PENDING',
        created_by_user_id: ctx.userId,
        custom_fields: (input.custom_fields ?? {}) as Prisma.InputJsonValue,
      },
      include: { employee: { select: { name: true } } },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'LeaveRequest',
      entityId: created.id,
      action: 'leave_request.create',
      afterJson: {
        request_no: created.request_no,
        employee_id: created.employee_id,
        leave_type: created.leave_type,
        start_date: created.start_date.toISOString(),
        end_date: created.end_date.toISOString(),
        days_count: created.days_count.toFixed(2),
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeLeaveRequest(created);
  });
}

export async function decideLeaveRequest(
  basePrisma: BasePrismaClient,
  leaveId: string,
  decision: 'APPROVED' | 'REJECTED',
  note?: string | null,
): Promise<LeaveRequestDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    await requireHrOrApproverRole(tx);

    const existing = await tx.leaveRequest.findFirst({
      where: { id: leaveId, company_id: ctx.companyId },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Leave request not found');
    }
    if (existing.status !== 'PENDING') {
      throw new AppError(
        'INVALID_TRANSITION',
        `Cannot ${decision.toLowerCase()} leave request in status '${existing.status}'`,
      );
    }

    const updated = await tx.leaveRequest.update({
      where: { id: existing.id },
      data: {
        status: decision,
        reviewed_by_user_id: ctx.userId,
        reviewed_at: new Date(),
        review_note: note ?? null,
      },
      include: { employee: { select: { name: true } } },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'LeaveRequest',
      entityId: updated.id,
      action: decision === 'APPROVED' ? 'leave_request.approve' : 'leave_request.reject',
      beforeJson: { status: existing.status },
      afterJson: { status: updated.status, review_note: note ?? null },
      ipAddress: ctx.ipAddress,
    });

    return serializeLeaveRequest(updated);
  });
}
