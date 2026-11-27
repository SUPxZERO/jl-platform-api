import { Prisma } from '../generated/prisma/client.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import { convertBaseToDisplay, formatMoney, formatRate } from '../lib/money.js';
import { recordAuditLog } from './audit.service.js';

// ==========================================
// 1. 3–6 Month Cash-Flow Forecast
// ==========================================

export interface CashFlowMonthBucketDto {
  month: string;
  label: string;
  installments_amount: string;
  saas_renewals_amount: string;
  payroll_amount: string;
  commitments_amount: string;
  total_projected_amount: string;
}

export interface CashFlowForecastDto {
  months: number;
  base_currency_code: string;
  display_currency_code: string;
  display_rate_to_base: string;
  buckets: CashFlowMonthBucketDto[];
  totals: {
    installments_amount: string;
    saas_renewals_amount: string;
    payroll_amount: string;
    commitments_amount: string;
    total_projected_amount: string;
  };
}

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function toMonthKey(year: number, monthZeroBased: number): string {
  const m = String(monthZeroBased + 1).padStart(2, '0');
  return `${year}-${m}`;
}

function addMonths(year: number, monthZeroBased: number, offset: number): { year: number; month: number } {
  const totalMonths = year * 12 + monthZeroBased + offset;
  return {
    year: Math.floor(totalMonths / 12),
    month: totalMonths % 12,
  };
}

