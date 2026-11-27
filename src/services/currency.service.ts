import { Prisma } from '../generated/prisma/client.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import { buildPaginationMeta, type ListQueryInput, type PaginatedResult } from '../lib/pagination.js';
import { recordAuditLog } from './audit.service.js';

export interface CurrencyDto {
  id: string;
  company_id: string;
  code: string;
  name: string;
  symbol: string;
  decimal_places: number;
  is_base: boolean;
  is_active: boolean;
  rate_to_base: string;
  created_at: string;
  updated_at: string;
}

function serializeCurrency(row: {
  id: string;
  company_id: string;
  code: string;
  name: string;
  symbol: string;
  decimal_places: number;
  is_base: boolean;
  is_active: boolean;
  rate_to_base: Prisma.Decimal;
  created_at: Date;
  updated_at: Date;
}): CurrencyDto {
  return {
    id: row.id,
    company_id: row.company_id,
    code: row.code,
    name: row.name,
    symbol: row.symbol,
    decimal_places: row.decimal_places,
    is_base: row.is_base,
    is_active: row.is_active,
    rate_to_base: row.rate_to_base.toFixed(6),
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

const CURRENCY_SORT_FIELDS = new Set(['code', 'name', 'is_base', 'created_at']);

export async function listCurrencies(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<CurrencyDto>> {
  const ctx = requireTenantContext();
  const sortBy = CURRENCY_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'code';
  const sortDir = query.sortDir === 'desc' ? 'desc' : 'asc';
  const tabLower = query.tab?.toLowerCase();

  return runWithTenantDb(basePrisma, async (tx) => {
    const baseWhere: Prisma.CurrencyWhereInput = {
      company_id: ctx.companyId,
      ...(query.q
        ? {
            OR: [
              { code: { contains: query.q, mode: 'insensitive' } },
              { name: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const filteredWhere: Prisma.CurrencyWhereInput = {
      ...baseWhere,
      ...(tabLower === 'active'
        ? { is_active: true }
        : tabLower === 'inactive'
          ? { is_active: false }
          : {}),
    };

    const [total, rows, activeCount, inactiveCount] = await Promise.all([
      tx.currency.count({ where: filteredWhere }),
      tx.currency.findMany({
        where: filteredWhere,
        orderBy: { [sortBy]: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.currency.count({ where: { ...baseWhere, is_active: true } }),
      tx.currency.count({ where: { ...baseWhere, is_active: false } }),
    ]);

    return {
      data: rows.map(serializeCurrency),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: activeCount + inactiveCount,
          active: activeCount,
          inactive: inactiveCount,
        },
        aggregates: {
          totalActive: activeCount,
        },
      }),
    };
  });
}

export async function createCurrency(
  basePrisma: BasePrismaClient,
  input: {
    code: string;
    name: string;
    symbol: string;
    decimal_places: number;
    is_base: boolean;
    is_active: boolean;
    rate_to_base: string;
  },
): Promise<CurrencyDto> {
  const ctx = requireTenantContext();
  if (
    ctx.role !== 'DEVELOPER_ADMIN' &&
    ctx.role !== 'COMPANY_OWNER' &&
    ctx.role !== 'FINANCE_OFFICER'
  ) {
    throw new AppError('FORBIDDEN', 'Insufficient permissions to manage currencies');
  }

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.currency.findFirst({
      where: { company_id: ctx.companyId, code: input.code },
    });
    if (existing) {
      throw new AppError('CONFLICT', `Currency '${input.code}' already exists`);
    }

    if (input.is_base) {
      await tx.currency.updateMany({
        where: { company_id: ctx.companyId, is_base: true },
        data: { is_base: false },
      });
    }

    const created = await tx.currency.create({
      data: {
        company_id: ctx.companyId,
        code: input.code,
        name: input.name,
        symbol: input.symbol,
        decimal_places: input.decimal_places,
        is_base: input.is_base,
        is_active: input.is_active,
        rate_to_base: new Prisma.Decimal(input.is_base ? '1.000000' : input.rate_to_base),
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'Currency',
      entityId: created.id,
      action: 'currency.create',
      afterJson: {
        code: created.code,
        is_base: created.is_base,
        rate_to_base: created.rate_to_base.toFixed(6),
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeCurrency(created);
  });
}
