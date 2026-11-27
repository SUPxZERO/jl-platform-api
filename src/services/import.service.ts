import { z } from 'zod';
import {
  ImportEntityType,
  ImportJobStatus,
  PayeeType,
  Prisma,
} from '../generated/prisma/client.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import { formatMoney, resolveCurrencySnapshot, toDecimal, validateManualTax } from '../lib/money.js';
import {
  buildPaginationMeta,
  type ListQueryInput,
  type PaginatedResult,
} from '../lib/pagination.js';
import {
  applyColumnMapping,
  extractRowsFromPayload,
  type TabularFormat,
} from '../lib/tabular-import.js';
import { allocateNextSequence } from './admin-studio.service.js';
import { recordAuditLog } from './audit.service.js';

export interface ImportRowError {
  row_number: number;
  field: string;
  code: string;
  message: string;
}

export interface ImportSummary {
  total_rows: number;
  valid_rows: number;
  error_rows: number;
  duplicate_rows: number;
  total_base_amount: string;
  base_currency_code: string;
  committed_count?: number;
}

export interface ImportJobDto {
  id: string;
  company_id: string;
  created_by_user_id: string | null;
  entity_type: ImportEntityType;
  filename: string;
  source_format: string;
  status: ImportJobStatus;
  column_mapping_json: Record<string, string>;
  summary_json: ImportSummary;
  errors_json: ImportRowError[];
  committed_at: string | null;
  created_at: string;
  updated_at: string;
}

interface NormalizedPayeeRow {
  code: string;
  name: string;
  payee_type: PayeeType;
  tax_id: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  bank_name: string | null;
  bank_account_no: string | null;
  bank_account_name: string | null;
}

interface NormalizedBudgetLineRow {
  budget_id: string;
  department_id: string | null;
  category_code: string;
  name: string;
  description: string | null;
  currency_code: string;
  approved_amount: string;
  guardrail_mode: 'SOFT_WARNING' | 'HARD_BLOCK' | null;
}

interface NormalizedPaymentRequestRow {
  department_id: string;
  budget_line_id: string | null;
  payee_id: string | null;
  title: string;
  description: string | null;
  subtotal_amount: string;
  tax_amount: string;
  total_amount: string;
  currency_code: string;
  tax_invoice_no: string | null;
}

const PayeeImportRowSchema = z.object({
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(200),
  payee_type: z
    .enum(['SUPPLIER', 'CONTRACTOR', 'UTILITY', 'GOVERNMENT', 'EMPLOYEE', 'OTHER'])
    .default('SUPPLIER'),
  tax_id: z.string().trim().max(80).optional().nullable(),
  phone: z.string().trim().max(40).optional().nullable(),
  email: z.string().trim().email().optional().nullable(),
  address: z.string().trim().max(300).optional().nullable(),
  bank_name: z.string().trim().max(120).optional().nullable(),
  bank_account_no: z.string().trim().max(80).optional().nullable(),
  bank_account_name: z.string().trim().max(120).optional().nullable(),
});

const BudgetLineImportRowSchema = z.object({
  budget_id: z.string().uuid().optional(),
  budget_code: z.string().trim().min(1).optional(),
  department_id: z.string().uuid().optional().nullable(),
  department_code: z.string().trim().min(1).optional().nullable(),
  category_code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(500).optional().nullable(),
  currency_code: z.string().trim().min(2).max(12).optional(),
  approved_amount: z.coerce
    .string()
    .trim()
    .regex(/^\d+(\.\d{1,4})?$/, 'approved_amount must be a non-negative decimal'),
  guardrail_mode: z.enum(['SOFT_WARNING', 'HARD_BLOCK']).optional().nullable(),
});

const PaymentRequestImportRowSchema = z.object({
  department_id: z.string().uuid().optional(),
  department_code: z.string().trim().min(1).optional(),
  budget_line_id: z.string().uuid().optional().nullable(),
  budget_line_category_code: z.string().trim().min(1).optional().nullable(),
  payee_id: z.string().uuid().optional().nullable(),
  payee_code: z.string().trim().min(1).optional().nullable(),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(1000).optional().nullable(),
  subtotal_amount: z.coerce
    .string()
    .trim()
    .regex(/^\d+(\.\d{1,4})?$/, 'subtotal_amount must be a non-negative decimal'),
  tax_amount: z.coerce
    .string()
    .trim()
    .regex(/^\d+(\.\d{1,4})?$/, 'tax_amount must be a non-negative decimal')
    .default('0'),
  total_amount: z.coerce
    .string()
    .trim()
    .regex(/^\d+(\.\d{1,4})?$/, 'total_amount must be a non-negative decimal')
    .optional(),
  currency_code: z.string().trim().min(2).max(12).optional(),
  tax_invoice_no: z.string().trim().max(80).optional().nullable(),
});