export async function getCashFlowForecast(
  basePrisma: BasePrismaClient,
  query: { months?: number; currency?: string },
): Promise<CashFlowForecastDto> {
  const ctx = requireTenantContext();
  const months = Math.min(Math.max(query.months ?? 6, 1), 12);

  return runWithTenantDb(basePrisma, async (tx) => {
    const currencies = await tx.currency.findMany({ where: { company_id: ctx.companyId } });
    const baseCurrency = currencies.find((c) => c.is_base);
    if (!baseCurrency) {
      throw new AppError('VALIDATION_ERROR', 'No base currency configured');
    }

    const requestedCode = query.currency?.trim().toUpperCase();
    const displayCurrency = requestedCode
      ? currencies.find((c) => c.code === requestedCode && c.is_active)
      : baseCurrency;
    if (requestedCode && !displayCurrency) {
      throw new AppError('VALIDATION_ERROR', `Display currency '${requestedCode}' is not active`);
    }

    const activeDisplay = displayCurrency ?? baseCurrency;
    const displayRate = activeDisplay.is_base
      ? new Prisma.Decimal('1.000000')
      : activeDisplay.rate_to_base;

    const now = new Date();
    const startYear = now.getUTCFullYear();
    const startMonth = now.getUTCMonth();

    const bucketsRaw: Array<{
      key: string;
      label: string;
      installmentsBase: Prisma.Decimal;
      saasBase: Prisma.Decimal;
      payrollBase: Prisma.Decimal;
      commitmentsBase: Prisma.Decimal;
    }> = [];
    const bucketIndexByKey = new Map<string, number>();

    for (let i = 0; i < months; i += 1) {
      const { year, month } = addMonths(startYear, startMonth, i);
      const key = toMonthKey(year, month);
      bucketIndexByKey.set(key, i);
      bucketsRaw.push({
        key,
        label: `${MONTH_LABELS[month]} ${year}`,
        installmentsBase: new Prisma.Decimal(0),
        saasBase: new Prisma.Decimal(0),
        payrollBase: new Prisma.Decimal(0),
        commitmentsBase: new Prisma.Decimal(0),
      });
    }

    const windowStartKey = bucketsRaw[0]!.key;
    const windowEndKey = bucketsRaw[bucketsRaw.length - 1]!.key;

    const [installments, saasSubs, payrollBatches, activeCommitments, commitmentPayments] =
      await Promise.all([
        tx.installment.findMany({
          where: {
            company_id: ctx.companyId,
            status: { in: ['SCHEDULED', 'DUE', 'OVERDUE', 'PARTIALLY_PAID'] },
            commitment: { status: { not: 'CANCELLED' } },
          },
          include: {
            commitment: {
              select: { id: true, exchange_rate_to_base: true },
            },
          },
        }),
        tx.saasSubscription.findMany({
          where: {
            company_id: ctx.companyId,
            status: 'ACTIVE',
          },
        }),
        tx.payrollBatch.findMany({
          where: {
            company_id: ctx.companyId,
            status: { in: ['DRAFT', 'SUBMITTED', 'APPROVED'] },
          },
          include: {
            payment_request: { select: { status: true } },
          },
        }),
        tx.commitment.findMany({
          where: {
            company_id: ctx.companyId,
            status: { in: ['ACTIVE', 'PARTIALLY_PAID'] },
          },
          select: {
            id: true,
            base_amount: true,
            end_date: true,
          },
        }),
        tx.payment.findMany({
          where: {
            company_id: ctx.companyId,
            commitment_id: { not: null },
            status: 'POSTED',
          },
          select: {
            commitment_id: true,
            payment_type: true,
            base_amount: true,
          },
        }),
      ]);

    // 1. Installments due in window (past-due falls into month 0)
    const scheduledInstallmentsByCommitment = new Map<string, Prisma.Decimal>();
    for (const inst of installments) {
      const remainingOrig = inst.amount.minus(inst.paid_amount);
      if (remainingOrig.lte(0)) continue;

      const rate = inst.commitment.exchange_rate_to_base;
      const remainingBase = rate.gt(0)
        ? remainingOrig.div(rate).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
        : inst.base_amount;

      const prevForComm = scheduledInstallmentsByCommitment.get(inst.commitment_id) ?? new Prisma.Decimal(0);
      scheduledInstallmentsByCommitment.set(inst.commitment_id, prevForComm.plus(remainingBase));

      const instKey = toMonthKey(inst.due_date.getUTCFullYear(), inst.due_date.getUTCMonth());
      const bucketIdx =
        instKey < windowStartKey
          ? 0
          : bucketIndexByKey.get(instKey);
      if (bucketIdx !== undefined) {
        bucketsRaw[bucketIdx]!.installmentsBase = bucketsRaw[bucketIdx]!.installmentsBase.plus(remainingBase);
      }
    }

    // 2. Remaining approved commitments not already covered by scheduled installments
    const paidBaseByCommitment = new Map<string, Prisma.Decimal>();
    for (const p of commitmentPayments) {
      if (!p.commitment_id) continue;
      const prev = paidBaseByCommitment.get(p.commitment_id) ?? new Prisma.Decimal(0);
      const signed = p.payment_type === 'STANDARD' ? p.base_amount : p.base_amount.neg();
      paidBaseByCommitment.set(p.commitment_id, prev.plus(signed));
    }

    for (const comm of activeCommitments) {
      const paidBase = paidBaseByCommitment.get(comm.id) ?? new Prisma.Decimal(0);
      const remainingCommitmentBase = comm.base_amount.minus(paidBase);
      const coveredByInstallments = scheduledInstallmentsByCommitment.get(comm.id) ?? new Prisma.Decimal(0);
      const unscheduledRemainder = remainingCommitmentBase.minus(coveredByInstallments);

      if (unscheduledRemainder.gt(new Prisma.Decimal('0.01'))) {
        let bucketIdx = 0;
        if (comm.end_date) {
          const endKey = toMonthKey(comm.end_date.getUTCFullYear(), comm.end_date.getUTCMonth());
          if (endKey >= windowStartKey && endKey <= windowEndKey) {
            bucketIdx = bucketIndexByKey.get(endKey) ?? 0;
          } else if (endKey > windowEndKey) {
            continue;
          }
        }
        bucketsRaw[bucketIdx]!.commitmentsBase =
          bucketsRaw[bucketIdx]!.commitmentsBase.plus(unscheduledRemainder);
      }
    }

    // 3. Recurring SaaS subscription renewals across forecast horizon
    for (const sub of saasSubs) {
      const cycleStep =
        sub.billing_cycle === 'MONTHLY'
          ? 1
          : sub.billing_cycle === 'QUARTERLY'
            ? 3
            : sub.billing_cycle === 'ANNUAL'
              ? 12
              : 0;

      let cursorYear = sub.renewal_date.getUTCFullYear();
      let cursorMonth = sub.renewal_date.getUTCMonth();

      if (cycleStep === 0 || !sub.auto_renew) {
        const key = toMonthKey(cursorYear, cursorMonth);
        const idx = bucketIndexByKey.get(key);
        if (idx !== undefined) {
          bucketsRaw[idx]!.saasBase = bucketsRaw[idx]!.saasBase.plus(sub.base_cost);
        }
        continue;
      }

      // Advance cursor forward until >= windowStartKey
      let safety = 0;
      while (toMonthKey(cursorYear, cursorMonth) < windowStartKey && safety < 120) {
        const next = addMonths(cursorYear, cursorMonth, cycleStep);
        cursorYear = next.year;
        cursorMonth = next.month;
        safety += 1;
      }

      while (toMonthKey(cursorYear, cursorMonth) <= windowEndKey && safety < 240) {
        const idx = bucketIndexByKey.get(toMonthKey(cursorYear, cursorMonth));
        if (idx !== undefined) {
          bucketsRaw[idx]!.saasBase = bucketsRaw[idx]!.saasBase.plus(sub.base_cost);
        }
        const next = addMonths(cursorYear, cursorMonth, cycleStep);
        cursorYear = next.year;
        cursorMonth = next.month;
        safety += 1;
      }
    }

    // 4. Planned Payroll Batches (exclude batches whose PaymentRequest is already PAID)
    for (const batch of payrollBatches) {
      if (batch.payment_request?.status === 'PAID') continue;
      const batchKey = toMonthKey(batch.period_year, batch.period_month - 1);
      const idx =
        batchKey < windowStartKey
          ? 0
          : bucketIndexByKey.get(batchKey);
      if (idx !== undefined) {
        bucketsRaw[idx]!.payrollBase = bucketsRaw[idx]!.payrollBase.plus(batch.base_amount);
      }
    }

    let totalInstDisp = new Prisma.Decimal(0);
    let totalSaasDisp = new Prisma.Decimal(0);
    let totalPayrollDisp = new Prisma.Decimal(0);
    let totalCommDisp = new Prisma.Decimal(0);
    let grandTotalDisp = new Prisma.Decimal(0);

    const buckets: CashFlowMonthBucketDto[] = bucketsRaw.map((b) => {
      const instDisp = convertBaseToDisplay(b.installmentsBase, displayRate);
      const saasDisp = convertBaseToDisplay(b.saasBase, displayRate);
      const payrollDisp = convertBaseToDisplay(b.payrollBase, displayRate);
      const commDisp = convertBaseToDisplay(b.commitmentsBase, displayRate);
      const totalDisp = instDisp.plus(saasDisp).plus(payrollDisp).plus(commDisp);

      totalInstDisp = totalInstDisp.plus(instDisp);
      totalSaasDisp = totalSaasDisp.plus(saasDisp);
      totalPayrollDisp = totalPayrollDisp.plus(payrollDisp);
      totalCommDisp = totalCommDisp.plus(commDisp);
      grandTotalDisp = grandTotalDisp.plus(totalDisp);

      return {
        month: b.key,
        label: b.label,
        installments_amount: formatMoney(instDisp),
        saas_renewals_amount: formatMoney(saasDisp),
        payroll_amount: formatMoney(payrollDisp),
        commitments_amount: formatMoney(commDisp),
        total_projected_amount: formatMoney(totalDisp),
      };
    });

    return {
      months,
      base_currency_code: baseCurrency.code,
      display_currency_code: activeDisplay.code,
      display_rate_to_base: formatRate(displayRate),
      buckets,
      totals: {
        installments_amount: formatMoney(totalInstDisp),
        saas_renewals_amount: formatMoney(totalSaasDisp),
        payroll_amount: formatMoney(totalPayrollDisp),
        commitments_amount: formatMoney(totalCommDisp),
        total_projected_amount: formatMoney(grandTotalDisp),
      },
    };
  });
}

