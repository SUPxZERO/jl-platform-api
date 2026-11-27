import { CommitmentStatus, InstallmentStatus, Prisma } from '../generated/prisma/client.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import {
  formatMoney,
  formatRate,
  resolveCurrencySnapshot,
  toDecimal,
  validateManualTax,
} from '../lib/money.js';
import {
  buildPaginationMeta,
  type ListQueryInput,
  type PaginatedResult,
} from '../lib/pagination.js';
import { recordAuditLog } from './audit.service.js';

export interface InstallmentDto {
  id: string;
  company_id: string;
  commitment_id: string;
  sequence_no: number;
  title: string;
  deliverable: string | null;
  due_date: string;
  percentage: string | null;
  amount: string;
  base_amount: string;
  paid_amount: string;
  remaining_amount: string;
  is_retention_release: boolean;
  status: InstallmentStatus;
  custom_fields: Prisma.JsonValue;
  created_at: string;
  updated_at: string;
}

export interface CommitmentDto {
  id: string;
  company_id: string;
  commitment_no: string;
  payment_request_id: string | null;
  department_id: string;
  budget_line_id: string | null;
  payee_id: string;
  title: string;
  description: string | null;
  status: CommitmentStatus;
  subtotal_amount: string;
  tax_amount: string;
  total_amount: string;
  tax_invoice_no: string | null;
  tax_note: string | null;
  retention_percent: string;
  retention_amount: string;
  retention_released: boolean;
  currency_code: string;
  exchange_rate_to_base: string;
  base_currency_code: string;
  base_amount: string;
  paid_amount: string;
  paid_base_amount: string;
  remaining_to_pay_amount: string;
  remaining_to_pay_base: string;
  start_date: string | null;
  end_date: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  custom_fields: Prisma.JsonValue;
  installments?: InstallmentDto[];
  created_at: string;
  updated_at: string;
}

