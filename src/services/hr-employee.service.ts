import { EmployeeStatus, Prisma } from '../generated/prisma/client.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext, type TenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import { formatMoney } from '../lib/money.js';
import {
  buildPaginationMeta,
  type ListQueryInput,
  type PaginatedResult,
} from '../lib/pagination.js';
import { recordAuditLog } from './audit.service.js';
import {
  createPresignedAttachment,
  generatePresignedDownloadForKey,
  type PresignAttachmentResult,
} from './storage.service.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function hasHrSalaryAccess(
  tx: Prisma.TransactionClient,
  ctx: TenantContext,
): Promise<boolean> {
  if (ctx.role === 'COMPANY_OWNER' || ctx.role === 'DEVELOPER_ADMIN') {
    return true;
  }
  if (!ctx.departmentId || ctx.role === 'FINANCE_OFFICER') {
    return false;
  }
  const dept = await tx.department.findFirst({
    where: { id: ctx.departmentId, company_id: ctx.companyId },
    select: { code: true },
  });
  return dept?.code.toUpperCase() === 'HR';
}

export async function requireHrSalaryAccess(
  tx: Prisma.TransactionClient,
  ctx: TenantContext,
): Promise<void> {
  const allowed = await hasHrSalaryAccess(tx, ctx);
  if (!allowed) {
    throw new AppError(
      'FORBIDDEN',
      'Salary and payroll details are restricted to HR and Company Manager roles',
    );
  }
}

export async function resolveDepartmentFilter(
  tx: Prisma.TransactionClient,
  companyId: string,
  deptParam?: string,
): Promise<string | undefined> {
  if (!deptParam || deptParam.toLowerCase() === 'all') {
    return undefined;
  }
  if (UUID_REGEX.test(deptParam)) {
    return deptParam;
  }
  const dept = await tx.department.findFirst({
    where: { company_id: companyId, code: deptParam.toUpperCase() },
    select: { id: true },
  });
  return dept?.id ?? '00000000-0000-0000-0000-000000000000';
}

export interface EmployeeDto {
  id: string;
  company_id: string;
  department_id: string;
  department_name?: string;
  user_id: string | null;
  employee_code: string;
  name: string;
  job_title: string;
  email: string | null;
  phone: string | null;
  hire_date: string | null;
  contract_doc_key: string | null;
  id_doc_key: string | null;
  base_salary: string | null;
  currency_code: string;
  bank_name: string | null;
  bank_account_no: string | null;
  salary_redacted: boolean;
  status: EmployeeStatus;
  custom_fields: Prisma.JsonValue;
  created_at: string;
  updated_at: string;
}

