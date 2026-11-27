import {
  PaymentMethod,
  PaymentStatus,
  PaymentType,
  Prisma,
} from '../generated/prisma/client.js';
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

export interface PaymentDto {
  id: string;
  company_id: string;
  voucher_no: string;
  department_id: string;
  payment_request_id: string | null;
  commitment_id: string | null;
  installment_id: string | null;
  payee_id: string | null;
  budget_line_id: string | null;
  payment_type: PaymentType;
  parent_payment_id: string | null;
  payment_method: PaymentMethod;
  bank_reference: string | null;
  paid_at: string;
  status: PaymentStatus;
  void_reason: string | null;
  voided_at: string | null;
  description: string | null;
  subtotal_amount: string;
  tax_amount: string;
  total_amount: string;
  tax_invoice_no: string | null;
  tax_note: string | null;
  currency_code: string;
  exchange_rate_to_base: string;
  base_currency_code: string;
  base_amount: string;
  custom_fields: Prisma.JsonValue;
  created_at: string;
  updated_at: string;
}

function serializePayment(row: {
  id: string;
  company_id: string;
  voucher_no: string;
  department_id: string;
  payment_request_id: string | null;
  commitment_id: string | null;
  installment_id: string | null;
  payee_id: string | null;
  budget_line_id: string | null;
  payment_type: PaymentType;
  parent_payment_id: string | null;
  payment_method: PaymentMethod;
  bank_reference: string | null;
  paid_at: Date;
  status: PaymentStatus;
  void_reason: string | null;
  voided_at: Date | null;
  description: string | null;
  subtotal_amount: Prisma.Decimal;
  tax_amount: Prisma.Decimal;
  total_amount: Prisma.Decimal;
  tax_invoice_no: string | null;
  tax_note: string | null;
  currency_code: string;
  exchange_rate_to_base: Prisma.Decimal;
  base_currency_code: string;
  base_amount: Prisma.Decimal;
  custom_fields: Prisma.JsonValue;
  created_at: Date;
  updated_at: Date;
}): PaymentDto {
  return {
    id: row.id,
    company_id: row.company_id,
    voucher_no: row.voucher_no,
    department_id: row.department_id,
    payment_request_id: row.payment_request_id,
    commitment_id: row.commitment_id,
    installment_id: row.installment_id,
    payee_id: row.payee_id,
    budget_line_id: row.budget_line_id,
    payment_type: row.payment_type,
    parent_payment_id: row.parent_payment_id,
    payment_method: row.payment_method,
    bank_reference: row.bank_reference,
    paid_at: row.paid_at.toISOString(),
    status: row.status,
    void_reason: row.void_reason,
    voided_at: row.voided_at ? row.voided_at.toISOString() : null,
    description: row.description,
    subtotal_amount: formatMoney(row.subtotal_amount),
    tax_amount: formatMoney(row.tax_amount),
    total_amount: formatMoney(row.total_amount),
    tax_invoice_no: row.tax_invoice_no,
    tax_note: row.tax_note,
    currency_code: row.currency_code,
    exchange_rate_to_base: formatRate(row.exchange_rate_to_base),
    base_currency_code: row.base_currency_code,
    base_amount: formatMoney(row.base_amount),
    custom_fields: row.custom_fields,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

async function syncCommitmentAndInstallmentProgress(
  tx: Prisma.TransactionClient,
  companyId: string,
  commitmentId: string | null,
  installmentId: string | null,
): Promise<void> {
  if (installmentId) {
    const inst = await tx.installment.findFirst({
      where: { id: installmentId, company_id: companyId },
    });
    if (inst && inst.status !== 'CANCELLED') {
      const instPayments = await tx.payment.findMany({
        where: { company_id: companyId, installment_id: inst.id, status: 'POSTED' },
        select: { payment_type: true, total_amount: true },
      });
      const netPaid = instPayments.reduce(
        (acc, p) =>
          p.payment_type === 'STANDARD' ? acc.plus(p.total_amount) : acc.minus(p.total_amount),
        new Prisma.Decimal(0),
      );
      const clampedPaid = netPaid.lt(0) ? new Prisma.Decimal(0) : netPaid;
      const isOverdue = inst.due_date.getTime() < Date.now();
      const nextStatus = clampedPaid.gte(inst.amount)
        ? 'PAID'
        : clampedPaid.gt(0)
          ? 'PARTIALLY_PAID'
          : isOverdue
            ? 'OVERDUE'
            : 'SCHEDULED';

      await tx.installment.update({
        where: { id: inst.id },
        data: { paid_amount: clampedPaid, status: nextStatus },
      });
    }
  }

  if (commitmentId) {
    const commitment = await tx.commitment.findFirst({
      where: { id: commitmentId, company_id: companyId },
    });
    if (commitment && commitment.status !== 'CANCELLED') {
      const commPayments = await tx.payment.findMany({
        where: { company_id: companyId, commitment_id: commitment.id, status: 'POSTED' },
        select: { payment_type: true, total_amount: true },
      });
      const netPaid = commPayments.reduce(
        (acc, p) =>
          p.payment_type === 'STANDARD' ? acc.plus(p.total_amount) : acc.minus(p.total_amount),
        new Prisma.Decimal(0),
      );
      const nextStatus = netPaid.gte(commitment.total_amount)
        ? 'COMPLETED'
        : netPaid.gt(0)
          ? 'PARTIALLY_PAID'
          : 'ACTIVE';

      const retentionReleased =
        commitment.retention_amount.gt(0) && netPaid.gte(commitment.total_amount);

      await tx.commitment.update({
        where: { id: commitment.id },
        data: {
          status: nextStatus,
          retention_released: retentionReleased,
        },
      });
    }
  }
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAYMENT_SORT_FIELDS = new Set([
  'paid_at',
  'created_at',
  'voucher_no',
  'total_amount',
  'base_amount',
  'status',
]);

export async function listPayments(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<PaymentDto>> {
  const ctx = requireTenantContext();
  const sortBy = PAYMENT_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'paid_at';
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

    const baseWhere: Prisma.PaymentWhereInput = {
      company_id: ctx.companyId,
      ...(deptId ? { department_id: deptId } : {}),
      ...(query.currency ? { currency_code: query.currency.toUpperCase() } : {}),
      ...(query.q
        ? {
            OR: [
              { voucher_no: { contains: query.q, mode: 'insensitive' } },
              { description: { contains: query.q, mode: 'insensitive' } },
              { bank_reference: { contains: query.q, mode: 'insensitive' } },
              { tax_invoice_no: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const tabUpper = query.tab?.toUpperCase();
    const statusUpper = query.status?.toUpperCase();

    const filteredWhere: Prisma.PaymentWhereInput = {
      ...baseWhere,
      ...(statusUpper === 'POSTED' || statusUpper === 'VOIDED'
        ? { status: statusUpper }
        : {}),
      ...(tabUpper === 'VOIDED'
        ? { status: 'VOIDED' }
        : tabUpper === 'STANDARD' || tabUpper === 'REFUND' || tabUpper === 'CREDIT_NOTE'
          ? { payment_type: tabUpper, status: 'POSTED' }
          : {}),
    };

    const [
      total,
      rows,
      standardCount,
      refundCount,
      creditCount,
      voidedCount,
      standardSum,
      refundSum,
    ] = await Promise.all([
      tx.payment.count({ where: filteredWhere }),
      tx.payment.findMany({
        where: filteredWhere,
        orderBy: { [sortBy]: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.payment.count({ where: { ...baseWhere, status: 'POSTED', payment_type: 'STANDARD' } }),
      tx.payment.count({ where: { ...baseWhere, status: 'POSTED', payment_type: 'REFUND' } }),
      tx.payment.count({ where: { ...baseWhere, status: 'POSTED', payment_type: 'CREDIT_NOTE' } }),
      tx.payment.count({ where: { ...baseWhere, status: 'VOIDED' } }),
      tx.payment.aggregate({
        where: { ...baseWhere, status: 'POSTED', payment_type: 'STANDARD' },
        _sum: { base_amount: true },
      }),
      tx.payment.aggregate({
        where: {
          ...baseWhere,
          status: 'POSTED',
          payment_type: { in: ['REFUND', 'CREDIT_NOTE'] },
        },
        _sum: { base_amount: true },
      }),
    ]);

    const totalPostedStandardBase = standardSum._sum.base_amount ?? new Prisma.Decimal(0);
    const totalRefundsBase = refundSum._sum.base_amount ?? new Prisma.Decimal(0);
    const netPaidBase = totalPostedStandardBase.minus(totalRefundsBase);

    return {
      data: rows.map(serializePayment),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: standardCount + refundCount + creditCount + voidedCount,
          STANDARD: standardCount,
          REFUND: refundCount,
          CREDIT_NOTE: creditCount,
          VOIDED: voidedCount,
        },
        aggregates: {
          totalPostedStandardBase: formatMoney(totalPostedStandardBase),
          totalRefundsBase: formatMoney(totalRefundsBase),
          netPaidBase: formatMoney(netPaidBase),
          voidedCount,
        },
      }),
    };
  });
}

export async function createPayment(
  basePrisma: BasePrismaClient,
  input: {
    department_id?: string;
    payment_request_id?: string | null;
    commitment_id?: string | null;
    installment_id?: string | null;
    payee_id?: string | null;
    budget_line_id?: string | null;
    payment_type?: PaymentType;
    parent_payment_id?: string | null;
    payment_method?: PaymentMethod;
    bank_reference?: string | null;
    paid_at?: string;
    description?: string | null;
    subtotal_amount: string;
    tax_amount?: string;
    total_amount?: string;
    tax_invoice_no?: string | null;
    tax_note?: string | null;
    currency_code?: string;
    custom_fields?: Record<string, unknown>;
  },
): Promise<PaymentDto> {
  const ctx = requireTenantContext();
  const paymentType: PaymentType = input.payment_type ?? 'STANDARD';
  const amounts = validateManualTax({
    subtotal: input.subtotal_amount,
    tax: input.tax_amount,
    total: input.total_amount,
  });

  if (amounts.total.lte(0)) {
    throw new AppError('VALIDATION_ERROR', 'Payment total_amount must be greater than zero');
  }

  return runWithTenantDb(basePrisma, async (tx) => {
    let commitment: Awaited<ReturnType<typeof tx.commitment.findFirst>> = null;
    let installment: Awaited<ReturnType<typeof tx.installment.findFirst>> = null;
    let request: Awaited<ReturnType<typeof tx.paymentRequest.findFirst>> = null;
    let parentPayment: Awaited<ReturnType<typeof tx.payment.findFirst>> = null;

    if (input.installment_id) {
      installment = await tx.installment.findFirst({
        where: { id: input.installment_id, company_id: ctx.companyId },
      });
      if (!installment) throw new AppError('NOT_FOUND', 'Installment not found');
      if (installment.status === 'CANCELLED') {
        throw new AppError('INVALID_TRANSITION', 'Cannot pay a cancelled installment');
      }
    }

    const commitmentId = input.commitment_id ?? installment?.commitment_id ?? null;
    if (commitmentId) {
      commitment = await tx.commitment.findFirst({
        where: { id: commitmentId, company_id: ctx.companyId },
      });
      if (!commitment) throw new AppError('NOT_FOUND', 'Commitment not found');
      if (commitment.status === 'CANCELLED') {
        throw new AppError('INVALID_TRANSITION', 'Cannot record payment against a cancelled commitment');
      }
    }

    const requestId = input.payment_request_id ?? commitment?.payment_request_id ?? null;
    if (requestId) {
      request = await tx.paymentRequest.findFirst({
        where: { id: requestId, company_id: ctx.companyId },
      });
      if (!request) throw new AppError('NOT_FOUND', 'Payment request not found');
      if (request.status === 'CANCELLED' || request.status === 'REJECTED' || request.status === 'DRAFT') {
        throw new AppError(
          'INVALID_TRANSITION',
          `Cannot record payment for request in status '${request.status}'`,
        );
      }
    }

    if (paymentType === 'REFUND' || paymentType === 'CREDIT_NOTE') {
      if (!input.parent_payment_id) {
        throw new AppError(
          'VALIDATION_ERROR',
          `parent_payment_id is required when creating a ${paymentType}`,
        );
      }
      parentPayment = await tx.payment.findFirst({
        where: { id: input.parent_payment_id, company_id: ctx.companyId },
      });
      if (!parentPayment || parentPayment.status !== 'POSTED' || parentPayment.payment_type !== 'STANDARD') {
        throw new AppError('INVALID_TRANSITION', 'Refund parent payment must be a POSTED standard payment');
      }
      const existingRefunds = await tx.payment.aggregate({
        where: {
          company_id: ctx.companyId,
          parent_payment_id: parentPayment.id,
          status: 'POSTED',
        },
        _sum: { total_amount: true },
      });
      const alreadyRefunded = existingRefunds._sum.total_amount ?? new Prisma.Decimal(0);
      if (alreadyRefunded.plus(amounts.total).gt(parentPayment.total_amount)) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Total refunded amount cannot exceed original payment amount',
        );
      }
    }

    const departmentId =
      input.department_id ??
      commitment?.department_id ??
      request?.department_id ??
      parentPayment?.department_id;
    if (!departmentId) {
      throw new AppError('VALIDATION_ERROR', 'department_id is required');
    }

    const baseCurr = await tx.currency.findFirst({
      where: { company_id: ctx.companyId, is_base: true },
    });
    const currCode = (
      input.currency_code ??
      commitment?.currency_code ??
      request?.currency_code ??
      parentPayment?.currency_code ??
      baseCurr?.code ??
      'USD'
    ).toUpperCase();

    const snapshot = await resolveCurrencySnapshot(tx, ctx.companyId, currCode, amounts.total);

    const seq = (await tx.payment.count({ where: { company_id: ctx.companyId } })) + 1;
    const year = new Date().getUTCFullYear();
    const prefix = paymentType === 'STANDARD' ? 'PV' : paymentType === 'REFUND' ? 'RF' : 'CN';
    const voucherNo = `${prefix}-${year}-${String(seq).padStart(4, '0')}`;

    const created = await tx.payment.create({
      data: {
        company_id: ctx.companyId,
        voucher_no: voucherNo,
        department_id: departmentId,
        payment_request_id: request?.id ?? parentPayment?.payment_request_id ?? null,
        commitment_id: commitment?.id ?? parentPayment?.commitment_id ?? null,
        installment_id: installment?.id ?? parentPayment?.installment_id ?? null,
        payee_id: input.payee_id ?? commitment?.payee_id ?? request?.payee_id ?? parentPayment?.payee_id ?? null,
        budget_line_id:
          input.budget_line_id ??
          commitment?.budget_line_id ??
          request?.budget_line_id ??
          parentPayment?.budget_line_id ??
          null,
        payment_type: paymentType,
        parent_payment_id: parentPayment?.id ?? null,
        payment_method: input.payment_method ?? 'BANK_TRANSFER',
        bank_reference: input.bank_reference ?? null,
        paid_at: input.paid_at ? new Date(input.paid_at) : new Date(),
        status: 'POSTED',
        description: input.description ?? commitment?.title ?? request?.title ?? null,
        subtotal_amount: amounts.subtotal,
        tax_amount: amounts.tax,
        total_amount: amounts.total,
        tax_invoice_no: input.tax_invoice_no ?? null,
        tax_note: input.tax_note ?? null,
        currency_code: snapshot.currencyCode,
        exchange_rate_to_base: snapshot.exchangeRateToBase,
        base_currency_code: snapshot.baseCurrencyCode,
        base_amount: snapshot.baseAmount,
        custom_fields: (input.custom_fields ?? {}) as Prisma.InputJsonValue,
        created_by_user_id: ctx.userId,
      },
    });

    await syncCommitmentAndInstallmentProgress(
      tx,
      ctx.companyId,
      created.commitment_id,
      created.installment_id,
    );

    if (request && !commitment && paymentType === 'STANDARD') {
      const reqPaid = await tx.payment.aggregate({
        where: {
          company_id: ctx.companyId,
          payment_request_id: request.id,
          status: 'POSTED',
          payment_type: 'STANDARD',
        },
        _sum: { total_amount: true },
      });
      if ((reqPaid._sum.total_amount ?? new Prisma.Decimal(0)).gte(request.total_amount)) {
        await tx.paymentRequest.update({
          where: { id: request.id },
          data: { status: 'PAID' },
        });
      }
    }

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'Payment',
      entityId: created.id,
      action: `payment.create_${paymentType.toLowerCase()}`,
      afterJson: {
        voucher_no: created.voucher_no,
        payment_type: created.payment_type,
        total_amount: formatMoney(created.total_amount),
        currency_code: created.currency_code,
        exchange_rate_to_base: formatRate(created.exchange_rate_to_base),
        base_amount: formatMoney(created.base_amount),
      },
      ipAddress: ctx.ipAddress,
    });

    return serializePayment(created);
  });
}

export async function voidPayment(
  basePrisma: BasePrismaClient,
  paymentId: string,
  input: { reason: string },
): Promise<PaymentDto> {
  const ctx = requireTenantContext();
  if (
    ctx.role !== 'DEVELOPER_ADMIN' &&
    ctx.role !== 'COMPANY_OWNER' &&
    ctx.role !== 'FINANCE_OFFICER'
  ) {
    throw new AppError('FORBIDDEN', 'Only Finance Officer, Company Owner, or Developer Admin can void payments');
  }

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.payment.findFirst({
      where: { id: paymentId, company_id: ctx.companyId },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Payment not found');
    }
    if (existing.status === 'VOIDED') {
      throw new AppError('INVALID_TRANSITION', 'Payment is already voided');
    }

    const updated = await tx.payment.update({
      where: { id: existing.id },
      data: {
        status: 'VOIDED',
        void_reason: input.reason.trim(),
        voided_at: new Date(),
        voided_by_user_id: ctx.userId,
      },
    });

    await syncCommitmentAndInstallmentProgress(
      tx,
      ctx.companyId,
      existing.commitment_id,
      existing.installment_id,
    );

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'Payment',
      entityId: updated.id,
      action: 'payment.void',
      beforeJson: { status: existing.status },
      afterJson: { status: updated.status, void_reason: updated.void_reason },
      ipAddress: ctx.ipAddress,
    });

    return serializePayment(updated);
  });
}