// ==========================================
// 2. Saved Filter Presets
// ==========================================

export interface SavedFilterPresetDto {
  id: string;
  company_id: string;
  user_id: string;
  page_key: string;
  name: string;
  query_params_json: Record<string, unknown>;
  is_shared: boolean;
  created_at: string;
  updated_at: string;
}

function serializePreset(row: {
  id: string;
  company_id: string;
  user_id: string;
  page_key: string;
  name: string;
  query_params_json: Prisma.JsonValue;
  is_shared: boolean;
  created_at: Date;
  updated_at: Date;
}): SavedFilterPresetDto {
  return {
    id: row.id,
    company_id: row.company_id,
    user_id: row.user_id,
    page_key: row.page_key,
    name: row.name,
    query_params_json: (row.query_params_json ?? {}) as Record<string, unknown>,
    is_shared: row.is_shared,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export async function listSavedFilterPresets(
  basePrisma: BasePrismaClient,
  query: { page_key?: string },
): Promise<SavedFilterPresetDto[]> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const rows = await tx.savedFilterPreset.findMany({
      where: {
        company_id: ctx.companyId,
        ...(query.page_key ? { page_key: query.page_key } : {}),
        OR: [{ user_id: ctx.userId }, { is_shared: true }],
      },
      orderBy: [{ is_shared: 'desc' }, { created_at: 'desc' }],
    });
    return rows.map(serializePreset);
  });
}

