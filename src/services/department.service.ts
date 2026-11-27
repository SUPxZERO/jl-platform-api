import { DepartmentStatus, Prisma } from '../generated/prisma/client.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import { buildPaginationMeta, type ListQueryInput, type PaginatedResult } from '../lib/pagination.js';
import { recordAuditLog } from './audit.service.js';

export interface DepartmentDto {
  id: string;
  company_id: string;
  code: string;
  name: string;
  head_user_id: string | null;
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  created_at: string;
  updated_at: string;
}

function serializeDepartment(row: {
  id: string;
  company_id: string;
  code: string;
  name: string;
  head_user_id: string | null;
  status: DepartmentStatus;
  created_at: Date;
  updated_at: Date;
}): DepartmentDto {
  return {
    id: row.id,
    company_id: row.company_id,
    code: row.code,
    name: row.name,
    head_user_id: row.head_user_id,
    status: row.status,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function resolveTabStatus(tab: string | undefined): DepartmentStatus | undefined {
  if (!tab || tab.toLowerCase() === 'all') {
    return undefined;
  }
  const normalized = tab.toUpperCase();
  if (normalized === 'ACTIVE' || normalized === 'INACTIVE' || normalized === 'ARCHIVED') {
    return normalized;
  }
  return undefined;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SORT_FIELDS = new Set(['code', 'name', 'status', 'created_at', 'updated_at']);

export async function listDepartments(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<DepartmentDto>> {
  const ctx = requireTenantContext();
  const statusFilter = resolveTabStatus(query.tab);
  const sortBy = SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'code';
  const sortDir = query.sortDir === 'desc' ? 'desc' : 'asc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const baseWhere: Prisma.DepartmentWhereInput = {
      company_id: ctx.companyId,
      ...(query.dept
        ? UUID_REGEX.test(query.dept)
          ? { id: query.dept }
          : { code: query.dept }
        : {}),
      ...(query.q
        ? {
            OR: [
              { name: { contains: query.q, mode: 'insensitive' } },
              { code: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const filteredWhere: Prisma.DepartmentWhereInput = {
      ...baseWhere,
      ...(statusFilter ? { status: statusFilter } : {}),
    };

    const [total, rows, activeCount, inactiveCount, archivedCount] = await Promise.all([
      tx.department.count({ where: filteredWhere }),
      tx.department.findMany({
        where: filteredWhere,
        orderBy: { [sortBy]: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.department.count({ where: { ...baseWhere, status: 'ACTIVE' } }),
      tx.department.count({ where: { ...baseWhere, status: 'INACTIVE' } }),
      tx.department.count({ where: { ...baseWhere, status: 'ARCHIVED' } }),
    ]);

    const allCount = activeCount + inactiveCount + archivedCount;

    return {
      data: rows.map(serializeDepartment),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: allCount,
          ACTIVE: activeCount,
          INACTIVE: inactiveCount,
          ARCHIVED: archivedCount,
        },
        aggregates: {
          totalActive: activeCount,
          totalInactive: inactiveCount,
          totalArchived: archivedCount,
        },
      }),
    };
  });
}

export async function getDepartmentById(
  basePrisma: BasePrismaClient,
  departmentId: string,
): Promise<DepartmentDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const dept = await tx.department.findFirst({
      where: {
        id: departmentId,
        company_id: ctx.companyId,
      },
    });
    if (!dept) {
      throw new AppError('NOT_FOUND', 'Department not found');
    }
    return serializeDepartment(dept);
  });
}

export async function createDepartment(
  basePrisma: BasePrismaClient,
  input: {
    code: string;
    name: string;
    head_user_id?: string | null;
    status?: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  },
): Promise<DepartmentDto> {
  const ctx = requireTenantContext();
  if (
    ctx.role !== 'DEVELOPER_ADMIN' &&
    ctx.role !== 'COMPANY_OWNER' &&
    ctx.role !== 'FINANCE_OFFICER'
  ) {
    throw new AppError('FORBIDDEN', 'Insufficient permissions to create department');
  }

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.department.findFirst({
      where: { company_id: ctx.companyId, code: input.code },
    });
    if (existing) {
      throw new AppError('CONFLICT', `Department code '${input.code}' already exists`);
    }

    const created = await tx.department.create({
      data: {
        company_id: ctx.companyId,
        code: input.code,
        name: input.name,
        head_user_id: input.head_user_id ?? null,
        status: input.status ?? 'ACTIVE',
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'Department',
      entityId: created.id,
      action: 'department.create',
      afterJson: {
        code: created.code,
        name: created.name,
        status: created.status,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeDepartment(created);
  });
}
