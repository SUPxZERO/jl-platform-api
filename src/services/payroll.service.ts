import { PayrollBatchStatus, Prisma } from '../generated/prisma/client.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import {
  computeBaseAmount,
  convertBaseToDisplay,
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
import {
  hasHrSalaryAccess,
  requireHrSalaryAccess,
  resolveDepartmentFilter,
} from './hr-employee.service.js';
import { sendPendingApprovalAlert } from './telegram.service.js';

export interface PayrollLineDto {
  id: string;
  company_id: string;
  payroll_batch_id: string;
  employee_id: string;
  employee_code?: string;
  employee_name?: string;
  department_name?: string;
  cash_advance_id: string | null;
  base_salary: string;
  allowances: string;
  advance_deductions: string;
  other_deductions: string;
  net_amount: string;
  currency_code: string;
  exchange_rate_to_base: string;
  base_currency_code: string;
  base_net_amount: string;
  bank_name_snapshot: string | null;
  bank_account_no_snapshot: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
}

export interface PayrollBatchDto {
  id: string;
  company_id: string;
  batch_no: string;
  period_year: number;
  period_month: number;
  department_id: string | null;
  title: string;
  description: string | null;
  status: PayrollBatchStatus;
  currency_code: string;
  exchange_rate_to_base: string;
  base_currency_code: string;
  total_base_salary: string;
  total_allowances: string;
  total_deductions: string;
  total_net_amount: string;
  base_amount: string;
  headcount: number;
  payment_request_id: string | null;
  created_by_user_id: string | null;
  submitted_at: string | null;
  lines_redacted: boolean;
  lines?: PayrollLineDto[];
  custom_fields: Prisma.JsonValue;
  created_at: string;
  updated_at: string;
}