function serializeInstallment(row: {
  id: string;
  company_id: string;
  commitment_id: string;
  sequence_no: number;
  title: string;
  deliverable: string | null;
  due_date: Date;
  percentage: Prisma.Decimal | null;
  amount: Prisma.Decimal;
  base_amount: Prisma.Decimal;
  paid_amount: Prisma.Decimal;
  is_retention_release: boolean;
  status: InstallmentStatus;
  custom_fields: Prisma.JsonValue;
  created_at: Date;
  updated_at: Date;
}): InstallmentDto {
  const remaining = row.amount.minus(row.paid_amount);
  return {
    id: row.id,
    company_id: row.company_id,
    commitment_id: row.commitment_id,
    sequence_no: row.sequence_no,
    title: row.title,
    deliverable: row.deliverable,
    due_date: row.due_date.toISOString(),
    percentage: row.percentage ? row.percentage.toFixed(2) : null,
    amount: formatMoney(row.amount),
    base_amount: formatMoney(row.base_amount),
    paid_amount: formatMoney(row.paid_amount),
    remaining_amount: formatMoney(remaining.lt(0) ? new Prisma.Decimal(0) : remaining),
    is_retention_release: row.is_retention_release,
    status: row.status,
    custom_fields: row.custom_fields,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function serializeCommitment(
  row: {
    id: string;
    company_id: string;
    commitment_no: string;
    payment_request_id: string | null;
    department_id: string;
    budget_line_id: string | null;
    payee_id: string;
    title: string;
    description: string | null;
    status: CommitmentStatus;
    subtotal_amount: Prisma.Decimal;
    tax_amount: Prisma.Decimal;
    total_amount: Prisma.Decimal;
    tax_invoice_no: string | null;
    tax_note: string | null;
    retention_percent: Prisma.Decimal;
    retention_amount: Prisma.Decimal;
    retention_released: boolean;
    currency_code: string;
    exchange_rate_to_base: Prisma.Decimal;
    base_currency_code: string;
    base_amount: Prisma.Decimal;
    start_date: Date | null;
    end_date: Date | null;
    cancelled_at: Date | null;
    cancel_reason: string | null;
    custom_fields: Prisma.JsonValue;
    created_at: Date;
    updated_at: Date;
  },
  paidTotals: { paidAmount: Prisma.Decimal; paidBase: Prisma.Decimal },
  installments?: Array<Parameters<typeof serializeInstallment>[0]>,
): CommitmentDto {
  const remAmount =
    row.status === 'CANCELLED' ? new Prisma.Decimal(0) : row.total_amount.minus(paidTotals.paidAmount);
  const remBase =
    row.status === 'CANCELLED' ? new Prisma.Decimal(0) : row.base_amount.minus(paidTotals.paidBase);

  return {
    id: row.id,
    company_id: row.company_id,
    commitment_no: row.commitment_no,
    payment_request_id: row.payment_request_id,
    department_id: row.department_id,
    budget_line_id: row.budget_line_id,
    payee_id: row.payee_id,
    title: row.title,
    description: row.description,
    status: row.status,
    subtotal_amount: formatMoney(row.subtotal_amount),
    tax_amount: formatMoney(row.tax_amount),
    total_amount: formatMoney(row.total_amount),
    tax_invoice_no: row.tax_invoice_no,
    tax_note: row.tax_note,
    retention_percent: row.retention_percent.toFixed(2),
    retention_amount: formatMoney(row.retention_amount),
    retention_released: row.retention_released,
    currency_code: row.currency_code,
    exchange_rate_to_base: formatRate(row.exchange_rate_to_base),
    base_currency_code: row.base_currency_code,
    base_amount: formatMoney(row.base_amount),
    paid_amount: formatMoney(paidTotals.paidAmount),
    paid_base_amount: formatMoney(paidTotals.paidBase),
    remaining_to_pay_amount: formatMoney(remAmount),
    remaining_to_pay_base: formatMoney(remBase),
    start_date: row.start_date ? row.start_date.toISOString() : null,
    end_date: row.end_date ? row.end_date.toISOString() : null,
    cancelled_at: row.cancelled_at ? row.cancelled_at.toISOString() : null,
    cancel_reason: row.cancel_reason,
    custom_fields: row.custom_fields,
    ...(installments ? { installments: installments.map(serializeInstallment) } : {}),
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

async function computePaidByCommitmentMap(
  tx: Prisma.TransactionClient,
  companyId: string,
  commitmentIds: string[],
): Promise<Map<string, { paidAmount: Prisma.Decimal; paidBase: Prisma.Decimal }>> {
  const map = new Map<string, { paidAmount: Prisma.Decimal; paidBase: Prisma.Decimal }>();
  if (commitmentIds.length === 0) return map;

  const payments = await tx.payment.findMany({
    where: {
      company_id: companyId,
      commitment_id: { in: commitmentIds },
      status: 'POSTED',
    },
    select: {
      commitment_id: true,
      payment_type: true,
      total_amount: true,
      base_amount: true,
    },
  });

  for (const p of payments) {
    if (!p.commitment_id) continue;
    const prev = map.get(p.commitment_id) ?? {
      paidAmount: new Prisma.Decimal(0),
      paidBase: new Prisma.Decimal(0),
    };
    const signAmt = p.payment_type === 'STANDARD' ? p.total_amount : p.total_amount.neg();
    const signBase = p.payment_type === 'STANDARD' ? p.base_amount : p.base_amount.neg();
    map.set(p.commitment_id, {
      paidAmount: prev.paidAmount.plus(signAmt),
      paidBase: prev.paidBase.plus(signBase),
    });
  }

  return map;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMMITMENT_SORT_FIELDS = new Set([
  'created_at',
  'commitment_no',
  'title',
  'status',
  'total_amount',
  'base_amount',
]);

export async function listCommitments(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<CommitmentDto>> {
  const ctx = requireTenantContext();
  const sortBy = COMMITMENT_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'created_at';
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

    const baseWhere: Prisma.CommitmentWhereInput = {
      company_id: ctx.companyId,
      ...(deptId ? { department_id: deptId } : {}),
      ...(query.currency ? { currency_code: query.currency.toUpperCase() } : {}),
      ...(query.q
        ? {
            OR: [
              { commitment_no: { contains: query.q, mode: 'insensitive' } },
              { title: { contains: query.q, mode: 'insensitive' } },
              { description: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const statusParam = (query.status ?? (query.tab && query.tab !== 'all' ? query.tab : undefined))?.toUpperCase();
    const validStatuses = new Set<CommitmentStatus>([
      'ACTIVE',
      'PARTIALLY_PAID',
      'COMPLETED',
      'CANCELLED',
    ]);
    const statusFilter =
      statusParam && validStatuses.has(statusParam as CommitmentStatus)
        ? (statusParam as CommitmentStatus)
        : undefined;

    const filteredWhere: Prisma.CommitmentWhereInput = {
      ...baseWhere,
      ...(statusFilter ? { status: statusFilter } : {}),
    };

    const [total, rows, allNonCancelled, activeCount, partialCount, completedCount, cancelledCount] =
      await Promise.all([
        tx.commitment.count({ where: filteredWhere }),
        tx.commitment.findMany({
          where: filteredWhere,
          orderBy: { [sortBy]: sortDir },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        tx.commitment.findMany({
          where: { ...baseWhere, status: { not: 'CANCELLED' } },
          select: { id: true, base_amount: true },
        }),
        tx.commitment.count({ where: { ...baseWhere, status: 'ACTIVE' } }),
        tx.commitment.count({ where: { ...baseWhere, status: 'PARTIALLY_PAID' } }),
        tx.commitment.count({ where: { ...baseWhere, status: 'COMPLETED' } }),
        tx.commitment.count({ where: { ...baseWhere, status: 'CANCELLED' } }),
      ]);

    const paidMap = await computePaidByCommitmentMap(
      tx,
      ctx.companyId,
      Array.from(new Set([...rows.map((r) => r.id), ...allNonCancelled.map((r) => r.id)])),
    );

    let totalCommittedBase = new Prisma.Decimal(0);
    let totalPaidBase = new Prisma.Decimal(0);
    for (const c of allNonCancelled) {
      totalCommittedBase = totalCommittedBase.plus(c.base_amount);
      totalPaidBase = totalPaidBase.plus(paidMap.get(c.id)?.paidBase ?? new Prisma.Decimal(0));
    }

    return {
      data: rows.map((r) =>
        serializeCommitment(
          r,
          paidMap.get(r.id) ?? { paidAmount: new Prisma.Decimal(0), paidBase: new Prisma.Decimal(0) },
        ),
      ),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: activeCount + partialCount + completedCount + cancelledCount,
          ACTIVE: activeCount,
          PARTIALLY_PAID: partialCount,
          COMPLETED: completedCount,
          CANCELLED: cancelledCount,
        },
        aggregates: {
          totalCommittedBase: formatMoney(totalCommittedBase),
          totalPaidBase: formatMoney(totalPaidBase),
          remainingToPayBase: formatMoney(totalCommittedBase.minus(totalPaidBase)),
        },
      }),
    };
  });
}

export async function getCommitmentById(
  basePrisma: BasePrismaClient,
  commitmentId: string,
): Promise<CommitmentDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const row = await tx.commitment.findFirst({
      where: { id: commitmentId, company_id: ctx.companyId },
      include: {
        installments: { orderBy: { sequence_no: 'asc' } },
      },
    });
    if (!row) {
      throw new AppError('NOT_FOUND', 'Commitment not found');
    }
    const paidMap = await computePaidByCommitmentMap(tx, ctx.companyId, [row.id]);
    const paidTotals = paidMap.get(row.id) ?? {
      paidAmount: new Prisma.Decimal(0),
      paidBase: new Prisma.Decimal(0),
    };
    return serializeCommitment(row, paidTotals, row.installments);
  });
}

export async function createCommitment(
  basePrisma: BasePrismaClient,
  input: {
    payment_request_id?: string | null;
    department_id?: string;
    budget_line_id?: string | null;
    payee_id: string;
    title?: string;
    description?: string | null;
    subtotal_amount?: string;
    tax_amount?: string;
    total_amount?: string;
    tax_invoice_no?: string | null;
    tax_note?: string | null;
    retention_percent?: string;
    currency_code?: string;
    start_date?: string | null;
    end_date?: string | null;
    custom_fields?: Record<string, unknown>;
    installments?: Array<{
      title: string;
      deliverable?: string | null;
      due_date: string;
      percentage?: string;
      amount: string;
      is_retention_release?: boolean;
    }>;
  },
): Promise<CommitmentDto> {
  const ctx = requireTenantContext();

  return runWithTenantDb(basePrisma, async (tx) => {
    let linkedRequest: Awaited<ReturnType<typeof tx.paymentRequest.findFirst>> = null;
    if (input.payment_request_id) {
      linkedRequest = await tx.paymentRequest.findFirst({
        where: { id: input.payment_request_id, company_id: ctx.companyId },
      });
      if (!linkedRequest) {
        throw new AppError('NOT_FOUND', 'Linked payment request not found');
      }
      if (linkedRequest.status !== 'APPROVED') {
        throw new AppError(
          'INVALID_TRANSITION',
          `Payment request must be APPROVED to create a commitment (current: '${linkedRequest.status}')`,
        );
      }
    }

    const departmentId = input.department_id ?? linkedRequest?.department_id;
    if (!departmentId) {
      throw new AppError('VALIDATION_ERROR', 'department_id is required');
    }

    const [dept, payee] = await Promise.all([
      tx.department.findFirst({ where: { id: departmentId, company_id: ctx.companyId } }),
      tx.payee.findFirst({ where: { id: input.payee_id, company_id: ctx.companyId } }),
    ]);
    if (!dept) throw new AppError('NOT_FOUND', 'Department not found');
    if (!payee) throw new AppError('NOT_FOUND', 'Payee not found');

    const amounts = validateManualTax({
      subtotal: input.subtotal_amount ?? linkedRequest?.subtotal_amount ?? '0',
      tax: input.tax_amount ?? linkedRequest?.tax_amount ?? '0',
      total: input.total_amount ?? linkedRequest?.total_amount,
    });

    const retentionPct = toDecimal(input.retention_percent ?? '0').toDecimalPlaces(
      2,
      Prisma.Decimal.ROUND_HALF_UP,
    );
    if (retentionPct.lt(0) || retentionPct.gt(100)) {
      throw new AppError('VALIDATION_ERROR', 'retention_percent must be between 0 and 100');
    }
    const retentionAmount = amounts.total
      .mul(retentionPct)
      .div(100)
      .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);

    const baseCurr = await tx.currency.findFirst({
      where: { company_id: ctx.companyId, is_base: true },
    });
    const currCode = (
      input.currency_code ??
      linkedRequest?.currency_code ??
      baseCurr?.code ??
      'USD'
    ).toUpperCase();
    const snapshot = await resolveCurrencySnapshot(tx, ctx.companyId, currCode, amounts.total);

    const seq = (await tx.commitment.count({ where: { company_id: ctx.companyId } })) + 1;
    const year = new Date().getUTCFullYear();
    const commitmentNo = `PO-${year}-${String(seq).padStart(4, '0')}`;

    const created = await tx.commitment.create({
      data: {
        company_id: ctx.companyId,
        commitment_no: commitmentNo,
        payment_request_id: linkedRequest?.id ?? null,
        department_id: departmentId,
        budget_line_id: input.budget_line_id ?? linkedRequest?.budget_line_id ?? null,
        payee_id: payee.id,
        title: input.title ?? linkedRequest?.title ?? 'Contract / Purchase Order',
        description: input.description ?? linkedRequest?.description ?? null,
        status: 'ACTIVE',
        subtotal_amount: amounts.subtotal,
        tax_amount: amounts.tax,
        total_amount: amounts.total,
        tax_invoice_no: input.tax_invoice_no ?? linkedRequest?.tax_invoice_no ?? null,
        tax_note: input.tax_note ?? linkedRequest?.tax_note ?? null,
        retention_percent: retentionPct,
        retention_amount: retentionAmount,
        retention_released: false,
        currency_code: snapshot.currencyCode,
        exchange_rate_to_base: snapshot.exchangeRateToBase,
        base_currency_code: snapshot.baseCurrencyCode,
        base_amount: snapshot.baseAmount,
        start_date: input.start_date ? new Date(input.start_date) : null,
        end_date: input.end_date ? new Date(input.end_date) : null,
        custom_fields: (input.custom_fields ?? {}) as Prisma.InputJsonValue,
        created_by_user_id: ctx.userId,
      },
    });

    if (linkedRequest) {
      await tx.paymentRequest.update({
        where: { id: linkedRequest.id },
        data: { status: 'COMMITTED' },
      });
    }

    const createdInstallments = [];
    if (input.installments && input.installments.length > 0) {
      let sumInstallments = new Prisma.Decimal(0);
      for (let i = 0; i < input.installments.length; i++) {
        const inst = input.installments[i]!;
        const instAmt = toDecimal(inst.amount).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
        sumInstallments = sumInstallments.plus(instAmt);
        const instBase = instAmt
          .div(snapshot.exchangeRateToBase)
          .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
        const dueDate = new Date(inst.due_date);
        const isOverdue = dueDate.getTime() < Date.now();

        const createdInst = await tx.installment.create({
          data: {
            company_id: ctx.companyId,
            commitment_id: created.id,
            sequence_no: i + 1,
            title: inst.title,
            deliverable: inst.deliverable ?? null,
            due_date: dueDate,
            percentage: inst.percentage ? toDecimal(inst.percentage) : null,
            amount: instAmt,
            base_amount: instBase,
            is_retention_release: inst.is_retention_release ?? false,
            status: isOverdue ? 'OVERDUE' : 'SCHEDULED',
          },
        });
        createdInstallments.push(createdInst);
      }

      if (sumInstallments.minus(amounts.total).gt(new Prisma.Decimal('0.01'))) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Sum of installment amounts cannot exceed commitment total_amount',
        );
      }
    } else {
      const netAmount = amounts.total.minus(retentionAmount);
      const netBase = netAmount
        .div(snapshot.exchangeRateToBase)
        .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
      const defaultDue = input.end_date ? new Date(input.end_date) : new Date(Date.now() + 30 * 86400000);

      const inst1 = await tx.installment.create({
        data: {
          company_id: ctx.companyId,
          commitment_id: created.id,
          sequence_no: 1,
          title: retentionAmount.gt(0) ? 'Milestone 1 (Net of Retention)' : 'Full Contract Milestone',
          due_date: defaultDue,
          percentage: new Prisma.Decimal(100).minus(retentionPct),
          amount: netAmount,
          base_amount: netBase,
          is_retention_release: false,
          status: 'SCHEDULED',
        },
      });
      createdInstallments.push(inst1);

      if (retentionAmount.gt(0)) {
        const retBase = retentionAmount
          .div(snapshot.exchangeRateToBase)
          .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
        const instRet = await tx.installment.create({
          data: {
            company_id: ctx.companyId,
            commitment_id: created.id,
            sequence_no: 2,
            title: `Retention Holdback Release (${retentionPct.toFixed(2)}%)`,
            due_date: new Date(defaultDue.getTime() + 30 * 86400000),
            percentage: retentionPct,
            amount: retentionAmount,
            base_amount: retBase,
            is_retention_release: true,
            status: 'SCHEDULED',
          },
        });
        createdInstallments.push(instRet);
      }
    }

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'Commitment',
      entityId: created.id,
      action: 'commitment.create',
      afterJson: {
        commitment_no: created.commitment_no,
        total_amount: formatMoney(created.total_amount),
        retention_percent: created.retention_percent.toFixed(2),
        retention_amount: formatMoney(created.retention_amount),
        currency_code: created.currency_code,
        exchange_rate_to_base: formatRate(created.exchange_rate_to_base),
        base_amount: formatMoney(created.base_amount),
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeCommitment(
      created,
      { paidAmount: new Prisma.Decimal(0), paidBase: new Prisma.Decimal(0) },
      createdInstallments,
    );
  });
}

export async function addCommitmentInstallment(
  basePrisma: BasePrismaClient,
  commitmentId: string,
  input: {
    title: string;
    deliverable?: string | null;
    due_date: string;
    percentage?: string;
    amount: string;
    is_retention_release?: boolean;
  },
): Promise<InstallmentDto> {
  const ctx = requireTenantContext();

  return runWithTenantDb(basePrisma, async (tx) => {
    const commitment = await tx.commitment.findFirst({
      where: { id: commitmentId, company_id: ctx.companyId },
      include: { installments: true },
    });
    if (!commitment) {
      throw new AppError('NOT_FOUND', 'Commitment not found');
    }
    if (commitment.status === 'CANCELLED') {
      throw new AppError('INVALID_TRANSITION', 'Cannot add installment to a cancelled commitment');
    }

    const instAmt = toDecimal(input.amount).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
    if (instAmt.lte(0)) {
      throw new AppError('VALIDATION_ERROR', 'Installment amount must be greater than zero');
    }

    const existingSum = commitment.installments
      .filter((i) => i.status !== 'CANCELLED')
      .reduce((acc, i) => acc.plus(i.amount), new Prisma.Decimal(0));
    if (existingSum.plus(instAmt).minus(commitment.total_amount).gt(new Prisma.Decimal('0.01'))) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Total installments would exceed commitment total_amount',
      );
    }

    const maxSeq = commitment.installments.reduce((m, i) => Math.max(m, i.sequence_no), 0);
    const dueDate = new Date(input.due_date);
    const instBase = instAmt
      .div(commitment.exchange_rate_to_base)
      .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);

    const created = await tx.installment.create({
      data: {
        company_id: ctx.companyId,
        commitment_id: commitment.id,
        sequence_no: maxSeq + 1,
        title: input.title,
        deliverable: input.deliverable ?? null,
        due_date: dueDate,
        percentage: input.percentage ? toDecimal(input.percentage) : null,
        amount: instAmt,
        base_amount: instBase,
        is_retention_release: input.is_retention_release ?? false,
        status: dueDate.getTime() < Date.now() ? 'OVERDUE' : 'SCHEDULED',
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'Installment',
      entityId: created.id,
      action: 'installment.create',
      afterJson: {
        commitment_id: commitment.id,
        sequence_no: created.sequence_no,
        amount: formatMoney(created.amount),
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeInstallment(created);
  });
}

export async function cancelCommitment(
  basePrisma: BasePrismaClient,
  commitmentId: string,
  input?: { reason?: string | null },
): Promise<CommitmentDto> {
  const ctx = requireTenantContext();

  return runWithTenantDb(basePrisma, async (tx) => {
    const commitment = await tx.commitment.findFirst({
      where: { id: commitmentId, company_id: ctx.companyId },
    });
    if (!commitment) {
      throw new AppError('NOT_FOUND', 'Commitment not found');
    }
    if (commitment.status === 'CANCELLED') {
      throw new AppError('INVALID_TRANSITION', 'Commitment is already cancelled');
    }

    const postedPaymentsCount = await tx.payment.count({
      where: {
        company_id: ctx.companyId,
        commitment_id: commitment.id,
        status: 'POSTED',
      },
    });
    if (postedPaymentsCount > 0) {
      throw new AppError(
        'INVALID_TRANSITION',
        'Void posted payments before cancelling this commitment',
      );
    }

    const updated = await tx.commitment.update({
      where: { id: commitment.id },
      data: {
        status: 'CANCELLED',
        cancelled_at: new Date(),
        cancel_reason: input?.reason ?? null,
      },
    });

    await tx.installment.updateMany({
      where: { commitment_id: commitment.id, company_id: ctx.companyId },
      data: { status: 'CANCELLED' },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'Commitment',
      entityId: updated.id,
      action: 'commitment.cancel',
      beforeJson: { status: commitment.status },
      afterJson: { status: updated.status, cancel_reason: updated.cancel_reason },
      ipAddress: ctx.ipAddress,
    });

    return serializeCommitment(updated, {
      paidAmount: new Prisma.Decimal(0),
      paidBase: new Prisma.Decimal(0),
    });
  });
}