export async function createSavedFilterPreset(
  basePrisma: BasePrismaClient,
  input: {
    page_key: string;
    name: string;
    query_params_json: Record<string, unknown>;
    is_shared: boolean;
  },
): Promise<SavedFilterPresetDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const created = await tx.savedFilterPreset.create({
      data: {
        company_id: ctx.companyId,
        user_id: ctx.userId,
        page_key: input.page_key,
        name: input.name,
        query_params_json: input.query_params_json as Prisma.InputJsonValue,
        is_shared: input.is_shared,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'SavedFilterPreset',
      entityId: created.id,
      action: 'filter_preset.create',
      afterJson: {
        page_key: created.page_key,
        name: created.name,
        is_shared: created.is_shared,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializePreset(created);
  });
}

export async function deleteSavedFilterPreset(
  basePrisma: BasePrismaClient,
  presetId: string,
): Promise<{ deleted: boolean; id: string }> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.savedFilterPreset.findFirst({
      where: { id: presetId, company_id: ctx.companyId },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Saved filter preset not found');
    }
    const canDelete =
      existing.user_id === ctx.userId ||
      ctx.role === 'DEVELOPER_ADMIN' ||
      ctx.role === 'COMPANY_OWNER';
    if (!canDelete) {
      throw new AppError('FORBIDDEN', 'Cannot delete another user’s filter preset');
    }

    await tx.savedFilterPreset.delete({ where: { id: existing.id } });
    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'SavedFilterPreset',
      entityId: existing.id,
      action: 'filter_preset.delete',
      beforeJson: {
        page_key: existing.page_key,
        name: existing.name,
      },
      ipAddress: ctx.ipAddress,
    });

    return { deleted: true, id: existing.id };
  });
}

// ==========================================
// 3. Unified Cmd+K Global Search
// ==========================================

export type SearchEntityType =
  | 'PaymentRequest'
  | 'Payee'
  | 'Employee'
  | 'Project'
  | 'HardwareAsset'
  | 'SaasSubscription';

export interface SearchResultItemDto {
  id: string;
  entity_type: SearchEntityType;
  title: string;
  subtitle: string | null;
  code: string | null;
  status: string;
  deep_link: string;
}

export interface GlobalSearchResultDto {
  query: string;
  total: number;
  groups: {
    payment_requests: SearchResultItemDto[];
    payees: SearchResultItemDto[];
    employees: SearchResultItemDto[];
    projects: SearchResultItemDto[];
    hardware_assets: SearchResultItemDto[];
    saas_subscriptions: SearchResultItemDto[];
  };
  items: SearchResultItemDto[];
}

