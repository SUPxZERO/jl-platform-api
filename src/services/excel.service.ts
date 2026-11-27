import ExcelJS from 'exceljs';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import { getDashboardOverview } from './dashboard.service.js';
import { requireHrSalaryAccess } from './hr-employee.service.js';

function styleHeaderRow(row: ExcelJS.Row): void {
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  row.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF1E293B' },
  };
  row.alignment = { vertical: 'middle' };
}

export async function generateFinanceWorkbookXlsx(
  basePrisma: BasePrismaClient,
  query: { dept?: string; currency?: string; fiscalYear?: number },
): Promise<{ buffer: Uint8Array; filename: string }> {
  const ctx = requireTenantContext();
  const overview = await getDashboardOverview(basePrisma, query);

  const { companyName, requests, installments, payments } = await runWithTenantDb(
    basePrisma,
    async (tx) => {
      const [company, reqs, insts, pays] = await Promise.all([
        tx.company.findUnique({ where: { id: ctx.companyId }, select: { name: true } }),
        tx.paymentRequest.findMany({
          where: { company_id: ctx.companyId },
          include: { department: { select: { name: true } }, payee: { select: { name: true } } },
          orderBy: { created_at: 'desc' },
        }),
        tx.installment.findMany({
          where: { company_id: ctx.companyId },
          include: { commitment: { select: { commitment_no: true, currency_code: true } } },
          orderBy: { due_date: 'asc' },
        }),
        tx.payment.findMany({
          where: { company_id: ctx.companyId },
          include: { department: { select: { name: true } }, payee: { select: { name: true } } },
          orderBy: { paid_at: 'desc' },
        }),
      ]);

      return {
        companyName: company?.name ?? 'JL Platform',
        requests: reqs,
        installments: insts,
        payments: pays,
      };
    },
  );

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SEPAKAM JL Platform API';
  workbook.created = new Date();

  // Sheet 1: Summary
  const summarySheet = workbook.addWorksheet('Summary');
  summarySheet.columns = [
    { header: 'Metric', key: 'metric', width: 34 },
    { header: 'Value', key: 'value', width: 24 },
    { header: 'Currency', key: 'currency', width: 14 },
  ];
  styleHeaderRow(summarySheet.getRow(1));
  summarySheet.addRows([
    { metric: 'Company', value: companyName, currency: '' },
    { metric: 'Fiscal Year', value: overview.fiscalYear, currency: '' },
    { metric: 'Department Scope', value: overview.departmentFilter, currency: '' },
    { metric: 'Total Approved Budget', value: Number(overview.kpis.totalBudget), currency: overview.displayCurrencyCode },
    { metric: 'Committed (Active POs/Contracts)', value: Number(overview.kpis.committed), currency: overview.displayCurrencyCode },
    { metric: 'Approved Not Committed', value: Number(overview.kpis.approvedNotCommitted), currency: overview.displayCurrencyCode },
    { metric: 'Actual Paid (Net)', value: Number(overview.kpis.actualPaid), currency: overview.displayCurrencyCode },
    { metric: 'Available Balance', value: Number(overview.kpis.availableBalance), currency: overview.displayCurrencyCode },
    { metric: 'Remaining to Pay', value: Number(overview.kpis.remainingToPay), currency: overview.displayCurrencyCode },
  ]);

  // Sheet 2: Requests
  const requestsSheet = workbook.addWorksheet('Requests');
  requestsSheet.columns = [
    { header: 'Request No', key: 'request_no', width: 18 },
    { header: 'Title', key: 'title', width: 32 },
    { header: 'Department', key: 'department', width: 18 },
    { header: 'Payee', key: 'payee', width: 24 },
    { header: 'Status', key: 'status', width: 18 },
    { header: 'Subtotal', key: 'subtotal', width: 16 },
    { header: 'Tax', key: 'tax', width: 14 },
    { header: 'Total', key: 'total', width: 16 },
    { header: 'Currency', key: 'currency', width: 10 },
    { header: 'FX Rate', key: 'rate', width: 14 },
    { header: 'Base Amount', key: 'base_amount', width: 16 },
    { header: 'Base Currency', key: 'base_currency', width: 14 },
    { header: 'Tax Invoice No', key: 'tax_invoice_no', width: 18 },
  ];
  styleHeaderRow(requestsSheet.getRow(1));
  for (const r of requests) {
    requestsSheet.addRow({
      request_no: r.request_no,
      title: r.title,
      department: r.department.name,
      payee: r.payee?.name ?? '',
      status: r.status,
      subtotal: Number(r.subtotal_amount.toFixed(4)),
      tax: Number(r.tax_amount.toFixed(4)),
      total: Number(r.total_amount.toFixed(4)),
      currency: r.currency_code,
      rate: Number(r.exchange_rate_to_base.toFixed(6)),
      base_amount: Number(r.base_amount.toFixed(4)),
      base_currency: r.base_currency_code,
      tax_invoice_no: r.tax_invoice_no ?? '',
    });
  }

  // Sheet 3: Installments
  const installmentsSheet = workbook.addWorksheet('Installments');
  installmentsSheet.columns = [
    { header: 'Commitment No', key: 'commitment_no', width: 18 },
    { header: 'Seq', key: 'sequence_no', width: 8 },
    { header: 'Title', key: 'title', width: 30 },
    { header: 'Due Date', key: 'due_date', width: 14 },
    { header: 'Amount', key: 'amount', width: 16 },
    { header: 'Paid Amount', key: 'paid_amount', width: 16 },
    { header: 'Remaining', key: 'remaining', width: 16 },
    { header: 'Currency', key: 'currency', width: 10 },
    { header: 'Retention Release', key: 'is_retention', width: 16 },
    { header: 'Status', key: 'status', width: 16 },
  ];
  styleHeaderRow(installmentsSheet.getRow(1));
  for (const i of installments) {
    const remaining = i.amount.minus(i.paid_amount);
    installmentsSheet.addRow({
      commitment_no: i.commitment.commitment_no,
      sequence_no: i.sequence_no,
      title: i.title,
      due_date: i.due_date.toISOString().slice(0, 10),
      amount: Number(i.amount.toFixed(4)),
      paid_amount: Number(i.paid_amount.toFixed(4)),
      remaining: Number((remaining.lt(0) ? 0 : remaining).toFixed(4)),
      currency: i.commitment.currency_code,
      is_retention: i.is_retention_release ? 'YES' : 'NO',
      status: i.status,
    });
  }

  // Sheet 4: Payments
  const paymentsSheet = workbook.addWorksheet('Payments');
  paymentsSheet.columns = [
    { header: 'Voucher No', key: 'voucher_no', width: 18 },
    { header: 'Type', key: 'payment_type', width: 14 },
    { header: 'Status', key: 'status', width: 12 },
    { header: 'Paid Date', key: 'paid_at', width: 14 },
    { header: 'Department', key: 'department', width: 18 },
    { header: 'Payee', key: 'payee', width: 24 },
    { header: 'Method', key: 'payment_method', width: 16 },
    { header: 'Bank Ref', key: 'bank_reference', width: 18 },
    { header: 'Subtotal', key: 'subtotal', width: 16 },
    { header: 'Tax', key: 'tax', width: 14 },
    { header: 'Total', key: 'total', width: 16 },
    { header: 'Currency', key: 'currency', width: 10 },
    { header: 'Base Amount', key: 'base_amount', width: 16 },
    { header: 'Tax Invoice No', key: 'tax_invoice_no', width: 18 },
  ];
  styleHeaderRow(paymentsSheet.getRow(1));
  for (const p of payments) {
    paymentsSheet.addRow({
      voucher_no: p.voucher_no,
      payment_type: p.payment_type,
      status: p.status,
      paid_at: p.paid_at.toISOString().slice(0, 10),
      department: p.department.name,
      payee: p.payee?.name ?? '',
      payment_method: p.payment_method,
      bank_reference: p.bank_reference ?? '',
      subtotal: Number(p.subtotal_amount.toFixed(4)),
      tax: Number(p.tax_amount.toFixed(4)),
      total: Number(p.total_amount.toFixed(4)),
      currency: p.currency_code,
      base_amount: Number(p.base_amount.toFixed(4)),
      tax_invoice_no: p.tax_invoice_no ?? '',
    });
  }

  const rawBuffer = await workbook.xlsx.writeBuffer();
  return {
    buffer: new Uint8Array(rawBuffer),
    filename: `jl-finance-export-${overview.fiscalYear}.xlsx`,
  };
}

