import { Prisma } from '../generated/prisma/client.js';
import type { BasePrismaClient } from '../db/rls-client.js';
import { runWithTenantDb } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { buildPaginationMeta, type ListQueryInput, type PaginatedResult } from '../lib/pagination.js';

export interface AuditLogDto {
  id: string;
  company_id: string;
  actor_user_id: string | null;
  entity_type: string;
  entity_id: string;
  action: string;
  before_json: Prisma.JsonValue | null;
  after_json: Prisma.JsonValue | null;
  ip_address: string | null;
  created_at: string;
}

export function serializeAuditLog(row: {
  id: string;
  company_id: string;
  actor_user_id: string | null;
  entity_type: string;
  entity_id: string;
  action: string;
  before_json: Prisma.JsonValue | null;
  after_json: Prisma.JsonValue | null;
  ip_address: string | null;
  created_at: Date;
}): AuditLogDto {
  return {
    id: row.id,
    company_id: row.company_id,
    actor_user_id: row.actor_user_id,
    entity_type: row.entity_type,
    entity_id: row.entity_id,
    action: row.action,
    before_json: row.before_json,
    after_json: row.after_json,
    ip_address: row.ip_address,
    created_at: row.created_at.toISOString(),
  };
}

export async function recordAuditLog(
  tx: Prisma.TransactionClient,
  params: {
    companyId: string;
    actorUserId: string | null;
    entityType: string;
    entityId: string;
    action: string;
    beforeJson?: Prisma.InputJsonValue | null;
    afterJson?: Prisma.InputJsonValue | null;
    ipAddress?: string | null;
  },
): Promise<void> {
  await tx.auditLog.create({
    data: {
      company_id: params.companyId,
      actor_user_id: params.actorUserId,
      entity_type: params.entityType,
      entity_id: params.entityId,
      action: params.action,
      before_json: params.beforeJson ?? Prisma.JsonNull,
      after_json: params.afterJson ?? Prisma.JsonNull,
      ip_address: params.ipAddress ?? null,
    },
  });
}

const AUDIT_SORT_FIELDS = new Set(['created_at', 'entity_type', 'action']);

export async function listAuditLogs(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<AuditLogDto>> {
  const ctx = requireTenantContext();
  const sortBy = AUDIT_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'created_at';
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const where: Prisma.AuditLogWhereInput = {
      company_id: ctx.companyId,
      ...(query.tab && query.tab !== 'all' ? { entity_type: query.tab } : {}),
      ...(query.q
        ? {
            OR: [
              { action: { contains: query.q, mode: 'insensitive' } },
              { entity_type: { contains: query.q, mode: 'insensitive' } },
              { entity_id: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [total, rows, allCount] = await Promise.all([
      tx.auditLog.count({ where }),
      tx.auditLog.findMany({
        where,
        orderBy: { [sortBy]: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.auditLog.count({ where: { company_id: ctx.companyId } }),
    ]);

    return {
      data: rows.map(serializeAuditLog),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: allCount,
        },
        aggregates: {},
      }),
    };
  });
}