export async function globalSearch(
  basePrisma: BasePrismaClient,
  input: { q: string; limit?: number },
): Promise<GlobalSearchResultDto> {
  const ctx = requireTenantContext();
  const q = input.q.trim();
  const take = Math.min(Math.max(input.limit ?? 5, 1), 20);

  return runWithTenantDb(basePrisma, async (tx) => {
    const [requests, payees, employees, projects, hardware, saas] = await Promise.all([
      tx.paymentRequest.findMany({
        where: {
          company_id: ctx.companyId,
          OR: [
            { request_no: { contains: q, mode: 'insensitive' } },
            { title: { contains: q, mode: 'insensitive' } },
            { description: { contains: q, mode: 'insensitive' } },
          ],
        },
        select: {
          id: true,
          request_no: true,
          title: true,
          status: true,
          total_amount: true,
          currency_code: true,
        },
        orderBy: { created_at: 'desc' },
        take,
      }),
      tx.payee.findMany({
        where: {
          company_id: ctx.companyId,
          OR: [
            { code: { contains: q, mode: 'insensitive' } },
            { name: { contains: q, mode: 'insensitive' } },
            { tax_id: { contains: q, mode: 'insensitive' } },
          ],
        },
        select: {
          id: true,
          code: true,
          name: true,
          payee_type: true,
          is_active: true,
        },
        orderBy: { name: 'asc' },
        take,
      }),
      tx.employee.findMany({
        where: {
          company_id: ctx.companyId,
          OR: [
            { employee_code: { contains: q, mode: 'insensitive' } },
            { name: { contains: q, mode: 'insensitive' } },
            { job_title: { contains: q, mode: 'insensitive' } },
            { email: { contains: q, mode: 'insensitive' } },
          ],
        },
        select: {
          id: true,
          employee_code: true,
          name: true,
          job_title: true,
          status: true,
        },
        orderBy: { name: 'asc' },
        take,
      }),
      tx.project.findMany({
        where: {
          company_id: ctx.companyId,
          OR: [
            { project_no: { contains: q, mode: 'insensitive' } },
            { name: { contains: q, mode: 'insensitive' } },
            { description: { contains: q, mode: 'insensitive' } },
          ],
        },
        select: {
          id: true,
          project_no: true,
          name: true,
          status: true,
        },
        orderBy: { created_at: 'desc' },
        take,
      }),
      tx.hardwareAsset.findMany({
        where: {
          company_id: ctx.companyId,
          OR: [
            { asset_tag: { contains: q, mode: 'insensitive' } },
            { model_name: { contains: q, mode: 'insensitive' } },
            { serial_number: { contains: q, mode: 'insensitive' } },
            { category: { contains: q, mode: 'insensitive' } },
          ],
        },
        select: {
          id: true,
          asset_tag: true,
          model_name: true,
          category: true,
          status: true,
        },
        orderBy: { created_at: 'desc' },
        take,
      }),
      tx.saasSubscription.findMany({
        where: {
          company_id: ctx.companyId,
          OR: [
            { name: { contains: q, mode: 'insensitive' } },
            { vendor: { contains: q, mode: 'insensitive' } },
          ],
        },
        select: {
          id: true,
          name: true,
          vendor: true,
          status: true,
        },
        orderBy: { name: 'asc' },
        take,
      }),
    ]);

    const payment_requests: SearchResultItemDto[] = requests.map((r) => ({
      id: r.id,
      entity_type: 'PaymentRequest',
      title: r.title,
      subtitle: `${formatMoney(r.total_amount)} ${r.currency_code}`,
      code: r.request_no,
      status: r.status,
      deep_link: `/requests/${r.id}`,
    }));

    const payeeItems: SearchResultItemDto[] = payees.map((p) => ({
      id: p.id,
      entity_type: 'Payee',
      title: p.name,
      subtitle: p.payee_type,
      code: p.code,
      status: p.is_active ? 'ACTIVE' : 'INACTIVE',
      deep_link: `/payees/${p.id}`,
    }));

    const employeeItems: SearchResultItemDto[] = employees.map((e) => ({
      id: e.id,
      entity_type: 'Employee',
      title: e.name,
      subtitle: e.job_title,
      code: e.employee_code,
      status: e.status,
      deep_link: `/hr/employees/${e.id}`,
    }));

    const projectItems: SearchResultItemDto[] = projects.map((p) => ({
      id: p.id,
      entity_type: 'Project',
      title: p.name,
      subtitle: null,
      code: p.project_no,
      status: p.status,
      deep_link: `/projects/${p.id}`,
    }));

    const hardwareItems: SearchResultItemDto[] = hardware.map((h) => ({
      id: h.id,
      entity_type: 'HardwareAsset',
      title: h.model_name,
      subtitle: h.category,
      code: h.asset_tag,
      status: h.status,
      deep_link: `/it/hardware/${h.id}`,
    }));

    const saasItems: SearchResultItemDto[] = saas.map((s) => ({
      id: s.id,
      entity_type: 'SaasSubscription',
      title: s.name,
      subtitle: s.vendor,
      code: null,
      status: s.status,
      deep_link: `/it/subscriptions/${s.id}`,
    }));

    const items = [
      ...payment_requests,
      ...payeeItems,
      ...employeeItems,
      ...projectItems,
      ...hardwareItems,
      ...saasItems,
    ];

    return {
      query: q,
      total: items.length,
      groups: {
        payment_requests,
        payees: payeeItems,
        employees: employeeItems,
        projects: projectItems,
        hardware_assets: hardwareItems,
        saas_subscriptions: saasItems,
      },
      items,
    };
  });
}