function serializeImportJob(row: {
  id: string;
  company_id: string;
  created_by_user_id: string | null;
  entity_type: ImportEntityType;
  filename: string;
  source_format: string;
  status: ImportJobStatus;
  column_mapping_json: Prisma.JsonValue;
  summary_json: Prisma.JsonValue;
  errors_json: Prisma.JsonValue;
  committed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}): ImportJobDto {
  return {
    id: row.id,
    company_id: row.company_id,
    created_by_user_id: row.created_by_user_id,
    entity_type: row.entity_type,
    filename: row.filename,
    source_format: row.source_format,
    status: row.status,
    column_mapping_json: (row.column_mapping_json ?? {}) as Record<string, string>,
    summary_json: row.summary_json as unknown as ImportSummary,
    errors_json: (Array.isArray(row.errors_json) ? row.errors_json : []) as unknown as ImportRowError[],
    committed_at: row.committed_at ? row.committed_at.toISOString() : null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function emptyStringsToUndefined(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && v.trim() === '') {
      continue;
    }
    out[k] = v;
  }
  return out;
}

export async function previewImport(
  basePrisma: BasePrismaClient,
  input: {
    entity_type: ImportEntityType;
    filename: string;
    source_format?: TabularFormat;
    column_mapping?: Record<string, string>;
    budget_id?: string;
    rows?: Array<Record<string, unknown>>;
    csv_text?: string;
    content_base64?: string;
    file_bytes?: Uint8Array;
  },
): Promise<{ job: ImportJobDto; preview_rows: Array<Record<string, unknown>> }> {
  const ctx = requireTenantContext();
  const extracted = await extractRowsFromPayload({
    filename: input.filename,
    source_format: input.source_format,
    rows: input.rows,
    csv_text: input.csv_text,
    content_base64: input.content_base64,
    file_bytes: input.file_bytes,
  });

  if (extracted.rows.length === 0) {
    throw new AppError('VALIDATION_ERROR', 'Import file contains no data rows');
  }

  return runWithTenantDb(basePrisma, async (tx) => {
    const [currencies, departments, existingPayees, budgets, existingBudgetLines, existingRequests] =
      await Promise.all([
        tx.currency.findMany({ where: { company_id: ctx.companyId, is_active: true } }),
        tx.department.findMany({ where: { company_id: ctx.companyId } }),
        tx.payee.findMany({
          where: { company_id: ctx.companyId },
          select: { id: true, code: true },
        }),
        tx.budget.findMany({
          where: { company_id: ctx.companyId },
          select: { id: true, code: true, currency_code: true },
        }),
        tx.budgetLine.findMany({
          where: { company_id: ctx.companyId },
          select: { id: true, budget_id: true, category_code: true },
        }),
        tx.paymentRequest.findMany({
          where: { company_id: ctx.companyId, tax_invoice_no: { not: null } },
          select: { tax_invoice_no: true },
        }),
      ]);

    const baseCurrency = currencies.find((c) => c.is_base);
    if (!baseCurrency) {
      throw new AppError('VALIDATION_ERROR', 'No base currency configured');
    }
    const currByCode = new Map(currencies.map((c) => [c.code.toUpperCase(), c]));
    const deptById = new Map(departments.map((d) => [d.id, d]));
    const deptByCode = new Map(departments.map((d) => [d.code.toUpperCase(), d]));
    const payeeById = new Map(existingPayees.map((p) => [p.id, p]));
    const payeeByCode = new Map(existingPayees.map((p) => [p.code.toUpperCase(), p]));
    const budgetById = new Map(budgets.map((b) => [b.id, b]));
    const budgetByCode = new Map(budgets.map((b) => [b.code.toUpperCase(), b]));
    const existingLineKeys = new Set(
      existingBudgetLines.map((l) => `${l.budget_id}:${l.category_code.toUpperCase()}`),
    );
    const existingLineByCategory = new Map(
      existingBudgetLines.map((l) => [l.category_code.toUpperCase(), l]),
    );
    const existingTaxInvoices = new Set(
      existingRequests
        .map((r) => r.tax_invoice_no?.trim().toUpperCase())
        .filter((v): v is string => Boolean(v)),
    );

    const errors: ImportRowError[] = [];
    const errorRowNumbers = new Set<number>();
    let duplicateCount = 0;
    let totalBaseAmount = new Prisma.Decimal(0);
    const parsedRows: Array<Record<string, unknown>> = [];

    const seenPayeeCodes = new Set<string>();
    const seenBudgetLineKeys = new Set<string>();
    const seenTaxInvoices = new Set<string>();

    const addRowError = (rowNumber: number, field: string, code: string, message: string) => {
      errors.push({ row_number: rowNumber, field, code, message });
      errorRowNumbers.add(rowNumber);
    };

    for (let idx = 0; idx < extracted.rows.length; idx += 1) {
      const rowNumber = idx + 1;
      const rawMapped = emptyStringsToUndefined(
        applyColumnMapping(extracted.rows[idx]!, input.column_mapping),
      );

      if (input.entity_type === 'PAYEE') {
        const parsed = PayeeImportRowSchema.safeParse(rawMapped);
        if (!parsed.success) {
          for (const issue of parsed.error.issues) {
            addRowError(
              rowNumber,
              issue.path.join('.') || 'row',
              'VALIDATION_ERROR',
              issue.message,
            );
          }
          continue;
        }
        const codeUpper = parsed.data.code.toUpperCase();
        if (payeeByCode.has(codeUpper) || seenPayeeCodes.has(codeUpper)) {
          duplicateCount += 1;
          addRowError(
            rowNumber,
            'code',
            'DUPLICATE',
            `Duplicate payee code '${parsed.data.code}'`,
          );
          continue;
        }
        seenPayeeCodes.add(codeUpper);

        const normalized: NormalizedPayeeRow = {
          code: parsed.data.code,
          name: parsed.data.name,
          payee_type: parsed.data.payee_type,
          tax_id: parsed.data.tax_id ?? null,
          phone: parsed.data.phone ?? null,
          email: parsed.data.email ?? null,
          address: parsed.data.address ?? null,
          bank_name: parsed.data.bank_name ?? null,
          bank_account_no: parsed.data.bank_account_no ?? null,
          bank_account_name: parsed.data.bank_account_name ?? null,
        };
        parsedRows.push(normalized as unknown as Record<string, unknown>);
      } else if (input.entity_type === 'BUDGET_LINE') {
        const parsed = BudgetLineImportRowSchema.safeParse(rawMapped);
        if (!parsed.success) {
          for (const issue of parsed.error.issues) {
            addRowError(
              rowNumber,
              issue.path.join('.') || 'row',
              'VALIDATION_ERROR',
              issue.message,
            );
          }
          continue;
        }

        const resolvedBudget =
          (parsed.data.budget_id ? budgetById.get(parsed.data.budget_id) : undefined) ??
          (parsed.data.budget_code
            ? budgetByCode.get(parsed.data.budget_code.toUpperCase())
            : undefined) ??
          (input.budget_id ? budgetById.get(input.budget_id) : undefined);

        if (!resolvedBudget) {
          addRowError(rowNumber, 'budget_id', 'NOT_FOUND', 'Target budget not found');
          continue;
        }

        let departmentId: string | null = null;
        if (parsed.data.department_id) {
          if (!deptById.has(parsed.data.department_id)) {
            addRowError(rowNumber, 'department_id', 'NOT_FOUND', 'Department not found');
            continue;
          }
          departmentId = parsed.data.department_id;
        } else if (parsed.data.department_code) {
          const d = deptByCode.get(parsed.data.department_code.toUpperCase());
          if (!d) {
            addRowError(
              rowNumber,
              'department_code',
              'NOT_FOUND',
              `Department '${parsed.data.department_code}' not found`,
            );
            continue;
          }
          departmentId = d.id;
        }

        const lineKey = `${resolvedBudget.id}:${parsed.data.category_code.toUpperCase()}`;
        if (existingLineKeys.has(lineKey) || seenBudgetLineKeys.has(lineKey)) {
          duplicateCount += 1;
          addRowError(
            rowNumber,
            'category_code',
            'DUPLICATE',
            `Duplicate category_code '${parsed.data.category_code}' for budget`,
          );
          continue;
        }
        seenBudgetLineKeys.add(lineKey);

        const currCode = (parsed.data.currency_code ?? resolvedBudget.currency_code).toUpperCase();
        const curr = currByCode.get(currCode);
        if (!curr) {
          addRowError(
            rowNumber,
            'currency_code',
            'VALIDATION_ERROR',
            `Active currency '${currCode}' not found`,
          );
          continue;
        }

        const amt = toDecimal(parsed.data.approved_amount);
        const baseAmt = curr.is_base
          ? amt.toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
          : amt.div(curr.rate_to_base).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
        totalBaseAmount = totalBaseAmount.plus(baseAmt);

        const normalized: NormalizedBudgetLineRow = {
          budget_id: resolvedBudget.id,
          department_id: departmentId,
          category_code: parsed.data.category_code,
          name: parsed.data.name,
          description: parsed.data.description ?? null,
          currency_code: currCode,
          approved_amount: formatMoney(amt),
          guardrail_mode: parsed.data.guardrail_mode ?? null,
        };
        parsedRows.push(normalized as unknown as Record<string, unknown>);
      } else {
        // PAYMENT_REQUEST
        const parsed = PaymentRequestImportRowSchema.safeParse(rawMapped);
        if (!parsed.success) {
          for (const issue of parsed.error.issues) {
            addRowError(
              rowNumber,
              issue.path.join('.') || 'row',
              'VALIDATION_ERROR',
              issue.message,
            );
          }
          continue;
        }

        const dept =
          (parsed.data.department_id ? deptById.get(parsed.data.department_id) : undefined) ??
          (parsed.data.department_code
            ? deptByCode.get(parsed.data.department_code.toUpperCase())
            : undefined);
        if (!dept) {
          addRowError(rowNumber, 'department_code', 'NOT_FOUND', 'Department is required and must exist');
          continue;
        }

        let payeeId: string | null = null;
        if (parsed.data.payee_id) {
          if (!payeeById.has(parsed.data.payee_id)) {
            addRowError(rowNumber, 'payee_id', 'NOT_FOUND', 'Payee not found');
            continue;
          }
          payeeId = parsed.data.payee_id;
        } else if (parsed.data.payee_code) {
          const p = payeeByCode.get(parsed.data.payee_code.toUpperCase());
          if (!p) {
            addRowError(rowNumber, 'payee_code', 'NOT_FOUND', `Payee '${parsed.data.payee_code}' not found`);
            continue;
          }
          payeeId = p.id;
        }

        let budgetLineId: string | null = null;
        if (parsed.data.budget_line_id) {
          budgetLineId = parsed.data.budget_line_id;
        } else if (parsed.data.budget_line_category_code) {
          const bl = existingLineByCategory.get(parsed.data.budget_line_category_code.toUpperCase());
          if (!bl) {
            addRowError(
              rowNumber,
              'budget_line_category_code',
              'NOT_FOUND',
              `Budget line '${parsed.data.budget_line_category_code}' not found`,
            );
            continue;
          }
          budgetLineId = bl.id;
        }

        if (parsed.data.tax_invoice_no) {
          const invUpper = parsed.data.tax_invoice_no.trim().toUpperCase();
          if (existingTaxInvoices.has(invUpper) || seenTaxInvoices.has(invUpper)) {
            duplicateCount += 1;
            addRowError(
              rowNumber,
              'tax_invoice_no',
              'DUPLICATE',
              `Duplicate tax invoice '${parsed.data.tax_invoice_no}'`,
            );
            continue;
          }
          seenTaxInvoices.add(invUpper);
        }

        let validatedAmounts: { subtotal: Prisma.Decimal; tax: Prisma.Decimal; total: Prisma.Decimal };
        try {
          validatedAmounts = validateManualTax({
            subtotal: parsed.data.subtotal_amount,
            tax: parsed.data.tax_amount,
            total: parsed.data.total_amount,
          });
        } catch (err) {
          addRowError(
            rowNumber,
            'total_amount',
            'VALIDATION_ERROR',
            err instanceof AppError ? err.message : 'Invalid tax/total math',
          );
          continue;
        }

        const currCode = (parsed.data.currency_code ?? baseCurrency.code).toUpperCase();
        const curr = currByCode.get(currCode);
        if (!curr) {
          addRowError(
            rowNumber,
            'currency_code',
            'VALIDATION_ERROR',
            `Active currency '${currCode}' not found`,
          );
          continue;
        }

        const baseAmt = curr.is_base
          ? validatedAmounts.total
          : validatedAmounts.total.div(curr.rate_to_base).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
        totalBaseAmount = totalBaseAmount.plus(baseAmt);

        const normalized: NormalizedPaymentRequestRow = {
          department_id: dept.id,
          budget_line_id: budgetLineId,
          payee_id: payeeId,
          title: parsed.data.title,
          description: parsed.data.description ?? null,
          subtotal_amount: formatMoney(validatedAmounts.subtotal),
          tax_amount: formatMoney(validatedAmounts.tax),
          total_amount: formatMoney(validatedAmounts.total),
          currency_code: currCode,
          tax_invoice_no: parsed.data.tax_invoice_no ?? null,
        };
        parsedRows.push(normalized as unknown as Record<string, unknown>);
      }
    }

    const summary: ImportSummary = {
      total_rows: extracted.rows.length,
      valid_rows: parsedRows.length,
      error_rows: errorRowNumbers.size,
      duplicate_rows: duplicateCount,
      total_base_amount: formatMoney(totalBaseAmount),
      base_currency_code: baseCurrency.code,
    };

    const created = await tx.importJob.create({
      data: {
        company_id: ctx.companyId,
        created_by_user_id: ctx.userId,
        entity_type: input.entity_type,
        filename: input.filename,
        source_format: extracted.format,
        status: 'PREVIEWED',
        column_mapping_json: input.column_mapping ?? {},
        parsed_rows_json: parsedRows as unknown as Prisma.InputJsonValue,
        summary_json: summary as unknown as Prisma.InputJsonValue,
        errors_json: errors as unknown as Prisma.InputJsonValue,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'ImportJob',
      entityId: created.id,
      action: 'import_job.preview',
      afterJson: {
        entity_type: created.entity_type,
        filename: created.filename,
        summary: summary as unknown as Prisma.InputJsonValue,
      },
      ipAddress: ctx.ipAddress,
    });

    return {
      job: serializeImportJob(created),
      preview_rows: parsedRows,
    };
  });
}

export async function commitImportJob(
  basePrisma: BasePrismaClient,
  jobId: string,
): Promise<{ job: ImportJobDto; committed_ids: string[] }> {
  const ctx = requireTenantContext();
  if (
    ctx.role !== 'DEVELOPER_ADMIN' &&
    ctx.role !== 'COMPANY_OWNER' &&
    ctx.role !== 'FINANCE_OFFICER'
  ) {
    throw new AppError(
      'FORBIDDEN',
      'Only Finance Officer, Company Owner, or Developer Admin can commit imports',
    );
  }

  return runWithTenantDb(basePrisma, async (tx) => {
    const job = await tx.importJob.findFirst({
      where: { id: jobId, company_id: ctx.companyId },
    });
    if (!job) {
      throw new AppError('NOT_FOUND', 'Import job not found');
    }
    if (job.status !== 'PREVIEWED') {
      throw new AppError(
        'INVALID_TRANSITION',
        `Import job cannot be committed from status '${job.status}'`,
      );
    }

    const jobErrors = Array.isArray(job.errors_json) ? job.errors_json : [];
    const parsedRows = Array.isArray(job.parsed_rows_json)
      ? (job.parsed_rows_json as Array<Record<string, unknown>>)
      : [];

    if (jobErrors.length > 0 || parsedRows.length === 0) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Cannot commit import job with validation or duplicate errors',
        { error_count: jobErrors.length },
      );
    }

    const committedIds: string[] = [];

    if (job.entity_type === 'PAYEE') {
      for (const raw of parsedRows) {
        const row = raw as unknown as NormalizedPayeeRow;
        const created = await tx.payee.create({
          data: {
            company_id: ctx.companyId,
            code: row.code,
            name: row.name,
            payee_type: row.payee_type,
            tax_id: row.tax_id,
            phone: row.phone,
            email: row.email,
            address: row.address,
            bank_name: row.bank_name,
            bank_account_no: row.bank_account_no,
            bank_account_name: row.bank_account_name,
            is_active: true,
          },
        });
        committedIds.push(created.id);
      }
    } else if (job.entity_type === 'BUDGET_LINE') {
      const touchedBudgetIds = new Set<string>();
      for (const raw of parsedRows) {
        const row = raw as unknown as NormalizedBudgetLineRow;
        const amt = toDecimal(row.approved_amount).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
        const snap = await resolveCurrencySnapshot(tx, ctx.companyId, row.currency_code, amt);

        const created = await tx.budgetLine.create({
          data: {
            company_id: ctx.companyId,
            budget_id: row.budget_id,
            department_id: row.department_id,
            category_code: row.category_code,
            name: row.name,
            description: row.description,
            currency_code: snap.currencyCode,
            exchange_rate_to_base: snap.exchangeRateToBase,
            base_currency_code: snap.baseCurrencyCode,
            approved_amount: amt,
            approved_base_amount: snap.baseAmount,
            guardrail_mode: row.guardrail_mode,
          },
        });
        committedIds.push(created.id);
        touchedBudgetIds.add(row.budget_id);
      }

      for (const budgetId of touchedBudgetIds) {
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
    } else {
      // PAYMENT_REQUEST
      let existingCount = await tx.paymentRequest.count({ where: { company_id: ctx.companyId } });
      for (const raw of parsedRows) {
        const row = raw as unknown as NormalizedPaymentRequestRow;
        const subtotal = toDecimal(row.subtotal_amount);
        const tax = toDecimal(row.tax_amount);
        const total = toDecimal(row.total_amount);
        const snap = await resolveCurrencySnapshot(tx, ctx.companyId, row.currency_code, total);
        const requestNo = await allocateNextSequence(
          tx,
          ctx.companyId,
          'PAYMENT_REQUEST',
          'REQ',
          existingCount,
        );
        existingCount += 1;

        const created = await tx.paymentRequest.create({
          data: {
            company_id: ctx.companyId,
            request_no: requestNo,
            department_id: row.department_id,
            budget_line_id: row.budget_line_id,
            payee_id: row.payee_id,
            requester_user_id: ctx.userId,
            title: row.title,
            description: row.description,
            status: 'DRAFT',
            subtotal_amount: subtotal,
            tax_amount: tax,
            total_amount: total,
            tax_invoice_no: row.tax_invoice_no,
            currency_code: snap.currencyCode,
            exchange_rate_to_base: snap.exchangeRateToBase,
            base_currency_code: snap.baseCurrencyCode,
            base_amount: snap.baseAmount,
          },
        });
        committedIds.push(created.id);
      }
    }

    const prevSummary = (job.summary_json ?? {}) as Record<string, unknown>;
    const updatedSummary = {
      ...prevSummary,
      committed_count: committedIds.length,
    };

    const updated = await tx.importJob.update({
      where: { id: job.id },
      data: {
        status: 'COMMITTED',
        committed_at: new Date(),
        summary_json: updatedSummary,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'ImportJob',
      entityId: updated.id,
      action: 'import_job.commit',
      beforeJson: { status: job.status },
      afterJson: {
        status: updated.status,
        committed_count: committedIds.length,
        entity_type: updated.entity_type,
      },
      ipAddress: ctx.ipAddress,
    });

    return {
      job: serializeImportJob(updated),
      committed_ids: committedIds,
    };
  });
}

const IMPORT_SORT_FIELDS = new Set(['created_at', 'filename', 'status', 'entity_type']);

export async function listImportJobs(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<ImportJobDto>> {
  const ctx = requireTenantContext();
  const sortBy = IMPORT_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'created_at';
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const baseWhere: Prisma.ImportJobWhereInput = {
      company_id: ctx.companyId,
      ...(query.q ? { filename: { contains: query.q, mode: 'insensitive' } } : {}),
    };

    const statusParam = (query.status ?? (query.tab && query.tab !== 'all' ? query.tab : undefined))?.toUpperCase();
    const validStatus =
      statusParam === 'PREVIEWED' || statusParam === 'COMMITTED' || statusParam === 'FAILED'
        ? statusParam
        : undefined;

    const filteredWhere: Prisma.ImportJobWhereInput = {
      ...baseWhere,
      ...(validStatus ? { status: validStatus } : {}),
    };

    const [total, rows, previewedCount, committedCount, failedCount] = await Promise.all([
      tx.importJob.count({ where: filteredWhere }),
      tx.importJob.findMany({
        where: filteredWhere,
        orderBy: { [sortBy]: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.importJob.count({ where: { ...baseWhere, status: 'PREVIEWED' } }),
      tx.importJob.count({ where: { ...baseWhere, status: 'COMMITTED' } }),
      tx.importJob.count({ where: { ...baseWhere, status: 'FAILED' } }),
    ]);

    return {
      data: rows.map(serializeImportJob),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: previewedCount + committedCount + failedCount,
          PREVIEWED: previewedCount,
          COMMITTED: committedCount,
          FAILED: failedCount,
        },
        aggregates: {},
      }),
    };
  });
}

export async function getImportJobById(
  basePrisma: BasePrismaClient,
  jobId: string,
): Promise<ImportJobDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const job = await tx.importJob.findFirst({
      where: { id: jobId, company_id: ctx.companyId },
    });
    if (!job) {
      throw new AppError('NOT_FOUND', 'Import job not found');
    }
    return serializeImportJob(job);
  });
}
