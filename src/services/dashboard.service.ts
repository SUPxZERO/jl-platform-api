import { Prisma } from '../generated/prisma/client.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import { convertBaseToDisplay, formatMoney, toDecimal } from '../lib/money.js';

export interface DashboardOverviewDto {
  fiscalYear: number;
  departmentFilter: string;
  baseCurrencyCode: string;
  displayCurrencyCode: string;
  displayRateToBase: string;
  kpis: {
    totalBudget: string;
    committed: string;
    actualPaid: string;
    approvedNotCommitted: string;
    availableBalance: string;
    remainingToPay: string;
  };
  monthlySeries: Array<{
    month: number;
    label: string;
    budgetPlanned: string;
    actualCashOut: string;
  }>;
  spendByDepartment: Array<{
    departmentId: string;
    departmentCode: string;
    departmentName: string;
    approved: string;
    committed: string;
    actualPaid: string;
  }>;
  spendByCategory: Array<{
    categoryCode: string;
    categoryName: string;
    approved: string;
    committed: string;
    actualPaid: string;
  }>;
  actionQueue: {
    pendingApprovals: Array<{
      id: string;
      request_no: string;
      title: string;
      department_name: string;
      total_amount: string;
      currency_code: string;
      display_amount: string;
      over_budget: boolean;
      submitted_at: string | null;
    }>;
    overdueInstallments: Array<{
      id: string;
      commitment_id: string;
      commitment_no: string;
      title: string;
      due_date: string;
      remaining_amount: string;
      currency_code: string;
      display_remaining_amount: string;
    }>;
  };
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export async function getDashboardOverview(
  basePrisma: BasePrismaClient,
  query: {
    dept?: string;
    currency?: string;
    fiscalYear?: number;
  },
): Promise<DashboardOverviewDto> {
  const ctx = requireTenantContext();
  const fiscalYear = query.fiscalYear ?? new Date().getUTCFullYear();

  return runWithTenantDb(basePrisma, async (tx) => {
    const currencies = await tx.currency.findMany({
      where: { company_id: ctx.companyId },
    });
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

    const rateByCode = new Map<string, Prisma.Decimal>();
    for (const c of currencies) {
      rateByCode.set(c.code, c.is_base ? new Prisma.Decimal(1) : c.rate_to_base);
    }

    // Normalize any historical row's locked base_amount into the current base currency for display,
    // without ever mutating historical records.
    const normalizeToCurrentBase = (
      baseAmount: Prisma.Decimal | string | number,
      rowBaseCurrencyCode: string,
    ): Prisma.Decimal => {
      const amt = toDecimal(baseAmount);
      if (rowBaseCurrencyCode === baseCurrency.code) {
        return amt;
      }
      const oldBaseRate = rateByCode.get(rowBaseCurrencyCode);
      if (!oldBaseRate || oldBaseRate.lte(0)) {
        return amt;
      }
      return amt.div(oldBaseRate).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
    };

    const toDisplayStr = (currentBaseAmt: Prisma.Decimal): string =>
      formatMoney(convertBaseToDisplay(currentBaseAmt, displayRate));

    let deptId: string | null = null;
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

    // SQL aggregation under FORCE ROW LEVEL SECURITY (jl_app)
    const budgetRows = await tx.$queryRaw<
      Array<{
        department_id: string | null;
        category_code: string;
        category_name: string;
        base_currency_code: string;
        total_approved: string;
      }>
    >`
      SELECT
        COALESCE(bl.department_id, b.department_id) AS department_id,
        bl.category_code,
        bl.name AS category_name,
        bl.base_currency_code,
        COALESCE(SUM(bl.approved_base_amount), 0)::text AS total_approved
      FROM "budget_lines" bl
      JOIN "budgets" b ON b.id = bl.budget_id
      WHERE b.fiscal_year = ${fiscalYear}
        AND b.status <> 'CANCELLED'
        AND (${deptId}::uuid IS NULL OR COALESCE(bl.department_id, b.department_id) = ${deptId}::uuid)
      GROUP BY COALESCE(bl.department_id, b.department_id), bl.category_code, bl.name, bl.base_currency_code
    `;

    const commitmentRows = await tx.$queryRaw<
      Array<{
        department_id: string;
        category_code: string | null;
        base_currency_code: string;
        total_committed: string;
      }>
    >`
      SELECT
        c.department_id,
        bl.category_code,
        c.base_currency_code,
        COALESCE(SUM(c.base_amount), 0)::text AS total_committed
      FROM "commitments" c
      LEFT JOIN "budget_lines" bl ON bl.id = c.budget_line_id
      WHERE c.status <> 'CANCELLED'
        AND (${deptId}::uuid IS NULL OR c.department_id = ${deptId}::uuid)
      GROUP BY c.department_id, bl.category_code, c.base_currency_code
    `;

    const ancRows = await tx.$queryRaw<
      Array<{
        base_currency_code: string;
        total_anc: string;
      }>
    >`
      SELECT
        pr.base_currency_code,
        COALESCE(SUM(pr.base_amount), 0)::text AS total_anc
      FROM "payment_requests" pr
      WHERE pr.status = 'APPROVED'
        AND (${deptId}::uuid IS NULL OR pr.department_id = ${deptId}::uuid)
      GROUP BY pr.base_currency_code
    `;

    const paymentRows = await tx.$queryRaw<
      Array<{
        department_id: string;
        category_code: string | null;
        has_commitment: boolean;
        payment_month: number;
        base_currency_code: string;
        net_paid: string;
      }>
    >`
      SELECT
        p.department_id,
        bl.category_code,
        (p.commitment_id IS NOT NULL) AS has_commitment,
        EXTRACT(MONTH FROM p.paid_at)::int AS payment_month,
        p.base_currency_code,
        COALESCE(
          SUM(CASE WHEN p.payment_type = 'STANDARD' THEN p.base_amount ELSE -p.base_amount END),
          0
        )::text AS net_paid
      FROM "payments" p
      LEFT JOIN "budget_lines" bl ON bl.id = p.budget_line_id
      WHERE p.status = 'POSTED'
        AND EXTRACT(YEAR FROM p.paid_at)::int = ${fiscalYear}
        AND (${deptId}::uuid IS NULL OR p.department_id = ${deptId}::uuid)
      GROUP BY p.department_id, bl.category_code, (p.commitment_id IS NOT NULL), EXTRACT(MONTH FROM p.paid_at)::int, p.base_currency_code
    `;

    const departments = await tx.department.findMany({
      where: { company_id: ctx.companyId },
      select: { id: true, code: true, name: true },
    });
    const deptInfoMap = new Map(departments.map((d) => [d.id, d]));

    let totalBudgetBase = new Prisma.Decimal(0);
    let totalCommittedBase = new Prisma.Decimal(0);
    let totalAncBase = new Prisma.Decimal(0);
    let totalActualPaidBase = new Prisma.Decimal(0);
    let totalCommittedPaidBase = new Prisma.Decimal(0);
    let totalDirectPaidBase = new Prisma.Decimal(0);

    const deptAgg = new Map<
      string,
      { approved: Prisma.Decimal; committed: Prisma.Decimal; paid: Prisma.Decimal }
    >();
    const catAgg = new Map<
      string,
      { name: string; approved: Prisma.Decimal; committed: Prisma.Decimal; paid: Prisma.Decimal }
    >();
    const monthlyPaid = new Array<Prisma.Decimal>(12).fill(new Prisma.Decimal(0));

    const ensureDept = (id: string | null) => {
      const key = id ?? 'UNASSIGNED';
      let entry = deptAgg.get(key);
      if (!entry) {
        entry = {
          approved: new Prisma.Decimal(0),
          committed: new Prisma.Decimal(0),
          paid: new Prisma.Decimal(0),
        };
        deptAgg.set(key, entry);
      }
      return entry;
    };

    const ensureCat = (code: string | null, name?: string) => {
      const key = code ?? 'UNALLOCATED';
      let entry = catAgg.get(key);
      if (!entry) {
        entry = {
          name: name ?? key,
          approved: new Prisma.Decimal(0),
          committed: new Prisma.Decimal(0),
          paid: new Prisma.Decimal(0),
        };
        catAgg.set(key, entry);
      }
      return entry;
    };

    for (const r of budgetRows) {
      const val = normalizeToCurrentBase(r.total_approved, r.base_currency_code);
      totalBudgetBase = totalBudgetBase.plus(val);
      ensureDept(r.department_id).approved = ensureDept(r.department_id).approved.plus(val);
      ensureCat(r.category_code, r.category_name).approved = ensureCat(
        r.category_code,
        r.category_name,
      ).approved.plus(val);
    }

    for (const r of commitmentRows) {
      const val = normalizeToCurrentBase(r.total_committed, r.base_currency_code);
      totalCommittedBase = totalCommittedBase.plus(val);
      ensureDept(r.department_id).committed = ensureDept(r.department_id).committed.plus(val);
      ensureCat(r.category_code).committed = ensureCat(r.category_code).committed.plus(val);
    }

    for (const r of ancRows) {
      totalAncBase = totalAncBase.plus(normalizeToCurrentBase(r.total_anc, r.base_currency_code));
    }

    for (const r of paymentRows) {
      const val = normalizeToCurrentBase(r.net_paid, r.base_currency_code);
      totalActualPaidBase = totalActualPaidBase.plus(val);
      if (r.has_commitment) {
        totalCommittedPaidBase = totalCommittedPaidBase.plus(val);
      } else {
        totalDirectPaidBase = totalDirectPaidBase.plus(val);
      }
      ensureDept(r.department_id).paid = ensureDept(r.department_id).paid.plus(val);
      ensureCat(r.category_code).paid = ensureCat(r.category_code).paid.plus(val);

      const mIdx = r.payment_month - 1;
      if (mIdx >= 0 && mIdx < 12) {
        monthlyPaid[mIdx] = monthlyPaid[mIdx]!.plus(val);
      }
    }

    const availableBase = totalBudgetBase
      .minus(totalCommittedBase)
      .minus(totalAncBase)
      .minus(totalDirectPaidBase);
    const remainingToPayBase = totalCommittedBase.minus(totalCommittedPaidBase);
    const monthlyBudgetBase = totalBudgetBase.div(12).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);

    // Requires Your Action Queue
    const [pendingRequests, overdueInsts] = await Promise.all([
      tx.paymentRequest.findMany({
        where: {
          company_id: ctx.companyId,
          status: 'PENDING_APPROVAL',
          ...(deptId ? { department_id: deptId } : {}),
        },
        include: {
          department: { select: { name: true } },
        },
        orderBy: { submitted_at: 'asc' },
        take: 25,
      }),
      tx.installment.findMany({
        where: {
          company_id: ctx.companyId,
          status: { in: ['SCHEDULED', 'DUE', 'OVERDUE', 'PARTIALLY_PAID'] },
          due_date: { lt: new Date() },
          commitment: {
            status: { not: 'CANCELLED' },
            ...(deptId ? { department_id: deptId } : {}),
          },
        },
        include: {
          commitment: {
            select: {
              id: true,
              commitment_no: true,
              currency_code: true,
              exchange_rate_to_base: true,
              base_currency_code: true,
            },
          },
        },
        orderBy: { due_date: 'asc' },
        take: 25,
      }),
    ]);

    return {
      fiscalYear,
      departmentFilter: query.dept ?? 'all',
      baseCurrencyCode: baseCurrency.code,
      displayCurrencyCode: activeDisplay.code,
      displayRateToBase: displayRate.toFixed(6),
      kpis: {
        totalBudget: toDisplayStr(totalBudgetBase),
        committed: toDisplayStr(totalCommittedBase),
        actualPaid: toDisplayStr(totalActualPaidBase),
        approvedNotCommitted: toDisplayStr(totalAncBase),
        availableBalance: toDisplayStr(availableBase),
        remainingToPay: toDisplayStr(remainingToPayBase),
      },
      monthlySeries: MONTH_LABELS.map((label, idx) => ({
        month: idx + 1,
        label,
        budgetPlanned: toDisplayStr(monthlyBudgetBase),
        actualCashOut: toDisplayStr(monthlyPaid[idx]!),
      })),
      spendByDepartment: Array.from(deptAgg.entries())
        .filter(([id]) => id !== 'UNASSIGNED')
        .map(([id, vals]) => {
          const info = deptInfoMap.get(id);
          return {
            departmentId: id,
            departmentCode: info?.code ?? 'N/A',
            departmentName: info?.name ?? 'Unknown',
            approved: toDisplayStr(vals.approved),
            committed: toDisplayStr(vals.committed),
            actualPaid: toDisplayStr(vals.paid),
          };
        }),
      spendByCategory: Array.from(catAgg.entries()).map(([code, vals]) => ({
        categoryCode: code,
        categoryName: vals.name,
        approved: toDisplayStr(vals.approved),
        committed: toDisplayStr(vals.committed),
        actualPaid: toDisplayStr(vals.paid),
      })),
      actionQueue: {
        pendingApprovals: pendingRequests.map((r) => ({
          id: r.id,
          request_no: r.request_no,
          title: r.title,
          department_name: r.department.name,
          total_amount: formatMoney(r.total_amount),
          currency_code: r.currency_code,
          display_amount: toDisplayStr(normalizeToCurrentBase(r.base_amount, r.base_currency_code)),
          over_budget: Boolean(r.over_budget_justification || r.emergency_override_at),
          submitted_at: r.submitted_at ? r.submitted_at.toISOString() : null,
        })),
        overdueInstallments: overdueInsts.map((i) => {
          const remAmt = i.amount.minus(i.paid_amount);
          const remBase = remAmt
            .div(i.commitment.exchange_rate_to_base)
            .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
          return {
            id: i.id,
            commitment_id: i.commitment.id,
            commitment_no: i.commitment.commitment_no,
            title: i.title,
            due_date: i.due_date.toISOString(),
            remaining_amount: formatMoney(remAmt),
            currency_code: i.commitment.currency_code,
            display_remaining_amount: toDisplayStr(
              normalizeToCurrentBase(remBase, i.commitment.base_currency_code),
            ),
          };
        }),
      },
    };
  });
}