export async function generatePayrollWorkbookXlsx(
  basePrisma: BasePrismaClient,
  batchId: string,
): Promise<{ buffer: Uint8Array; filename: string }> {
  const ctx = requireTenantContext();

  const batch = await runWithTenantDb(basePrisma, async (tx) => {
    await requireHrSalaryAccess(tx, ctx);
    const found = await tx.payrollBatch.findFirst({
      where: { id: batchId, company_id: ctx.companyId },
      include: {
        company: { select: { name: true } },
        payment_request: { select: { request_no: true, status: true } },
        lines: {
          include: {
            employee: {
              select: {
                employee_code: true,
                name: true,
                job_title: true,
                department: { select: { name: true } },
              },
            },
          },
          orderBy: { created_at: 'asc' },
        },
      },
    });
    if (!found) {
      throw new AppError('NOT_FOUND', 'Payroll batch not found');
    }
    return found;
  });

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SEPAKAM JL Platform API';
  workbook.created = new Date();

  const summarySheet = workbook.addWorksheet('Payroll Summary');
  summarySheet.columns = [
    { header: 'Field', key: 'field', width: 28 },
    { header: 'Value', key: 'value', width: 32 },
  ];
  styleHeaderRow(summarySheet.getRow(1));
  summarySheet.addRows([
    { field: 'Company', value: batch.company.name },
    { field: 'Batch No', value: batch.batch_no },
    { field: 'Title', value: batch.title },
    { field: 'Period', value: `${batch.period_year}-${String(batch.period_month).padStart(2, '0')}` },
    { field: 'Status', value: batch.status },
    { field: 'Headcount', value: batch.lines.length },
    { field: 'Currency', value: batch.currency_code },
    { field: 'FX Rate to Base', value: Number(batch.exchange_rate_to_base.toFixed(6)) },
    { field: 'Total Base Salary', value: Number(batch.total_base_salary.toFixed(4)) },
    { field: 'Total Allowances', value: Number(batch.total_allowances.toFixed(4)) },
    { field: 'Total Deductions', value: Number(batch.total_deductions.toFixed(4)) },
    { field: 'Total Net Payroll', value: Number(batch.total_net_amount.toFixed(4)) },
    { field: `Locked Base Amount (${batch.base_currency_code})`, value: Number(batch.base_amount.toFixed(4)) },
    { field: 'Finance PaymentRequest', value: batch.payment_request?.request_no ?? '' },
  ]);

  const linesSheet = workbook.addWorksheet('Payroll Lines');
  linesSheet.columns = [
    { header: 'Employee Code', key: 'employee_code', width: 16 },
    { header: 'Name', key: 'name', width: 26 },
    { header: 'Department', key: 'department', width: 18 },
    { header: 'Job Title', key: 'job_title', width: 22 },
    { header: 'Base Salary', key: 'base_salary', width: 16 },
    { header: 'Allowances', key: 'allowances', width: 16 },
    { header: 'Advance Deductions', key: 'advance_deductions', width: 18 },
    { header: 'Other Deductions', key: 'other_deductions', width: 16 },
    { header: 'Net Amount', key: 'net_amount', width: 16 },
    { header: 'Currency', key: 'currency', width: 10 },
    { header: 'Base Net Amount', key: 'base_net_amount', width: 16 },
    { header: 'Bank Name', key: 'bank_name', width: 18 },
    { header: 'Bank Account No', key: 'bank_account_no', width: 20 },
  ];
  styleHeaderRow(linesSheet.getRow(1));
  for (const l of batch.lines) {
    linesSheet.addRow({
      employee_code: l.employee.employee_code,
      name: l.employee.name,
      department: l.employee.department.name,
      job_title: l.employee.job_title,
      base_salary: Number(l.base_salary.toFixed(4)),
      allowances: Number(l.allowances.toFixed(4)),
      advance_deductions: Number(l.advance_deductions.toFixed(4)),
      other_deductions: Number(l.other_deductions.toFixed(4)),
      net_amount: Number(l.net_amount.toFixed(4)),
      currency: l.currency_code,
      base_net_amount: Number(l.base_net_amount.toFixed(4)),
      bank_name: l.bank_name_snapshot ?? '',
      bank_account_no: l.bank_account_no_snapshot ?? '',
    });
  }

  const rawBuffer = await workbook.xlsx.writeBuffer();
  return {
    buffer: new Uint8Array(rawBuffer),
    filename: `${batch.batch_no}.xlsx`,
  };
}
