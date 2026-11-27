import {
  BankMatchStatus,
  ChangeOrderStatus,
  Prisma,
} from '../generated/prisma/client.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import {
  computeBaseAmount,
  formatMoney,
  formatRate,
  toDecimal,
} from '../lib/money.js';
import {
  buildPaginationMeta,
  type ListQueryInput,
  type PaginatedResult,
} from '../lib/pagination.js';
import {
  applyColumnMapping,
  extractRowsFromPayload,
  scalarToTrimmedString,
  type TabularFormat,
} from '../lib/tabular-import.js';
import { allocateNextSequence } from './admin-studio.service.js';
import { recordAuditLog } from './audit.service.js';
import { getBudgetLineAvailability } from './budget.service.js';

// ==========================================
// 1. Commitment Change Orders
// ==========================================

export interface ChangeOrderDto {
  id: string;
  company_id: string;
  change_order_no: string;
  commitment_id: string;
  delta_amount: string;
  delta_base_amount: string;
  currency_code: string;
  exchange_rate_to_base: string;
  base_currency_code: string;
  reason: string;
  status: ChangeOrderStatus;
  over_budget_justification: string | null;
  requested_by_user_id: string | null;
  approved_by_user_id: string | null;
  approved_at: string | null;
  rejected_by_user_id: string | null;
  rejected_at: string | null;
  rejection_reason: string | null;
  created_at: string;
  updated_at: string;
}