function serializeEmployee(
  row: {
    id: string;
    company_id: string;
    department_id: string;
    department?: { name: string };
    user_id: string | null;
    employee_code: string;
    name: string;
    job_title: string;
    email: string | null;
    phone: string | null;
    hire_date: Date | null;
    contract_doc_key: string | null;
    id_doc_key: string | null;
    base_salary: Prisma.Decimal;
    currency_code: string;
    bank_name: string | null;
    bank_account_no: string | null;
    status: EmployeeStatus;
    custom_fields: Prisma.JsonValue;
    created_at: Date;
    updated_at: Date;
  },
  canViewSalary: boolean,
): EmployeeDto {
  return {
    id: row.id,
    company_id: row.company_id,
    department_id: row.department_id,
    ...(row.department ? { department_name: row.department.name } : {}),
    user_id: row.user_id,
    employee_code: row.employee_code,
    name: row.name,
    job_title: row.job_title,
    email: row.email,
    phone: row.phone,
    hire_date: row.hire_date ? row.hire_date.toISOString() : null,
    contract_doc_key: row.contract_doc_key,
    id_doc_key: row.id_doc_key,
    base_salary: canViewSalary ? formatMoney(row.base_salary) : null,
    currency_code: row.currency_code,
    bank_name: canViewSalary ? row.bank_name : null,
    bank_account_no: canViewSalary ? row.bank_account_no : null,
    salary_redacted: !canViewSalary,
    status: row.status,
    custom_fields: row.custom_fields,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

const EMPLOYEE_SORT_FIELDS = new Set([
  'created_at',
  'employee_code',
  'name',
  'job_title',
  'status',
]);

export async function listEmployees(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<EmployeeDto>> {
  const ctx = requireTenantContext();
  const sortBy = EMPLOYEE_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'created_at';
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const canViewSalary = await hasHrSalaryAccess(tx, ctx);
    const deptId = await resolveDepartmentFilter(tx, ctx.companyId, query.dept);

    const baseWhere: Prisma.EmployeeWhereInput = {
      company_id: ctx.companyId,
      ...(deptId ? { department_id: deptId } : {}),
      ...(query.currency ? { currency_code: query.currency.toUpperCase() } : {}),
      ...(query.q
        ? {
            OR: [
              { name: { contains: query.q, mode: 'insensitive' } },
              { employee_code: { contains: query.q, mode: 'insensitive' } },
              { job_title: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const statusParam = (
      query.status ?? (query.tab && query.tab !== 'all' ? query.tab : undefined)
    )?.toUpperCase();
    const validStatuses = new Set<EmployeeStatus>([
      'ACTIVE',
      'ON_LEAVE',
      'SUSPENDED',
      'TERMINATED',
    ]);
    const statusFilter =
      statusParam && validStatuses.has(statusParam as EmployeeStatus)
        ? (statusParam as EmployeeStatus)
        : undefined;

    const filteredWhere: Prisma.EmployeeWhereInput = {
      ...baseWhere,
      ...(statusFilter ? { status: statusFilter } : {}),
    };

    const [total, rows, activeCount, onLeaveCount, suspendedCount, terminatedCount] =
      await Promise.all([
        tx.employee.count({ where: filteredWhere }),
        tx.employee.findMany({
          where: filteredWhere,
          include: { department: { select: { name: true } } },
          orderBy: { [sortBy]: sortDir },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        tx.employee.count({ where: { ...baseWhere, status: 'ACTIVE' } }),
        tx.employee.count({ where: { ...baseWhere, status: 'ON_LEAVE' } }),
        tx.employee.count({ where: { ...baseWhere, status: 'SUSPENDED' } }),
        tx.employee.count({ where: { ...baseWhere, status: 'TERMINATED' } }),
      ]);

    return {
      data: rows.map((r) => serializeEmployee(r, canViewSalary)),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: activeCount + onLeaveCount + suspendedCount + terminatedCount,
          ACTIVE: activeCount,
          ON_LEAVE: onLeaveCount,
          SUSPENDED: suspendedCount,
          TERMINATED: terminatedCount,
        },
        aggregates: {
          activeHeadcount: activeCount,
          salaryRedacted: canViewSalary ? 0 : 1,
        },
      }),
    };
  });
}

export async function getEmployeeById(
  basePrisma: BasePrismaClient,
  employeeId: string,
): Promise<EmployeeDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const canViewSalary = await hasHrSalaryAccess(tx, ctx);
    const emp = await tx.employee.findFirst({
      where: { id: employeeId, company_id: ctx.companyId },
      include: { department: { select: { name: true } } },
    });
    if (!emp) {
      throw new AppError('NOT_FOUND', 'Employee not found');
    }
    return serializeEmployee(emp, canViewSalary);
  });
}

export async function createEmployee(
  basePrisma: BasePrismaClient,
  input: {
    department_id: string;
    user_id?: string | null;
    employee_code: string;
    name: string;
    job_title: string;
    email?: string | null;
    phone?: string | null;
    hire_date?: string | null;
    contract_doc_key?: string | null;
    id_doc_key?: string | null;
    base_salary: string;
    currency_code?: string;
    bank_name?: string | null;
    bank_account_no?: string | null;
    status?: EmployeeStatus;
    custom_fields?: Record<string, unknown>;
  },
): Promise<EmployeeDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    await requireHrSalaryAccess(tx, ctx);

    const dept = await tx.department.findFirst({
      where: { id: input.department_id, company_id: ctx.companyId },
    });
    if (!dept) {
      throw new AppError('NOT_FOUND', 'Department not found');
    }

    const dup = await tx.employee.findFirst({
      where: { company_id: ctx.companyId, employee_code: input.employee_code },
      select: { id: true },
    });
    if (dup) {
      throw new AppError('CONFLICT', `Employee code '${input.employee_code}' already exists`);
    }

    const baseCurr = await tx.currency.findFirst({
      where: { company_id: ctx.companyId, is_base: true },
      select: { code: true },
    });
    const currCode = (input.currency_code ?? baseCurr?.code ?? 'USD').toUpperCase();
    const curr = await tx.currency.findFirst({
      where: { company_id: ctx.companyId, code: currCode, is_active: true },
    });
    if (!curr) {
      throw new AppError('VALIDATION_ERROR', `Currency '${currCode}' is not active for company`);
    }

    const created = await tx.employee.create({
      data: {
        company_id: ctx.companyId,
        department_id: input.department_id,
        user_id: input.user_id ?? null,
        employee_code: input.employee_code,
        name: input.name,
        job_title: input.job_title,
        email: input.email ?? null,
        phone: input.phone ?? null,
        hire_date: input.hire_date ? new Date(input.hire_date) : null,
        contract_doc_key: input.contract_doc_key ?? null,
        id_doc_key: input.id_doc_key ?? null,
        base_salary: new Prisma.Decimal(input.base_salary).toDecimalPlaces(
          4,
          Prisma.Decimal.ROUND_HALF_UP,
        ),
        currency_code: curr.code,
        bank_name: input.bank_name ?? null,
        bank_account_no: input.bank_account_no ?? null,
        status: input.status ?? 'ACTIVE',
        custom_fields: (input.custom_fields ?? {}) as Prisma.InputJsonValue,
      },
      include: { department: { select: { name: true } } },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'Employee',
      entityId: created.id,
      action: 'employee.create',
      afterJson: {
        employee_code: created.employee_code,
        name: created.name,
        department_id: created.department_id,
        status: created.status,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeEmployee(created, true);
  });
}

export async function updateEmployee(
  basePrisma: BasePrismaClient,
  employeeId: string,
  input: {
    department_id?: string;
    user_id?: string | null;
    name?: string;
    job_title?: string;
    email?: string | null;
    phone?: string | null;
    hire_date?: string | null;
    contract_doc_key?: string | null;
    id_doc_key?: string | null;
    base_salary?: string;
    currency_code?: string;
    bank_name?: string | null;
    bank_account_no?: string | null;
    status?: EmployeeStatus;
    custom_fields?: Record<string, unknown>;
  },
): Promise<EmployeeDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    await requireHrSalaryAccess(tx, ctx);

    const existing = await tx.employee.findFirst({
      where: { id: employeeId, company_id: ctx.companyId },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Employee not found');
    }

    if (input.department_id) {
      const dept = await tx.department.findFirst({
        where: { id: input.department_id, company_id: ctx.companyId },
      });
      if (!dept) {
        throw new AppError('NOT_FOUND', 'Department not found');
      }
    }

    let nextCurrency = existing.currency_code;
    if (input.currency_code) {
      const normalized = input.currency_code.toUpperCase();
      const curr = await tx.currency.findFirst({
        where: { company_id: ctx.companyId, code: normalized, is_active: true },
      });
      if (!curr) {
        throw new AppError('VALIDATION_ERROR', `Currency '${normalized}' is not active`);
      }
      nextCurrency = curr.code;
    }

    const updated = await tx.employee.update({
      where: { id: existing.id },
      data: {
        ...(input.department_id !== undefined ? { department_id: input.department_id } : {}),
        ...(input.user_id !== undefined ? { user_id: input.user_id } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.job_title !== undefined ? { job_title: input.job_title } : {}),
        ...(input.email !== undefined ? { email: input.email } : {}),
        ...(input.phone !== undefined ? { phone: input.phone } : {}),
        ...(input.hire_date !== undefined
          ? { hire_date: input.hire_date ? new Date(input.hire_date) : null }
          : {}),
        ...(input.contract_doc_key !== undefined
          ? { contract_doc_key: input.contract_doc_key }
          : {}),
        ...(input.id_doc_key !== undefined ? { id_doc_key: input.id_doc_key } : {}),
        ...(input.base_salary !== undefined
          ? {
              base_salary: new Prisma.Decimal(input.base_salary).toDecimalPlaces(
                4,
                Prisma.Decimal.ROUND_HALF_UP,
              ),
            }
          : {}),
        currency_code: nextCurrency,
        ...(input.bank_name !== undefined ? { bank_name: input.bank_name } : {}),
        ...(input.bank_account_no !== undefined
          ? { bank_account_no: input.bank_account_no }
          : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.custom_fields !== undefined
          ? { custom_fields: input.custom_fields as Prisma.InputJsonValue }
          : {}),
      },
      include: { department: { select: { name: true } } },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'Employee',
      entityId: updated.id,
      action: 'employee.update',
      beforeJson: {
        name: existing.name,
        job_title: existing.job_title,
        department_id: existing.department_id,
        status: existing.status,
      },
      afterJson: {
        name: updated.name,
        job_title: updated.job_title,
        department_id: updated.department_id,
        status: updated.status,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeEmployee(updated, true);
  });
}

export async function presignEmployeeDocument(
  basePrisma: BasePrismaClient,
  employeeId: string,
  input: {
    doc_type: 'CONTRACT' | 'NATIONAL_ID';
    file_name: string;
    mime_type: string;
    size_bytes?: number;
    mark_uploaded?: boolean;
  },
): Promise<PresignAttachmentResult> {
  const ctx = requireTenantContext();
  await runWithTenantDb(basePrisma, async (tx) => {
    await requireHrSalaryAccess(tx, ctx);
    const emp = await tx.employee.findFirst({
      where: { id: employeeId, company_id: ctx.companyId },
      select: { id: true },
    });
    if (!emp) {
      throw new AppError('NOT_FOUND', 'Employee not found');
    }
  });

  const presigned = await createPresignedAttachment(basePrisma, {
    entity_type: 'Employee',
    entity_id: employeeId,
    doc_type: input.doc_type,
    file_name: input.file_name,
    mime_type: input.mime_type,
    size_bytes: input.size_bytes,
    mark_uploaded: input.mark_uploaded,
  });

  await runWithTenantDb(basePrisma, async (tx) => {
    await tx.employee.update({
      where: { id: employeeId },
      data:
        input.doc_type === 'CONTRACT'
          ? { contract_doc_key: presigned.attachment.storage_key }
          : { id_doc_key: presigned.attachment.storage_key },
    });
  });

  return presigned;
}

export async function getEmployeeDocumentDownloadUrl(
  basePrisma: BasePrismaClient,
  employeeId: string,
  docType: 'CONTRACT' | 'NATIONAL_ID',
): Promise<{
  employee_id: string;
  doc_type: 'CONTRACT' | 'NATIONAL_ID';
  storage_key: string;
  downloadUrl: string;
  expiresInSeconds: number;
}> {
  const ctx = requireTenantContext();
  const storageKey = await runWithTenantDb(basePrisma, async (tx) => {
    await requireHrSalaryAccess(tx, ctx);
    const emp = await tx.employee.findFirst({
      where: { id: employeeId, company_id: ctx.companyId },
      select: { contract_doc_key: true, id_doc_key: true },
    });
    if (!emp) {
      throw new AppError('NOT_FOUND', 'Employee not found');
    }
    const key = docType === 'CONTRACT' ? emp.contract_doc_key : emp.id_doc_key;
    if (!key) {
      throw new AppError('NOT_FOUND', `Employee ${docType} document is not uploaded`);
    }
    return key;
  });

  const signed = await generatePresignedDownloadForKey(storageKey);
  return {
    employee_id: employeeId,
    doc_type: docType,
    storage_key: storageKey,
    downloadUrl: signed.downloadUrl,
    expiresInSeconds: signed.expiresInSeconds,
  };
}
