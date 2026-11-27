import { PayeeType, Prisma } from '../generated/prisma/client.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import {
  buildPaginationMeta,
  type ListQueryInput,
  type PaginatedResult,
} from '../lib/pagination.js';
import { recordAuditLog } from './audit.service.js';

export interface RequestTypeDto {
  id: string;
  company_id: string;
  department_id: string | null;
  code: string;
  name: string;
  description: string | null;
  requires_attachment: boolean;
  required_doc_types: Prisma.JsonValue;
  approval_flow_json: Prisma.JsonValue | null;
  is_active: boolean;
  custom_fields: Prisma.JsonValue;
  created_at: string;
  updated_at: string;
}

export interface PayeeDto {
  id: string;
  company_id: string;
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
  is_active: boolean;
  custom_fields: Prisma.JsonValue;
  created_at: string;
  updated_at: string;
}

function serializeRequestType(row: {
  id: string;
  company_id: string;
  department_id: string | null;
  code: string;
  name: string;
  description: string | null;
  requires_attachment: boolean;
  required_doc_types: Prisma.JsonValue;
  approval_flow_json: Prisma.JsonValue | null;
  is_active: boolean;
  custom_fields: Prisma.JsonValue;
  created_at: Date;
  updated_at: Date;
}): RequestTypeDto {
  return {
    id: row.id,
    company_id: row.company_id,
    department_id: row.department_id,
    code: row.code,
    name: row.name,
    description: row.description,
    requires_attachment: row.requires_attachment,
    required_doc_types: row.required_doc_types,
    approval_flow_json: row.approval_flow_json,
    is_active: row.is_active,
    custom_fields: row.custom_fields,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function serializePayee(row: {
  id: string;
  company_id: string;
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
  is_active: boolean;
  custom_fields: Prisma.JsonValue;
  created_at: Date;
  updated_at: Date;
}): PayeeDto {
  return {
    id: row.id,
    company_id: row.company_id,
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
    is_active: row.is_active,
    custom_fields: row.custom_fields,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

const REQUEST_TYPE_SORT_FIELDS = new Set(['code', 'name', 'is_active', 'created_at']);

export async function listRequestTypes(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<RequestTypeDto>> {
  const ctx = requireTenantContext();
  const sortBy = REQUEST_TYPE_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'code';
  const sortDir = query.sortDir === 'desc' ? 'desc' : 'asc';
  const tabLower = query.tab?.toLowerCase();
  const statusLower = query.status?.toLowerCase();

  return runWithTenantDb(basePrisma, async (tx) => {
    const baseWhere: Prisma.RequestTypeWhereInput = {
      company_id: ctx.companyId,
      ...(query.dept && query.dept.toLowerCase() !== 'all'
        ? { department_id: query.dept }
        : {}),
      ...(query.q
        ? {
            OR: [
              { name: { contains: query.q, mode: 'insensitive' } },
              { code: { contains: query.q, mode: 'insensitive' } },
              { description: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const activeFlag =
      tabLower === 'active' || statusLower === 'active'
        ? true
        : tabLower === 'inactive' || statusLower === 'inactive'
          ? false
          : undefined;

    const filteredWhere: Prisma.RequestTypeWhereInput = {
      ...baseWhere,
      ...(activeFlag !== undefined ? { is_active: activeFlag } : {}),
    };

    const [total, rows, activeCount, inactiveCount] = await Promise.all([
      tx.requestType.count({ where: filteredWhere }),
      tx.requestType.findMany({
        where: filteredWhere,
        orderBy: { [sortBy]: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.requestType.count({ where: { ...baseWhere, is_active: true } }),
      tx.requestType.count({ where: { ...baseWhere, is_active: false } }),
    ]);

    return {
      data: rows.map(serializeRequestType),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: activeCount + inactiveCount,
          active: activeCount,
          inactive: inactiveCount,
        },
        aggregates: { totalActive: activeCount },
      }),
    };
  });
}

export async function createRequestType(
  basePrisma: BasePrismaClient,
  input: {
    department_id?: string | null;
    code: string;
    name: string;
    description?: string | null;
    requires_attachment?: boolean;
    required_doc_types?: string[];
    approval_flow_json?: Array<{ step_order: number; required_role: string }> | null;
    is_active?: boolean;
    custom_fields?: Record<string, unknown>;
  },
): Promise<RequestTypeDto> {
  const ctx = requireTenantContext();
  if (
    ctx.role !== 'DEVELOPER_ADMIN' &&
    ctx.role !== 'COMPANY_OWNER' &&
    ctx.role !== 'FINANCE_OFFICER'
  ) {
    throw new AppError('FORBIDDEN', 'Insufficient permissions to create request types');
  }

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.requestType.findFirst({
      where: { company_id: ctx.companyId, code: input.code },
    });
    if (existing) {
      throw new AppError('CONFLICT', `RequestType code '${input.code}' already exists`);
    }

    const created = await tx.requestType.create({
      data: {
        company_id: ctx.companyId,
        department_id: input.department_id ?? null,
        code: input.code,
        name: input.name,
        description: input.description ?? null,
        requires_attachment: input.requires_attachment ?? false,
        required_doc_types: input.required_doc_types ?? [],
        approval_flow_json:
          input.approval_flow_json !== undefined
            ? (input.approval_flow_json as Prisma.InputJsonValue)
            : Prisma.JsonNull,
        is_active: input.is_active ?? true,
        custom_fields: (input.custom_fields ?? {}) as Prisma.InputJsonValue,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'RequestType',
      entityId: created.id,
      action: 'request_type.create',
      afterJson: {
        code: created.code,
        name: created.name,
        requires_attachment: created.requires_attachment,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeRequestType(created);
  });
}

const PAYEE_SORT_FIELDS = new Set(['code', 'name', 'payee_type', 'created_at']);

export async function listPayees(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<PayeeDto>> {
  const ctx = requireTenantContext();
  const sortBy = PAYEE_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'name';
  const sortDir = query.sortDir === 'desc' ? 'desc' : 'asc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const baseWhere: Prisma.PayeeWhereInput = {
      company_id: ctx.companyId,
      ...(query.q
        ? {
            OR: [
              { name: { contains: query.q, mode: 'insensitive' } },
              { code: { contains: query.q, mode: 'insensitive' } },
              { tax_id: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const tabUpper = query.tab?.toUpperCase();
    const statusLower = query.status?.toLowerCase();

    const filteredWhere: Prisma.PayeeWhereInput = {
      ...baseWhere,
      ...(statusLower === 'active'
        ? { is_active: true }
        : statusLower === 'inactive'
          ? { is_active: false }
          : {}),
      ...(tabUpper &&
      tabUpper !== 'ALL' &&
      ['SUPPLIER', 'CONTRACTOR', 'UTILITY', 'GOVERNMENT', 'EMPLOYEE', 'OTHER'].includes(tabUpper)
        ? { payee_type: tabUpper as PayeeType }
        : {}),
    };

    const [total, rows, allCount, supplierCount, contractorCount] = await Promise.all([
      tx.payee.count({ where: filteredWhere }),
      tx.payee.findMany({
        where: filteredWhere,
        orderBy: { [sortBy]: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.payee.count({ where: baseWhere }),
      tx.payee.count({ where: { ...baseWhere, payee_type: 'SUPPLIER' } }),
      tx.payee.count({ where: { ...baseWhere, payee_type: 'CONTRACTOR' } }),
    ]);

    return {
      data: rows.map(serializePayee),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: allCount,
          SUPPLIER: supplierCount,
          CONTRACTOR: contractorCount,
        },
        aggregates: { totalPayees: allCount },
      }),
    };
  });
}

export async function createPayee(
  basePrisma: BasePrismaClient,
  input: {
    code: string;
    name: string;
    payee_type?: PayeeType;
    tax_id?: string | null;
    phone?: string | null;
    email?: string | null;
    address?: string | null;
    bank_name?: string | null;
    bank_account_no?: string | null;
    bank_account_name?: string | null;
    is_active?: boolean;
    custom_fields?: Record<string, unknown>;
  },
): Promise<PayeeDto> {
  const ctx = requireTenantContext();

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.payee.findFirst({
      where: { company_id: ctx.companyId, code: input.code },
    });
    if (existing) {
      throw new AppError('CONFLICT', `Payee code '${input.code}' already exists`);
    }

    const created = await tx.payee.create({
      data: {
        company_id: ctx.companyId,
        code: input.code,
        name: input.name,
        payee_type: input.payee_type ?? 'SUPPLIER',
        tax_id: input.tax_id ?? null,
        phone: input.phone ?? null,
        email: input.email ?? null,
        address: input.address ?? null,
        bank_name: input.bank_name ?? null,
        bank_account_no: input.bank_account_no ?? null,
        bank_account_name: input.bank_account_name ?? null,
        is_active: input.is_active ?? true,
        custom_fields: (input.custom_fields ?? {}) as Prisma.InputJsonValue,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'Payee',
      entityId: created.id,
      action: 'payee.create',
      afterJson: {
        code: created.code,
        name: created.name,
        payee_type: created.payee_type,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializePayee(created);
  });
}

export async function getPayeeById(basePrisma: BasePrismaClient, payeeId: string): Promise<PayeeDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const row = await tx.payee.findFirst({
      where: { id: payeeId, company_id: ctx.companyId },
    });
    if (!row) {
      throw new AppError('NOT_FOUND', 'Payee not found');
    }
    return serializePayee(row);
  });
}

export async function updatePayee(
  basePrisma: BasePrismaClient,
  payeeId: string,
  input: {
    name?: string;
    payee_type?: PayeeType;
    tax_id?: string | null;
    phone?: string | null;
    email?: string | null;
    address?: string | null;
    bank_name?: string | null;
    bank_account_no?: string | null;
    bank_account_name?: string | null;
    is_active?: boolean;
    custom_fields?: Record<string, unknown>;
  },
): Promise<PayeeDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.payee.findFirst({
      where: { id: payeeId, company_id: ctx.companyId },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Payee not found');
    }

    const updated = await tx.payee.update({
      where: { id: existing.id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.payee_type !== undefined ? { payee_type: input.payee_type } : {}),
        ...(input.tax_id !== undefined ? { tax_id: input.tax_id } : {}),
        ...(input.phone !== undefined ? { phone: input.phone } : {}),
        ...(input.email !== undefined ? { email: input.email } : {}),
        ...(input.address !== undefined ? { address: input.address } : {}),
        ...(input.bank_name !== undefined ? { bank_name: input.bank_name } : {}),
        ...(input.bank_account_no !== undefined ? { bank_account_no: input.bank_account_no } : {}),
        ...(input.bank_account_name !== undefined
          ? { bank_account_name: input.bank_account_name }
          : {}),
        ...(input.is_active !== undefined ? { is_active: input.is_active } : {}),
        ...(input.custom_fields !== undefined
          ? { custom_fields: input.custom_fields as Prisma.InputJsonValue }
          : {}),
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'Payee',
      entityId: updated.id,
      action: 'payee.update',
      beforeJson: { name: existing.name, is_active: existing.is_active },
      afterJson: { name: updated.name, is_active: updated.is_active },
      ipAddress: ctx.ipAddress,
    });

    return serializePayee(updated);
  });
}