function serializePayrollLine(row: {
  id: string;
  company_id: string;
  payroll_batch_id: string;
  employee_id: string;
  employee?: {
    employee_code: string;
    name: string;
    department?: { name: string };
  };
  cash_advance_id: string | null;
  base_salary: Prisma.Decimal;
  allowances: Prisma.Decimal;
  advance_deductions: Prisma.Decimal;
  other_deductions: Prisma.Decimal;
  net_amount: Prisma.Decimal;
  currency_code: string;
  exchange_rate_to_base: Prisma.Decimal;
  base_currency_code: string;
  base_net_amount: Prisma.Decimal;
  bank_name_snapshot: string | null;
  bank_account_no_snapshot: string | null;
  note: string | null;
  created_at: Date;
  updated_at: Date;
}): PayrollLineDto {
  return {
    id: row.id,
    company_id: row.company_id,
    payroll_batch_id: row.payroll_batch_id,
    employee_id: row.employee_id,
    ...(row.employee
      ? {
          employee_code: row.employee.employee_code,
          employee_name: row.employee.name,
          ...(row.employee.department ? { department_name: row.employee.department.name } : {}),
        }
      : {}),
    cash_advance_id: row.cash_advance_id,
    base_salary: formatMoney(row.base_salary),
    allowances: formatMoney(row.allowances),
    advance_deductions: formatMoney(row.advance_deductions),
    other_deductions: formatMoney(row.other_deductions),
    net_amount: formatMoney(row.net_amount),
    currency_code: row.currency_code,
    exchange_rate_to_base: formatRate(row.exchange_rate_to_base),
    base_currency_code: row.base_currency_code,
    base_net_amount: formatMoney(row.base_net_amount),
    bank_name_snapshot: row.bank_name_snapshot,
    bank_account_no_snapshot: row.bank_account_no_snapshot,
    note: row.note,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function serializePayrollBatch(
  row: {
    id: string;
    company_id: string;
    batch_no: string;
    period_year: number;
    period_month: number;
    department_id: string | null;
    title: string;
    description: string | null;
    status: PayrollBatchStatus;
    currency_code: string;
    exchange_rate_to_base: Prisma.Decimal;
    base_currency_code: string;
    total_base_salary: Prisma.Decimal;
    total_allowances: Prisma.Decimal;
    total_deductions: Prisma.Decimal;
    total_net_amount: Prisma.Decimal;
    base_amount: Prisma.Decimal;
    payment_request_id: string | null;
    created_by_user_id: string | null;
    submitted_at: Date | null;
    custom_fields: Prisma.JsonValue;
    created_at: Date;
    updated_at: Date;
    _count?: { lines: number };
  },
  options: {
    canViewLines: boolean;
    lines?: Parameters<typeof serializePayrollLine>[0][];
  },
): PayrollBatchDto {
  const headcount = options.lines ? options.lines.length : (row._count?.lines ?? 0);
  return {
    id: row.id,
    company_id: row.company_id,
    batch_no: row.batch_no,
    period_year: row.period_year,
    period_month: row.period_month,
    department_id: row.department_id,
    title: row.title,
    description: row.description,
    status: row.status,
    currency_code: row.currency_code,
    exchange_rate_to_base: formatRate(row.exchange_rate_to_base),
    base_currency_code: row.base_currency_code,
    total_base_salary: formatMoney(row.total_base_salary),
    total_allowances: formatMoney(row.total_allowances),
    total_deductions: formatMoney(row.total_deductions),
    total_net_amount: formatMoney(row.total_net_amount),
    base_amount: formatMoney(row.base_amount),
    headcount,
    payment_request_id: row.payment_request_id,
    created_by_user_id: row.created_by_user_id,
    submitted_at: row.submitted_at ? row.submitted_at.toISOString() : null,
    lines_redacted: !options.canViewLines,
    ...(options.canViewLines && options.lines
      ? { lines: options.lines.map(serializePayrollLine) }
      : {}),
    custom_fields: row.custom_fields,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

const PAYROLL_SORT_FIELDS = new Set([
  'created_at',
  'batch_no',
  'period_year',
  'period_month',
  'total_net_amount',
  'status',
]);

export async function listPayrollBatches(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<PayrollBatchDto>> {
  const ctx = requireTenantContext();
  const sortBy = PAYROLL_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'created_at';
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const canViewLines = await hasHrSalaryAccess(tx, ctx);
    if (!canViewLines && ctx.role !== 'FINANCE_OFFICER') {
      throw new AppError(
        'FORBIDDEN',
        'Payroll batch summaries are restricted to HR, Finance, and Company Manager roles',
      );
    }

    const deptId = await resolveDepartmentFilter(tx, ctx.companyId, query.dept);
    const baseWhere: Prisma.PayrollBatchWhereInput = {
      company_id: ctx.companyId,
      ...(deptId ? { department_id: deptId } : {}),
      ...(query.currency ? { currency_code: query.currency.toUpperCase() } : {}),
      ...(query.q
        ? {
            OR: [
              { batch_no: { contains: query.q, mode: 'insensitive' } },
              { title: { contains: query.q, mode: 'insensitive' } },
              { description: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const statusParam = (
      query.status ?? (query.tab && query.tab !== 'all' ? query.tab : undefined)
    )?.toUpperCase();
    const validStatuses = new Set<PayrollBatchStatus>([
      'DRAFT',
      'SUBMITTED',
      'APPROVED',
      'PAID',
      'CANCELLED',
    ]);
    const statusFilter =
      statusParam && validStatuses.has(statusParam as PayrollBatchStatus)
        ? (statusParam as PayrollBatchStatus)
        : undefined;

    const filteredWhere: Prisma.PayrollBatchWhereInput = {
      ...baseWhere,
      ...(statusFilter ? { status: statusFilter } : {}),
    };

    const [total, rows, draftCount, submittedCount, approvedCount, paidCount, sumNet] =
      await Promise.all([
        tx.payrollBatch.count({ where: filteredWhere }),
        tx.payrollBatch.findMany({
          where: filteredWhere,
          include: { _count: { select: { lines: true } } },
          orderBy: { [sortBy]: sortDir },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        tx.payrollBatch.count({ where: { ...baseWhere, status: 'DRAFT' } }),
        tx.payrollBatch.count({ where: { ...baseWhere, status: 'SUBMITTED' } }),
        tx.payrollBatch.count({ where: { ...baseWhere, status: 'APPROVED' } }),
        tx.payrollBatch.count({ where: { ...baseWhere, status: 'PAID' } }),
        tx.payrollBatch.aggregate({
          where: { ...baseWhere, status: { not: 'CANCELLED' } },
          _sum: { base_amount: true },
        }),
      ]);

    return {
      data: rows.map((r) => serializePayrollBatch(r, { canViewLines })),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: draftCount + submittedCount + approvedCount + paidCount,
          DRAFT: draftCount,
          SUBMITTED: submittedCount,
          APPROVED: approvedCount,
          PAID: paidCount,
        },
        aggregates: {
          totalBaseAmount: formatMoney(sumNet._sum.base_amount ?? new Prisma.Decimal(0)),
          linesRedacted: canViewLines ? 0 : 1,
        },
      }),
    };
  });
}

export async function getPayrollBatchById(
  basePrisma: BasePrismaClient,
  batchId: string,
): Promise<PayrollBatchDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const canViewLines = await hasHrSalaryAccess(tx, ctx);
    if (!canViewLines && ctx.role !== 'FINANCE_OFFICER') {
      throw new AppError(
        'FORBIDDEN',
        'Payroll batch access is restricted to HR, Finance, and Company Manager roles',
      );
    }

    const batch = await tx.payrollBatch.findFirst({
      where: { id: batchId, company_id: ctx.companyId },
      include: {
        _count: { select: { lines: true } },
        ...(canViewLines
          ? {
              lines: {
                include: {
                  employee: {
                    select: {
                      employee_code: true,
                      name: true,
                      department: { select: { name: true } },
                    },
                  },
                },
                orderBy: { created_at: 'asc' },
              },
            }
          : {}),
      },
    });
    if (!batch) {
      throw new AppError('NOT_FOUND', 'Payroll batch not found');
    }

    return serializePayrollBatch(batch, {
      canViewLines,
      lines: canViewLines ? batch.lines : undefined,
    });
  });
}

export async function getPayrollBatchLines(
  basePrisma: BasePrismaClient,
  batchId: string,
): Promise<PayrollLineDto[]> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    await requireHrSalaryAccess(tx, ctx);

    const batch = await tx.payrollBatch.findFirst({
      where: { id: batchId, company_id: ctx.companyId },
      select: { id: true },
    });
    if (!batch) {
      throw new AppError('NOT_FOUND', 'Payroll batch not found');
    }

    const lines = await tx.payrollLine.findMany({
      where: { payroll_batch_id: batch.id, company_id: ctx.companyId },
      include: {
        employee: {
          select: {
            employee_code: true,
            name: true,
            department: { select: { name: true } },
          },
        },
      },
      orderBy: { created_at: 'asc' },
    });

    return lines.map(serializePayrollLine);
  });
}

function convertEmployeeAmountToBatchCurrency(params: {
  amount: Prisma.Decimal;
  empCurrencyCode: string;
  batchCurrencyCode: string;
  ratesByCode: Map<string, { isBase: boolean; rateToBase: Prisma.Decimal }>;
}): Prisma.Decimal {
  if (params.empCurrencyCode === params.batchCurrencyCode) {
    return params.amount.toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
  }
  const empRateInfo = params.ratesByCode.get(params.empCurrencyCode);
  const batchRateInfo = params.ratesByCode.get(params.batchCurrencyCode);
  if (!empRateInfo || !batchRateInfo) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Missing active currency conversion rate between '${params.empCurrencyCode}' and '${params.batchCurrencyCode}'`,
    );
  }
  const inBase = empRateInfo.isBase
    ? params.amount
    : computeBaseAmount(params.amount, empRateInfo.rateToBase);
  return batchRateInfo.isBase
    ? inBase.toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
    : convertBaseToDisplay(inBase, batchRateInfo.rateToBase);
}

export async function createPayrollBatch(
  basePrisma: BasePrismaClient,
  input: {
    period_year: number;
    period_month: number;
    department_id?: string | null;
    title: string;
    description?: string | null;
    currency_code?: string;
    auto_populate?: boolean;
    lines?: Array<{
      employee_id: string;
      cash_advance_id?: string | null;
      base_salary?: string;
      allowances?: string;
      advance_deductions?: string;
      other_deductions?: string;
      note?: string | null;
    }>;
    custom_fields?: Record<string, unknown>;
  },
): Promise<PayrollBatchDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    await requireHrSalaryAccess(tx, ctx);

    if (input.department_id) {
      const dept = await tx.department.findFirst({
        where: { id: input.department_id, company_id: ctx.companyId },
      });
      if (!dept) {
        throw new AppError('NOT_FOUND', 'Department not found');
      }
    }

    const currencies = await tx.currency.findMany({
      where: { company_id: ctx.companyId, is_active: true },
    });
    const baseCurr = currencies.find((c) => c.is_base);
    if (!baseCurr) {
      throw new AppError('VALIDATION_ERROR', 'No base currency configured for company');
    }

    const batchCurrencyCode = (input.currency_code ?? baseCurr.code).toUpperCase();
    const batchSnapshot = await resolveCurrencySnapshot(tx, ctx.companyId, batchCurrencyCode, '0');
    const ratesByCode = new Map(
      currencies.map((c) => [c.code.toUpperCase(), { isBase: c.is_base, rateToBase: c.rate_to_base }]),
    );

    const employees = await tx.employee.findMany({
      where: {
        company_id: ctx.companyId,
        status: 'ACTIVE',
        ...(input.department_id ? { department_id: input.department_id } : {}),
      },
      include: { department: { select: { name: true } } },
      orderBy: { employee_code: 'asc' },
    });
    const employeeById = new Map(employees.map((e) => [e.id, e]));

    const resolvedLineInputs: Array<{
      employee_id: string;
      cash_advance_id?: string | null;
      base_salary?: string;
      allowances?: string;
      advance_deductions?: string;
      other_deductions?: string;
      note?: string | null;
    }> =
      input.lines && input.lines.length > 0
        ? input.lines
        : input.auto_populate !== false
          ? employees.map((emp) => ({
              employee_id: emp.id,
              cash_advance_id: null,
              allowances: '0',
              advance_deductions: '0',
              other_deductions: '0',
              note: null,
            }))
          : [];

    if (resolvedLineInputs.length === 0) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Payroll batch requires at least one active employee or explicit payroll line',
      );
    }

    const seq = (await tx.payrollBatch.count({ where: { company_id: ctx.companyId } })) + 1;
    const batchNo = `PRB-${input.period_year}-${String(input.period_month).padStart(2, '0')}-${String(seq).padStart(4, '0')}`;

    let totalBaseSalary = new Prisma.Decimal(0);
    let totalAllowances = new Prisma.Decimal(0);
    let totalDeductions = new Prisma.Decimal(0);
    let totalNetAmount = new Prisma.Decimal(0);

    const preparedLines: Array<{
      employee_id: string;
      cash_advance_id: string | null;
      base_salary: Prisma.Decimal;
      allowances: Prisma.Decimal;
      advance_deductions: Prisma.Decimal;
      other_deductions: Prisma.Decimal;
      net_amount: Prisma.Decimal;
      base_net_amount: Prisma.Decimal;
      bank_name_snapshot: string | null;
      bank_account_no_snapshot: string | null;
      note: string | null;
    }> = [];

    for (const lineIn of resolvedLineInputs) {
      let emp = employeeById.get(lineIn.employee_id);
      if (!emp) {
        const fetched = await tx.employee.findFirst({
          where: { id: lineIn.employee_id, company_id: ctx.companyId },
          include: { department: { select: { name: true } } },
        });
        if (!fetched) {
          throw new AppError('NOT_FOUND', `Employee '${lineIn.employee_id}' not found`);
        }
        emp = fetched;
      }

      if (lineIn.cash_advance_id) {
        const adv = await tx.cashAdvance.findFirst({
          where: {
            id: lineIn.cash_advance_id,
            company_id: ctx.companyId,
            employee_id: emp.id,
            status: { in: ['APPROVED', 'PARTIALLY_SETTLED'] },
          },
        });
        if (!adv) {
          throw new AppError(
            'VALIDATION_ERROR',
            `Cash advance '${lineIn.cash_advance_id}' is not eligible for deduction`,
          );
        }
      }

      const baseSalary =
        lineIn.base_salary !== undefined
          ? toDecimal(lineIn.base_salary).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
          : convertEmployeeAmountToBatchCurrency({
              amount: emp.base_salary,
              empCurrencyCode: emp.currency_code.toUpperCase(),
              batchCurrencyCode: batchSnapshot.currencyCode,
              ratesByCode,
            });

      const allowances = toDecimal(lineIn.allowances ?? '0').toDecimalPlaces(
        4,
        Prisma.Decimal.ROUND_HALF_UP,
      );
      const advanceDeductions = toDecimal(lineIn.advance_deductions ?? '0').toDecimalPlaces(
        4,
        Prisma.Decimal.ROUND_HALF_UP,
      );
      const otherDeductions = toDecimal(lineIn.other_deductions ?? '0').toDecimalPlaces(
        4,
        Prisma.Decimal.ROUND_HALF_UP,
      );

      const netAmount = baseSalary
        .plus(allowances)
        .minus(advanceDeductions)
        .minus(otherDeductions)
        .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);

      if (netAmount.lt(0)) {
        throw new AppError(
          'VALIDATION_ERROR',
          `Net payroll amount cannot be negative for employee '${emp.employee_code}'`,
        );
      }

      const baseNetAmount =
        batchSnapshot.currencyCode === batchSnapshot.baseCurrencyCode
          ? netAmount
          : computeBaseAmount(netAmount, batchSnapshot.exchangeRateToBase);

      totalBaseSalary = totalBaseSalary.plus(baseSalary);
      totalAllowances = totalAllowances.plus(allowances);
      totalDeductions = totalDeductions.plus(advanceDeductions).plus(otherDeductions);
      totalNetAmount = totalNetAmount.plus(netAmount);

      preparedLines.push({
        employee_id: emp.id,
        cash_advance_id: lineIn.cash_advance_id ?? null,
        base_salary: baseSalary,
        allowances,
        advance_deductions: advanceDeductions,
        other_deductions: otherDeductions,
        net_amount: netAmount,
        base_net_amount: baseNetAmount,
        bank_name_snapshot: emp.bank_name,
        bank_account_no_snapshot: emp.bank_account_no,
        note: lineIn.note ?? null,
      });
    }

    const totalBaseAmount =
      batchSnapshot.currencyCode === batchSnapshot.baseCurrencyCode
        ? totalNetAmount.toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
        : computeBaseAmount(totalNetAmount, batchSnapshot.exchangeRateToBase);

    const created = await tx.payrollBatch.create({
      data: {
        company_id: ctx.companyId,
        batch_no: batchNo,
        period_year: input.period_year,
        period_month: input.period_month,
        department_id: input.department_id ?? null,
        title: input.title,
        description: input.description ?? null,
        status: 'DRAFT',
        currency_code: batchSnapshot.currencyCode,
        exchange_rate_to_base: batchSnapshot.exchangeRateToBase,
        base_currency_code: batchSnapshot.baseCurrencyCode,
        total_base_salary: totalBaseSalary.toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP),
        total_allowances: totalAllowances.toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP),
        total_deductions: totalDeductions.toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP),
        total_net_amount: totalNetAmount.toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP),
        base_amount: totalBaseAmount,
        created_by_user_id: ctx.userId,
        custom_fields: (input.custom_fields ?? {}) as Prisma.InputJsonValue,
        lines: {
          create: preparedLines.map((l) => ({
            company_id: ctx.companyId,
            employee_id: l.employee_id,
            cash_advance_id: l.cash_advance_id,
            base_salary: l.base_salary,
            allowances: l.allowances,
            advance_deductions: l.advance_deductions,
            other_deductions: l.other_deductions,
            net_amount: l.net_amount,
            currency_code: batchSnapshot.currencyCode,
            exchange_rate_to_base: batchSnapshot.exchangeRateToBase,
            base_currency_code: batchSnapshot.baseCurrencyCode,
            base_net_amount: l.base_net_amount,
            bank_name_snapshot: l.bank_name_snapshot,
            bank_account_no_snapshot: l.bank_account_no_snapshot,
            note: l.note,
          })),
        },
      },
      include: {
        lines: {
          include: {
            employee: {
              select: {
                employee_code: true,
                name: true,
                department: { select: { name: true } },
              },
            },
          },
          orderBy: { created_at: 'asc' },
        },
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'PayrollBatch',
      entityId: created.id,
      action: 'payroll_batch.create',
      afterJson: {
        batch_no: created.batch_no,
        period_year: created.period_year,
        period_month: created.period_month,
        headcount: created.lines.length,
        total_net_amount: formatMoney(created.total_net_amount),
        currency_code: created.currency_code,
        base_amount: formatMoney(created.base_amount),
      },
      ipAddress: ctx.ipAddress,
    });

    return serializePayrollBatch(created, {
      canViewLines: true,
      lines: created.lines,
    });
  });
}

export async function submitPayrollBatch(
  basePrisma: BasePrismaClient,
  batchId: string,
  input?: {
    budget_line_id?: string | null;
    needed_by_date?: string | null;
    note?: string | null;
  },
): Promise<PayrollBatchDto> {
  const ctx = requireTenantContext();

  const submitOutcome = await runWithTenantDb(basePrisma, async (tx) => {
    await requireHrSalaryAccess(tx, ctx);

    const batch = await tx.payrollBatch.findFirst({
      where: { id: batchId, company_id: ctx.companyId },
      include: {
        company: { select: { name: true } },
        lines: {
          include: {
            employee: {
              select: {
                employee_code: true,
                name: true,
                department: { select: { name: true } },
              },
            },
          },
          orderBy: { created_at: 'asc' },
        },
      },
    });
    if (!batch) {
      throw new AppError('NOT_FOUND', 'Payroll batch not found');
    }
    if (batch.status !== 'DRAFT') {
      throw new AppError(
        'INVALID_TRANSITION',
        `Cannot submit payroll batch in status '${batch.status}'`,
      );
    }
    if (batch.lines.length === 0) {
      throw new AppError('VALIDATION_ERROR', 'Payroll batch has no lines to submit');
    }

    // Re-lock FX snapshot at submission time
    const snapshot = await resolveCurrencySnapshot(
      tx,
      ctx.companyId,
      batch.currency_code,
      batch.total_net_amount,
    );

    // Resolve department for consolidated Finance PaymentRequest (HR dept fallback)
    let deptId = batch.department_id;
    let deptName = 'HR';
    if (deptId) {
      const dept = await tx.department.findFirst({
        where: { id: deptId, company_id: ctx.companyId },
        select: { id: true, name: true },
      });
      if (dept) {
        deptId = dept.id;
        deptName = dept.name;
      }
    }
    if (!deptId) {
      const hrDept = await tx.department.findFirst({
        where: { company_id: ctx.companyId, code: 'HR' },
        select: { id: true, name: true },
      });
      const fallbackDept =
        hrDept ??
        (await tx.department.findFirst({
          where: { company_id: ctx.companyId, status: 'ACTIVE' },
          select: { id: true, name: true },
        }));
      if (!fallbackDept) {
        throw new AppError('VALIDATION_ERROR', 'No active department found for PaymentRequest');
      }
      deptId = fallbackDept.id;
      deptName = fallbackDept.name;
    }

    if (input?.budget_line_id) {
      const bl = await tx.budgetLine.findFirst({
        where: { id: input.budget_line_id, company_id: ctx.companyId },
        select: { id: true },
      });
      if (!bl) {
        throw new AppError('NOT_FOUND', 'Budget line not found');
      }
    }

    // Apply any cash advance deductions linked on payroll lines
    for (const line of batch.lines) {
      if (line.cash_advance_id && line.advance_deductions.gt(0)) {
        const adv = await tx.cashAdvance.findFirst({
          where: { id: line.cash_advance_id, company_id: ctx.companyId },
        });
        if (adv) {
          const nextSettled = adv.settled_amount
            .plus(line.advance_deductions)
            .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
          const cappedSettled = nextSettled.gt(adv.amount) ? adv.amount : nextSettled;
          const nextStatus = cappedSettled.gte(adv.amount) ? 'SETTLED' : 'PARTIALLY_SETTLED';
          await tx.cashAdvance.update({
            where: { id: adv.id },
            data: {
              settled_amount: cappedSettled,
              status: nextStatus,
              settlement_method: 'PAYROLL_DEDUCTION',
              settlement_note: `Deducted in Payroll Batch ${batch.batch_no}`,
              payroll_batch_id: batch.id,
              ...(nextStatus === 'SETTLED' ? { settled_at: new Date() } : {}),
            },
          });
        }
      }
    }

    const reqCount = (await tx.paymentRequest.count({ where: { company_id: ctx.companyId } })) + 1;
    const year = new Date().getUTCFullYear();
    const requestNo = `REQ-${year}-${String(reqCount).padStart(4, '0')}`;
    const now = new Date();

    const paymentRequest = await tx.paymentRequest.create({
      data: {
        company_id: ctx.companyId,
        request_no: requestNo,
        department_id: deptId,
        budget_line_id: input?.budget_line_id ?? null,
        requester_user_id: ctx.userId,
        title: `Payroll Batch ${batch.batch_no}: ${batch.title}`,
        description:
          input?.note ??
          `Consolidated monthly payroll (${batch.period_year}-${String(batch.period_month).padStart(2, '0')}) for ${batch.lines.length} staff. Line-level details restricted to HR & Company Manager.`,
        status: 'PENDING_APPROVAL',
        subtotal_amount: batch.total_net_amount,
        tax_amount: new Prisma.Decimal(0),
        total_amount: batch.total_net_amount,
        currency_code: snapshot.currencyCode,
        exchange_rate_to_base: snapshot.exchangeRateToBase,
        base_currency_code: snapshot.baseCurrencyCode,
        base_amount: snapshot.baseAmount,
        needed_by_date: input?.needed_by_date ? new Date(input.needed_by_date) : null,
        submitted_at: now,
        custom_fields: {
          source: 'PAYROLL_BATCH',
          payroll_batch_id: batch.id,
          batch_no: batch.batch_no,
          period_year: batch.period_year,
          period_month: batch.period_month,
          headcount: batch.lines.length,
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

    const updatedBatch = await tx.payrollBatch.update({
      where: { id: batch.id },
      data: {
        status: 'SUBMITTED',
        currency_code: snapshot.currencyCode,
        exchange_rate_to_base: snapshot.exchangeRateToBase,
        base_currency_code: snapshot.baseCurrencyCode,
        base_amount: snapshot.baseAmount,
        payment_request_id: paymentRequest.id,
        submitted_at: now,
      },
      include: {
        lines: {
          include: {
            employee: {
              select: {
                employee_code: true,
                name: true,
                department: { select: { name: true } },
              },
            },
          },
          orderBy: { created_at: 'asc' },
        },
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'PayrollBatch',
      entityId: updatedBatch.id,
      action: 'payroll_batch.submit',
      beforeJson: { status: 'DRAFT' },
      afterJson: {
        status: 'SUBMITTED',
        payment_request_id: paymentRequest.id,
        request_no: paymentRequest.request_no,
        total_net_amount: formatMoney(updatedBatch.total_net_amount),
        exchange_rate_to_base: formatRate(updatedBatch.exchange_rate_to_base),
        base_amount: formatMoney(updatedBatch.base_amount),
      },
      ipAddress: ctx.ipAddress,
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'PaymentRequest',
      entityId: paymentRequest.id,
      action: 'payment_request.create_from_payroll',
      afterJson: {
        request_no: paymentRequest.request_no,
        payroll_batch_id: updatedBatch.id,
        total_amount: formatMoney(paymentRequest.total_amount),
        currency_code: paymentRequest.currency_code,
        base_amount: formatMoney(paymentRequest.base_amount),
      },
      ipAddress: ctx.ipAddress,
    });

    return {
      dto: serializePayrollBatch(updatedBatch, {
        canViewLines: true,
        lines: updatedBatch.lines,
      }),
      alert: {
        companyName: batch.company.name,
        requestId: paymentRequest.id,
        requestNo: paymentRequest.request_no,
        title: paymentRequest.title,
        totalAmount: formatMoney(paymentRequest.total_amount),
        currencyCode: paymentRequest.currency_code,
        departmentName: deptName,
      },
    };
  });

  await sendPendingApprovalAlert(submitOutcome.alert);
  return submitOutcome.dto;
}