function serializeChangeOrder(row: {
  id: string;
  company_id: string;
  change_order_no: string;
  commitment_id: string;
  delta_amount: Prisma.Decimal;
  delta_base_amount: Prisma.Decimal;
  currency_code: string;
  exchange_rate_to_base: Prisma.Decimal;
  base_currency_code: string;
  reason: string;
  status: ChangeOrderStatus;
  over_budget_justification: string | null;
  requested_by_user_id: string | null;
  approved_by_user_id: string | null;
  approved_at: Date | null;
  rejected_by_user_id: string | null;
  rejected_at: Date | null;
  rejection_reason: string | null;
  created_at: Date;
  updated_at: Date;
}): ChangeOrderDto {
  return {
    id: row.id,
    company_id: row.company_id,
    change_order_no: row.change_order_no,
    commitment_id: row.commitment_id,
    delta_amount: formatMoney(row.delta_amount),
    delta_base_amount: formatMoney(row.delta_base_amount),
    currency_code: row.currency_code,
    exchange_rate_to_base: formatRate(row.exchange_rate_to_base),
    base_currency_code: row.base_currency_code,
    reason: row.reason,
    status: row.status,
    over_budget_justification: row.over_budget_justification,
    requested_by_user_id: row.requested_by_user_id,
    approved_by_user_id: row.approved_by_user_id,
    approved_at: row.approved_at ? row.approved_at.toISOString() : null,
    rejected_by_user_id: row.rejected_by_user_id,
    rejected_at: row.rejected_at ? row.rejected_at.toISOString() : null,
    rejection_reason: row.rejection_reason,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

const CHANGE_ORDER_SORT_FIELDS = new Set(['created_at', 'change_order_no', 'status', 'delta_base_amount']);

export async function listChangeOrders(
  basePrisma: BasePrismaClient,
  query: ListQueryInput & { commitment_id?: string },
): Promise<PaginatedResult<ChangeOrderDto>> {
  const ctx = requireTenantContext();
  const sortBy = CHANGE_ORDER_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'created_at';
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const baseWhere: Prisma.ChangeOrderWhereInput = {
      company_id: ctx.companyId,
      ...(query.commitment_id ? { commitment_id: query.commitment_id } : {}),
      ...(query.q
        ? {
            OR: [
              { change_order_no: { contains: query.q, mode: 'insensitive' } },
              { reason: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const statusParam = (query.status ?? (query.tab && query.tab !== 'all' ? query.tab : undefined))?.toUpperCase();
    const validStatus =
      statusParam === 'PENDING' || statusParam === 'APPROVED' || statusParam === 'REJECTED'
        ? statusParam
        : undefined;

    const filteredWhere: Prisma.ChangeOrderWhereInput = {
      ...baseWhere,
      ...(validStatus ? { status: validStatus } : {}),
    };

    const [total, rows, pendingCount, approvedCount, rejectedCount, approvedSum] = await Promise.all([
      tx.changeOrder.count({ where: filteredWhere }),
      tx.changeOrder.findMany({
        where: filteredWhere,
        orderBy: { [sortBy]: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.changeOrder.count({ where: { ...baseWhere, status: 'PENDING' } }),
      tx.changeOrder.count({ where: { ...baseWhere, status: 'APPROVED' } }),
      tx.changeOrder.count({ where: { ...baseWhere, status: 'REJECTED' } }),
      tx.changeOrder.aggregate({
        where: { ...baseWhere, status: 'APPROVED' },
        _sum: { delta_base_amount: true },
      }),
    ]);

    return {
      data: rows.map(serializeChangeOrder),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: pendingCount + approvedCount + rejectedCount,
          PENDING: pendingCount,
          APPROVED: approvedCount,
          REJECTED: rejectedCount,
        },
        aggregates: {
          totalApprovedDeltaBase: formatMoney(approvedSum._sum.delta_base_amount ?? new Prisma.Decimal(0)),
        },
      }),
    };
  });
}

export async function createChangeOrder(
  basePrisma: BasePrismaClient,
  input: {
    commitment_id: string;
    delta_amount: string;
    reason: string;
    over_budget_justification?: string | null;
  },
): Promise<ChangeOrderDto> {
  const ctx = requireTenantContext();
  const deltaAmt = toDecimal(input.delta_amount).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
  if (deltaAmt.eq(0)) {
    throw new AppError('VALIDATION_ERROR', 'Change order delta_amount must be non-zero');
  }

  return runWithTenantDb(basePrisma, async (tx) => {
    const commitment = await tx.commitment.findFirst({
      where: { id: input.commitment_id, company_id: ctx.companyId },
    });
    if (!commitment) {
      throw new AppError('NOT_FOUND', 'Commitment not found');
    }
    if (commitment.status === 'CANCELLED') {
      throw new AppError('INVALID_TRANSITION', 'Cannot create change order for a cancelled commitment');
    }

    const nextTotal = commitment.total_amount.plus(deltaAmt);
    if (nextTotal.lt(0)) {
      throw new AppError('VALIDATION_ERROR', 'Change order cannot reduce commitment total below zero');
    }

    const deltaBase = computeBaseAmount(deltaAmt, commitment.exchange_rate_to_base);
    const existingCount = await tx.changeOrder.count({ where: { company_id: ctx.companyId } });
    const changeOrderNo = await allocateNextSequence(
      tx,
      ctx.companyId,
      'CHANGE_ORDER',
      'CO',
      existingCount,
    );

    const created = await tx.changeOrder.create({
      data: {
        company_id: ctx.companyId,
        change_order_no: changeOrderNo,
        commitment_id: commitment.id,
        delta_amount: deltaAmt,
        delta_base_amount: deltaBase,
        currency_code: commitment.currency_code,
        exchange_rate_to_base: commitment.exchange_rate_to_base,
        base_currency_code: commitment.base_currency_code,
        reason: input.reason,
        status: 'PENDING',
        over_budget_justification: input.over_budget_justification ?? null,
        requested_by_user_id: ctx.userId,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'ChangeOrder',
      entityId: created.id,
      action: 'change_order.create',
      afterJson: {
        change_order_no: created.change_order_no,
        commitment_id: commitment.id,
        delta_amount: formatMoney(created.delta_amount),
        delta_base_amount: formatMoney(created.delta_base_amount),
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeChangeOrder(created);
  });
}

export async function approveChangeOrder(
  basePrisma: BasePrismaClient,
  changeOrderId: string,
  input?: { over_budget_justification?: string | null },
): Promise<ChangeOrderDto> {
  const ctx = requireTenantContext();
  if (
    ctx.role !== 'DEVELOPER_ADMIN' &&
    ctx.role !== 'COMPANY_OWNER' &&
    ctx.role !== 'FINANCE_OFFICER'
  ) {
    throw new AppError(
      'FORBIDDEN',
      'Only Finance Officer, Company Owner, or Developer Admin can approve change orders',
    );
  }

  return runWithTenantDb(basePrisma, async (tx) => {
    const [co, member] = await Promise.all([
      tx.changeOrder.findFirst({
        where: { id: changeOrderId, company_id: ctx.companyId },
      }),
      tx.companyMember.findFirst({
        where: { company_id: ctx.companyId, user_id: ctx.userId, is_active: true },
      }),
    ]);

    if (!co) {
      throw new AppError('NOT_FOUND', 'Change order not found');
    }
    if (co.status !== 'PENDING') {
      throw new AppError('INVALID_TRANSITION', `Cannot approve change order in status '${co.status}'`);
    }
    if (!member) {
      throw new AppError('FORBIDDEN', 'Active company membership required');
    }

    if (co.delta_base_amount.gt(0) && member.approval_limit_base.lt(co.delta_base_amount)) {
      throw new AppError('FORBIDDEN', 'Change order delta exceeds your server-enforced approval limit', {
        approvalLimitBase: formatMoney(member.approval_limit_base),
        deltaBase: formatMoney(co.delta_base_amount),
      });
    }

    const commitment = await tx.commitment.findFirst({
      where: { id: co.commitment_id, company_id: ctx.companyId },
    });
    if (!commitment || commitment.status === 'CANCELLED') {
      throw new AppError('INVALID_TRANSITION', 'Linked commitment is missing or cancelled');
    }

    const payments = await tx.payment.findMany({
      where: { company_id: ctx.companyId, commitment_id: commitment.id, status: 'POSTED' },
      select: { payment_type: true, total_amount: true },
    });
    const netPaid = payments.reduce(
      (acc, p) => (p.payment_type === 'STANDARD' ? acc.plus(p.total_amount) : acc.minus(p.total_amount)),
      new Prisma.Decimal(0),
    );

    const nextTotal = commitment.total_amount.plus(co.delta_amount);
    const nextSubtotal = commitment.subtotal_amount.plus(co.delta_amount);
    const nextBase = commitment.base_amount.plus(co.delta_base_amount);

    if (nextTotal.lt(netPaid)) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Change order cannot reduce commitment total below already posted payments',
        {
          alreadyPaid: formatMoney(netPaid),
          resultingTotal: formatMoney(nextTotal),
        },
      );
    }

    // Re-evaluate budget guardrail when increasing commitment amount
    let justification =
      input?.over_budget_justification !== undefined
        ? input.over_budget_justification
        : co.over_budget_justification;

    if (commitment.budget_line_id && co.delta_base_amount.gt(0)) {
      const { line, metrics } = await getBudgetLineAvailability(
        tx,
        ctx.companyId,
        commitment.budget_line_id,
      );
      if (co.delta_base_amount.gt(metrics.availableBase)) {
        const mode = line.effective_guardrail_mode;
        if (mode === 'HARD_BLOCK') {
          throw new AppError(
            'BUDGET_HARD_BLOCK',
            'Change order delta exceeds available budget under HARD_BLOCK guardrail',
            {
              budgetLineId: line.id,
              availableBase: formatMoney(metrics.availableBase),
              requestedDeltaBase: formatMoney(co.delta_base_amount),
            },
          );
        }
        if (!justification || justification.trim().length === 0) {
          throw new AppError(
            'VALIDATION_ERROR',
            'over_budget_justification is required when change order exceeds available budget under SOFT_WARNING',
            {
              availableBase: formatMoney(metrics.availableBase),
              requestedDeltaBase: formatMoney(co.delta_base_amount),
            },
          );
        }
        justification = justification.trim();
      }
    }

    const nextCommitmentStatus = netPaid.gte(nextTotal)
      ? 'COMPLETED'
      : netPaid.gt(0)
        ? 'PARTIALLY_PAID'
        : 'ACTIVE';

    await tx.commitment.update({
      where: { id: commitment.id },
      data: {
        subtotal_amount: nextSubtotal,
        total_amount: nextTotal,
        base_amount: nextBase,
        status: nextCommitmentStatus,
      },
    });

    const now = new Date();
    const updatedCo = await tx.changeOrder.update({
      where: { id: co.id },
      data: {
        status: 'APPROVED',
        over_budget_justification: justification ?? null,
        approved_by_user_id: ctx.userId,
        approved_at: now,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'ChangeOrder',
      entityId: updatedCo.id,
      action: 'change_order.approve',
      beforeJson: {
        status: co.status,
        commitment_total: formatMoney(commitment.total_amount),
        commitment_base: formatMoney(commitment.base_amount),
      },
      afterJson: {
        status: updatedCo.status,
        commitment_total: formatMoney(nextTotal),
        commitment_base: formatMoney(nextBase),
        delta_amount: formatMoney(co.delta_amount),
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeChangeOrder(updatedCo);
  });
}

export async function rejectChangeOrder(
  basePrisma: BasePrismaClient,
  changeOrderId: string,
  input: { reason: string },
): Promise<ChangeOrderDto> {
  const ctx = requireTenantContext();
  if (ctx.role === 'MEMBER') {
    throw new AppError('FORBIDDEN', 'Members cannot reject change orders');
  }

  return runWithTenantDb(basePrisma, async (tx) => {
    const co = await tx.changeOrder.findFirst({
      where: { id: changeOrderId, company_id: ctx.companyId },
    });
    if (!co) {
      throw new AppError('NOT_FOUND', 'Change order not found');
    }
    if (co.status !== 'PENDING') {
      throw new AppError('INVALID_TRANSITION', `Cannot reject change order in status '${co.status}'`);
    }

    const updated = await tx.changeOrder.update({
      where: { id: co.id },
      data: {
        status: 'REJECTED',
        rejected_by_user_id: ctx.userId,
        rejected_at: new Date(),
        rejection_reason: input.reason,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'ChangeOrder',
      entityId: updated.id,
      action: 'change_order.reject',
      beforeJson: { status: co.status },
      afterJson: { status: updated.status, rejection_reason: input.reason },
      ipAddress: ctx.ipAddress,
    });

    return serializeChangeOrder(updated);
  });
}

// ==========================================
// 2. Bank Statement Matching / Reconciliation
// ==========================================

export interface BankStatementBatchDto {
  id: string;
  company_id: string;
  batch_no: string;
  bank_name: string;
  account_no: string | null;
  filename: string;
  currency_code: string;
  statement_from: string | null;
  statement_to: string | null;
  total_lines: number;
  matched_lines: number;
  total_amount: string;
  uploaded_by_user_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface BankPaymentSummaryDto {
  id: string;
  voucher_no: string;
  bank_reference: string | null;
  total_amount: string;
  currency_code: string;
  paid_at: string;
  payee_name: string | null;
}

export interface BankStatementLineDto {
  id: string;
  company_id: string;
  batch_id: string;
  line_no: number;
  statement_date: string;
  reference: string | null;
  description: string;
  amount: string;
  currency_code: string;
  matched_payment_id: string | null;
  suggested_payment_id: string | null;
  match_status: BankMatchStatus;
  match_confidence: string | null;
  matched_by_user_id: string | null;
  matched_at: string | null;
  matched_payment?: BankPaymentSummaryDto | null;
  suggested_payment?: BankPaymentSummaryDto | null;
  created_at: string;
  updated_at: string;
}

function serializeBankBatch(row: {
  id: string;
  company_id: string;
  batch_no: string;
  bank_name: string;
  account_no: string | null;
  filename: string;
  currency_code: string;
  statement_from: Date | null;
  statement_to: Date | null;
  total_lines: number;
  matched_lines: number;
  total_amount: Prisma.Decimal;
  uploaded_by_user_id: string | null;
  created_at: Date;
  updated_at: Date;
}): BankStatementBatchDto {
  return {
    id: row.id,
    company_id: row.company_id,
    batch_no: row.batch_no,
    bank_name: row.bank_name,
    account_no: row.account_no,
    filename: row.filename,
    currency_code: row.currency_code,
    statement_from: row.statement_from ? row.statement_from.toISOString() : null,
    statement_to: row.statement_to ? row.statement_to.toISOString() : null,
    total_lines: row.total_lines,
    matched_lines: row.matched_lines,
    total_amount: formatMoney(row.total_amount),
    uploaded_by_user_id: row.uploaded_by_user_id,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function serializePaymentSummary(
  p: {
    id: string;
    voucher_no: string;
    bank_reference: string | null;
    total_amount: Prisma.Decimal;
    currency_code: string;
    paid_at: Date;
    payee?: { name: string } | null;
  } | null,
): BankPaymentSummaryDto | null {
  if (!p) return null;
  return {
    id: p.id,
    voucher_no: p.voucher_no,
    bank_reference: p.bank_reference,
    total_amount: formatMoney(p.total_amount),
    currency_code: p.currency_code,
    paid_at: p.paid_at.toISOString(),
    payee_name: p.payee?.name ?? null,
  };
}

function serializeBankLine(row: {
  id: string;
  company_id: string;
  batch_id: string;
  line_no: number;
  statement_date: Date;
  reference: string | null;
  description: string;
  amount: Prisma.Decimal;
  currency_code: string;
  matched_payment_id: string | null;
  suggested_payment_id: string | null;
  match_status: BankMatchStatus;
  match_confidence: Prisma.Decimal | null;
  matched_by_user_id: string | null;
  matched_at: Date | null;
  matched_payment?: Parameters<typeof serializePaymentSummary>[0];
  suggested_payment?: Parameters<typeof serializePaymentSummary>[0];
  created_at: Date;
  updated_at: Date;
}): BankStatementLineDto {
  return {
    id: row.id,
    company_id: row.company_id,
    batch_id: row.batch_id,
    line_no: row.line_no,
    statement_date: row.statement_date.toISOString(),
    reference: row.reference,
    description: row.description,
    amount: formatMoney(row.amount),
    currency_code: row.currency_code,
    matched_payment_id: row.matched_payment_id,
    suggested_payment_id: row.suggested_payment_id,
    match_status: row.match_status,
    match_confidence: row.match_confidence ? row.match_confidence.toFixed(2) : null,
    matched_by_user_id: row.matched_by_user_id,
    matched_at: row.matched_at ? row.matched_at.toISOString() : null,
    ...(row.matched_payment !== undefined
      ? { matched_payment: serializePaymentSummary(row.matched_payment) }
      : {}),
    ...(row.suggested_payment !== undefined
      ? { suggested_payment: serializePaymentSummary(row.suggested_payment) }
      : {}),
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export async function listBankBatches(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<BankStatementBatchDto>> {
  const ctx = requireTenantContext();
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const where: Prisma.BankStatementBatchWhereInput = {
      company_id: ctx.companyId,
      ...(query.currency ? { currency_code: query.currency.toUpperCase() } : {}),
      ...(query.q
        ? {
            OR: [
              { batch_no: { contains: query.q, mode: 'insensitive' } },
              { bank_name: { contains: query.q, mode: 'insensitive' } },
              { filename: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [total, rows, allCount, agg] = await Promise.all([
      tx.bankStatementBatch.count({ where }),
      tx.bankStatementBatch.findMany({
        where,
        orderBy: { created_at: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.bankStatementBatch.count({ where: { company_id: ctx.companyId } }),
      tx.bankStatementBatch.aggregate({
        where,
        _sum: { total_amount: true, total_lines: true, matched_lines: true },
      }),
    ]);

    return {
      data: rows.map(serializeBankBatch),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: { all: allCount },
        aggregates: {
          totalAmount: formatMoney(agg._sum.total_amount ?? new Prisma.Decimal(0)),
          totalLines: agg._sum.total_lines ?? 0,
          matchedLines: agg._sum.matched_lines ?? 0,
        },
      }),
    };
  });
}

export async function createBankBatch(
  basePrisma: BasePrismaClient,
  input: {
    bank_name: string;
    account_no?: string | null;
    filename: string;
    currency_code?: string;
    source_format?: TabularFormat;
    lines?: Array<{
      statement_date: string;
      reference?: string | null;
      description: string;
      amount: string;
      currency_code?: string;
    }>;
    csv_text?: string;
    content_base64?: string;
    file_bytes?: Uint8Array;
  },
): Promise<{ batch: BankStatementBatchDto; lines: BankStatementLineDto[] }> {
  const ctx = requireTenantContext();
  if (
    ctx.role !== 'DEVELOPER_ADMIN' &&
    ctx.role !== 'COMPANY_OWNER' &&
    ctx.role !== 'FINANCE_OFFICER'
  ) {
    throw new AppError(
      'FORBIDDEN',
      'Only Finance Officer, Company Owner, or Developer Admin can upload bank statements',
    );
  }

  let rawLines: Array<{
    statement_date: string;
    reference: string | null;
    description: string;
    amount: Prisma.Decimal;
    currency_code?: string;
  }> = [];

  if (input.lines) {
    rawLines = input.lines.map((l) => ({
      statement_date: l.statement_date,
      reference: l.reference ?? null,
      description: l.description,
      amount: toDecimal(l.amount).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP),
      currency_code: l.currency_code?.toUpperCase(),
    }));
  } else {
    const extracted = await extractRowsFromPayload({
      filename: input.filename,
      source_format: input.source_format,
      csv_text: input.csv_text,
      content_base64: input.content_base64,
      file_bytes: input.file_bytes,
    });
    rawLines = extracted.rows.map((r, idx) => {
      const m = applyColumnMapping(r);
      const dateStr = scalarToTrimmedString(m['statement_date'] ?? m['date'] ?? m['txn_date']);
      const desc = scalarToTrimmedString(m['description'] ?? m['memo'] ?? m['narrative']);
      const amtRaw = scalarToTrimmedString(m['amount'] ?? m['debit'] ?? m['value']);
      const refStr = scalarToTrimmedString(m['reference'] ?? m['ref'] ?? m['bank_reference']);
      const currStr = scalarToTrimmedString(m['currency_code'] ?? m['currency']);

      if (!dateStr || Number.isNaN(Date.parse(dateStr)) || !desc || !amtRaw) {
        throw new AppError(
          'VALIDATION_ERROR',
          `Invalid bank statement row ${idx + 1}: statement_date, description, and amount are required`,
        );
      }

      return {
        statement_date: dateStr,
        reference: refStr.length > 0 ? refStr : null,
        description: desc,
        amount: toDecimal(amtRaw).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP),
        currency_code: currStr.length > 0 ? currStr.toUpperCase() : undefined,
      };
    });
  }

  if (rawLines.length === 0) {
    throw new AppError('VALIDATION_ERROR', 'Bank statement contains no lines');
  }

  return runWithTenantDb(basePrisma, async (tx) => {
    const baseCurrency = await tx.currency.findFirst({
      where: { company_id: ctx.companyId, is_base: true },
    });
    const batchCurrency = (input.currency_code ?? baseCurrency?.code ?? 'USD').toUpperCase();

    const existingCount = await tx.bankStatementBatch.count({ where: { company_id: ctx.companyId } });
    const batchNo = await allocateNextSequence(
      tx,
      ctx.companyId,
      'BANK_STATEMENT_BATCH',
      'BSB',
      existingCount,
    );

    const dates = rawLines.map((l) => new Date(l.statement_date)).sort((a, b) => a.getTime() - b.getTime());
    const totalAmount = rawLines.reduce((acc, l) => acc.plus(l.amount), new Prisma.Decimal(0));

    const batch = await tx.bankStatementBatch.create({
      data: {
        company_id: ctx.companyId,
        batch_no: batchNo,
        bank_name: input.bank_name,
        account_no: input.account_no ?? null,
        filename: input.filename,
        currency_code: batchCurrency,
        statement_from: dates[0] ?? null,
        statement_to: dates[dates.length - 1] ?? null,
        total_lines: rawLines.length,
        matched_lines: 0,
        total_amount: totalAmount,
        uploaded_by_user_id: ctx.userId,
      },
    });

    const createdLines = [];
    for (let idx = 0; idx < rawLines.length; idx += 1) {
      const item = rawLines[idx]!;
      const line = await tx.bankStatementLine.create({
        data: {
          company_id: ctx.companyId,
          batch_id: batch.id,
          line_no: idx + 1,
          statement_date: new Date(item.statement_date),
          reference: item.reference,
          description: item.description,
          amount: item.amount,
          currency_code: item.currency_code ?? batchCurrency,
          match_status: 'UNMATCHED',
        },
      });
      createdLines.push(line);
    }

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'BankStatementBatch',
      entityId: batch.id,
      action: 'reconciliation_batch.create',
      afterJson: {
        batch_no: batch.batch_no,
        bank_name: batch.bank_name,
        total_lines: batch.total_lines,
        total_amount: formatMoney(batch.total_amount),
      },
      ipAddress: ctx.ipAddress,
    });

    return {
      batch: serializeBankBatch(batch),
      lines: createdLines.map((l) => serializeBankLine(l)),
    };
  });
}

const BANK_LINE_SORT_FIELDS = new Set(['statement_date', 'line_no', 'amount', 'match_status', 'created_at']);

export async function listBankLines(
  basePrisma: BasePrismaClient,
  query: ListQueryInput & { batch_id?: string },
): Promise<PaginatedResult<BankStatementLineDto>> {
  const ctx = requireTenantContext();
  const sortBy = BANK_LINE_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'statement_date';
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const baseWhere: Prisma.BankStatementLineWhereInput = {
      company_id: ctx.companyId,
      ...(query.batch_id ? { batch_id: query.batch_id } : {}),
      ...(query.currency ? { currency_code: query.currency.toUpperCase() } : {}),
      ...(query.q
        ? {
            OR: [
              { reference: { contains: query.q, mode: 'insensitive' } },
              { description: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const statusParam = (query.status ?? (query.tab && query.tab !== 'all' ? query.tab : undefined))?.toUpperCase();
    const validStatus =
      statusParam === 'UNMATCHED' || statusParam === 'SUGGESTED' || statusParam === 'MATCHED'
        ? statusParam
        : undefined;

    const filteredWhere: Prisma.BankStatementLineWhereInput = {
      ...baseWhere,
      ...(validStatus ? { match_status: validStatus } : {}),
    };

    const [
      total,
      rows,
      unmatchedCount,
      suggestedCount,
      matchedCount,
      totalSum,
      matchedSum,
      unmatchedSum,
    ] = await Promise.all([
      tx.bankStatementLine.count({ where: filteredWhere }),
      tx.bankStatementLine.findMany({
        where: filteredWhere,
        include: {
          matched_payment: {
            select: {
              id: true,
              voucher_no: true,
              bank_reference: true,
              total_amount: true,
              currency_code: true,
              paid_at: true,
              payee: { select: { name: true } },
            },
          },
          suggested_payment: {
            select: {
              id: true,
              voucher_no: true,
              bank_reference: true,
              total_amount: true,
              currency_code: true,
              paid_at: true,
              payee: { select: { name: true } },
            },
          },
        },
        orderBy: { [sortBy]: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.bankStatementLine.count({ where: { ...baseWhere, match_status: 'UNMATCHED' } }),
      tx.bankStatementLine.count({ where: { ...baseWhere, match_status: 'SUGGESTED' } }),
      tx.bankStatementLine.count({ where: { ...baseWhere, match_status: 'MATCHED' } }),
      tx.bankStatementLine.aggregate({ where: baseWhere, _sum: { amount: true } }),
      tx.bankStatementLine.aggregate({
        where: { ...baseWhere, match_status: 'MATCHED' },
        _sum: { amount: true },
      }),
      tx.bankStatementLine.aggregate({
        where: { ...baseWhere, match_status: { not: 'MATCHED' } },
        _sum: { amount: true },
      }),
    ]);

    return {
      data: rows.map((r) => serializeBankLine(r)),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: unmatchedCount + suggestedCount + matchedCount,
          UNMATCHED: unmatchedCount,
          SUGGESTED: suggestedCount,
          MATCHED: matchedCount,
        },
        aggregates: {
          totalAmount: formatMoney(totalSum._sum.amount ?? new Prisma.Decimal(0)),
          matchedAmount: formatMoney(matchedSum._sum.amount ?? new Prisma.Decimal(0)),
          unmatchedAmount: formatMoney(unmatchedSum._sum.amount ?? new Prisma.Decimal(0)),
        },
      }),
    };
  });
}

export async function suggestBankMatches(
  basePrisma: BasePrismaClient,
  input?: { batch_id?: string },
): Promise<{
  evaluated: number;
  suggested: number;
  suggestions: Array<{
    line_id: string;
    suggested_payment_id: string;
    confidence: string;
    voucher_no: string;
  }>;
}> {
  const ctx = requireTenantContext();

  return runWithTenantDb(basePrisma, async (tx) => {
    const [lines, payments, alreadyMatchedLines] = await Promise.all([
      tx.bankStatementLine.findMany({
        where: {
          company_id: ctx.companyId,
          match_status: { in: ['UNMATCHED', 'SUGGESTED'] },
          ...(input?.batch_id ? { batch_id: input.batch_id } : {}),
        },
        orderBy: { statement_date: 'asc' },
      }),
      tx.payment.findMany({
        where: {
          company_id: ctx.companyId,
          status: 'POSTED',
          payment_type: 'STANDARD',
        },
        select: {
          id: true,
          voucher_no: true,
          bank_reference: true,
          total_amount: true,
          currency_code: true,
          paid_at: true,
        },
      }),
      tx.bankStatementLine.findMany({
        where: {
          company_id: ctx.companyId,
          match_status: 'MATCHED',
          matched_payment_id: { not: null },
        },
        select: { matched_payment_id: true },
      }),
    ]);

    const usedPaymentIds = new Set(
      alreadyMatchedLines
        .map((l) => l.matched_payment_id)
        .filter((id): id is string => Boolean(id)),
    );

    const suggestions: Array<{
      line_id: string;
      suggested_payment_id: string;
      confidence: string;
      voucher_no: string;
    }> = [];

    for (const line of lines) {
      let bestPayment: (typeof payments)[number] | null = null;
      let bestScore = 0;

      const lineRef = (line.reference ?? '').trim().toLowerCase();
      const lineDesc = line.description.toLowerCase();

      for (const p of payments) {
        if (usedPaymentIds.has(p.id)) continue;
        if (p.currency_code.toUpperCase() !== line.currency_code.toUpperCase()) continue;

        let score = 0;
        const diff = p.total_amount.minus(line.amount).abs();
        if (diff.lte(new Prisma.Decimal('0.01'))) {
          score += 55;
        } else if (
          line.amount.gt(0) &&
          diff.div(line.amount).lte(new Prisma.Decimal('0.02'))
        ) {
          score += 25;
        } else {
          continue;
        }

        const pRef = (p.bank_reference ?? '').trim().toLowerCase();
        const pVoucher = p.voucher_no.trim().toLowerCase();
        if (pRef.length > 0 && (lineRef === pRef || lineDesc.includes(pRef))) {
          score += 35;
        } else if (lineRef.length > 0 && (lineRef.includes(pVoucher) || pVoucher.includes(lineRef))) {
          score += 30;
        } else if (lineDesc.includes(pVoucher)) {
          score += 25;
        }

        const daysApart = Math.abs(line.statement_date.getTime() - p.paid_at.getTime()) / (1000 * 3600 * 24);
        if (daysApart <= 3) {
          score += 10;
        } else if (daysApart <= 7) {
          score += 5;
        }

        if (score > bestScore) {
          bestScore = score;
          bestPayment = p;
        }
      }

      if (bestPayment && bestScore >= 55) {
        const clampedScore = Math.min(100, bestScore);
        usedPaymentIds.add(bestPayment.id);
        await tx.bankStatementLine.update({
          where: { id: line.id },
          data: {
            suggested_payment_id: bestPayment.id,
            match_status: 'SUGGESTED',
            match_confidence: new Prisma.Decimal(clampedScore),
          },
        });
        suggestions.push({
          line_id: line.id,
          suggested_payment_id: bestPayment.id,
          confidence: clampedScore.toFixed(2),
          voucher_no: bestPayment.voucher_no,
        });
      }
    }

    return {
      evaluated: lines.length,
      suggested: suggestions.length,
      suggestions,
    };
  });
}

async function syncBatchMatchedCount(tx: Prisma.TransactionClient, batchId: string): Promise<void> {
  const matchedCount = await tx.bankStatementLine.count({
    where: { batch_id: batchId, match_status: 'MATCHED' },
  });
  await tx.bankStatementBatch.update({
    where: { id: batchId },
    data: { matched_lines: matchedCount },
  });
}

export async function matchBankLine(
  basePrisma: BasePrismaClient,
  lineId: string,
  input: { payment_id: string },
): Promise<BankStatementLineDto> {
  const ctx = requireTenantContext();
  if (
    ctx.role !== 'DEVELOPER_ADMIN' &&
    ctx.role !== 'COMPANY_OWNER' &&
    ctx.role !== 'FINANCE_OFFICER'
  ) {
    throw new AppError(
      'FORBIDDEN',
      'Only Finance Officer, Company Owner, or Developer Admin can match bank statement lines',
    );
  }

  return runWithTenantDb(basePrisma, async (tx) => {
    const [line, payment, existingMatch] = await Promise.all([
      tx.bankStatementLine.findFirst({ where: { id: lineId, company_id: ctx.companyId } }),
      tx.payment.findFirst({
        where: { id: input.payment_id, company_id: ctx.companyId },
        select: {
          id: true,
          voucher_no: true,
          bank_reference: true,
          status: true,
        },
      }),
      tx.bankStatementLine.findFirst({
        where: {
          company_id: ctx.companyId,
          matched_payment_id: input.payment_id,
          match_status: 'MATCHED',
          id: { not: lineId },
        },
      }),
    ]);

    if (!line) {
      throw new AppError('NOT_FOUND', 'Bank statement line not found');
    }
    if (!payment || payment.status !== 'POSTED') {
      throw new AppError('NOT_FOUND', 'Posted payment not found');
    }
    if (existingMatch) {
      throw new AppError('CONFLICT', 'Payment is already matched to another bank statement line');
    }

    const now = new Date();
    const updated = await tx.bankStatementLine.update({
      where: { id: line.id },
      data: {
        matched_payment_id: payment.id,
        suggested_payment_id: payment.id,
        match_status: 'MATCHED',
        match_confidence: new Prisma.Decimal('100.00'),
        matched_by_user_id: ctx.userId,
        matched_at: now,
      },
      include: {
        matched_payment: {
          select: {
            id: true,
            voucher_no: true,
            bank_reference: true,
            total_amount: true,
            currency_code: true,
            paid_at: true,
            payee: { select: { name: true } },
          },
        },
      },
    });

    if (!payment.bank_reference && line.reference) {
      await tx.payment.update({
        where: { id: payment.id },
        data: { bank_reference: line.reference },
      });
    }

    await syncBatchMatchedCount(tx, line.batch_id);

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'BankStatementLine',
      entityId: updated.id,
      action: 'reconciliation_line.match',
      beforeJson: {
        match_status: line.match_status,
        matched_payment_id: line.matched_payment_id,
      },
      afterJson: {
        match_status: updated.match_status,
        matched_payment_id: payment.id,
        voucher_no: payment.voucher_no,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeBankLine(updated);
  });
}

export async function unmatchBankLine(
  basePrisma: BasePrismaClient,
  lineId: string,
): Promise<BankStatementLineDto> {
  const ctx = requireTenantContext();
  if (
    ctx.role !== 'DEVELOPER_ADMIN' &&
    ctx.role !== 'COMPANY_OWNER' &&
    ctx.role !== 'FINANCE_OFFICER'
  ) {
    throw new AppError(
      'FORBIDDEN',
      'Only Finance Officer, Company Owner, or Developer Admin can unmatch bank statement lines',
    );
  }

  return runWithTenantDb(basePrisma, async (tx) => {
    const line = await tx.bankStatementLine.findFirst({
      where: { id: lineId, company_id: ctx.companyId },
    });
    if (!line) {
      throw new AppError('NOT_FOUND', 'Bank statement line not found');
    }

    const updated = await tx.bankStatementLine.update({
      where: { id: line.id },
      data: {
        matched_payment_id: null,
        suggested_payment_id: null,
        match_status: 'UNMATCHED',
        match_confidence: null,
        matched_by_user_id: null,
        matched_at: null,
      },
    });

    await syncBatchMatchedCount(tx, line.batch_id);

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'BankStatementLine',
      entityId: updated.id,
      action: 'reconciliation_line.unmatch',
      beforeJson: {
        match_status: line.match_status,
        matched_payment_id: line.matched_payment_id,
      },
      afterJson: {
        match_status: updated.match_status,
        matched_payment_id: null,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeBankLine(updated);
  });
}
