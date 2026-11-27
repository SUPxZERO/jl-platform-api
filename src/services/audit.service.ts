import { Prisma } from '../generated/prisma/client.js';
import type { BasePrismaClient } from '../db/rls-client.js';
import { runWithTenantDb } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import { buildPaginationMeta, type ListQueryInput, type PaginatedResult } from '../lib/pagination.js';

export interface AuditLogDto {
  id: string;
  company_id: string;
  actor_user_id: string | null;
  actor_name?: string | null;
  actor_email?: string | null;
  entity_type: string;
  entity_id: string;
  action: string;
  before_json: Prisma.JsonValue | null;
  after_json: Prisma.JsonValue | null;
  ip_address: string | null;
  created_at: string;
}

export type AuditDiffKind = 'ADDED' | 'REMOVED' | 'CHANGED';

export interface AuditDiffEntryDto {
  path: string;
  kind: AuditDiffKind;
  before: unknown;
  after: unknown;
}

export interface AuditLogDiffResponseDto {
  audit_log: AuditLogDto;
  summary: {
    added: number;
    removed: number;
    changed: number;
    total: number;
  };
  diffs: AuditDiffEntryDto[];
}

export interface AuditLogListQueryInput extends ListQueryInput {
  actor_user_id?: string;
  entity_type?: string;
  action?: string;
  date_from?: string;
  date_to?: string;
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
  actor?: { name: string; email: string } | null;
}): AuditLogDto {
  return {
    id: row.id,
    company_id: row.company_id,
    actor_user_id: row.actor_user_id,
    actor_name: row.actor?.name ?? null,
    actor_email: row.actor?.email ?? null,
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, idx) => valuesEqual(item, b[idx]));
  }
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((k) => Object.prototype.hasOwnProperty.call(b, k) && valuesEqual(a[k], b[k]));
  }
  return false;
}

function collectJsonDiffs(
  beforeVal: unknown,
  afterVal: unknown,
  path: string,
  out: AuditDiffEntryDto[],
): void {
  const beforeMissing = beforeVal === undefined || beforeVal === null;
  const afterMissing = afterVal === undefined || afterVal === null;

  if (beforeMissing && afterMissing) {
    return;
  }

  if (beforeMissing && !afterMissing) {
    if (isPlainRecord(afterVal) && Object.keys(afterVal).length > 0) {
      for (const key of Object.keys(afterVal).sort()) {
        const nextPath = path ? `${path}.${key}` : key;
        collectJsonDiffs(undefined, afterVal[key], nextPath, out);
      }
      return;
    }
    if (Array.isArray(afterVal) && afterVal.length > 0) {
      for (let i = 0; i < afterVal.length; i += 1) {
        const nextPath = path ? `${path}[${i}]` : `[${i}]`;
        collectJsonDiffs(undefined, afterVal[i], nextPath, out);
      }
      return;
    }
    out.push({
      path: path || '$',
      kind: 'ADDED',
      before: null,
      after: afterVal,
    });
    return;
  }

  if (!beforeMissing && afterMissing) {
    if (isPlainRecord(beforeVal) && Object.keys(beforeVal).length > 0) {
      for (const key of Object.keys(beforeVal).sort()) {
        const nextPath = path ? `${path}.${key}` : key;
        collectJsonDiffs(beforeVal[key], undefined, nextPath, out);
      }
      return;
    }
    if (Array.isArray(beforeVal) && beforeVal.length > 0) {
      for (let i = 0; i < beforeVal.length; i += 1) {
        const nextPath = path ? `${path}[${i}]` : `[${i}]`;
        collectJsonDiffs(beforeVal[i], undefined, nextPath, out);
      }
      return;
    }
    out.push({
      path: path || '$',
      kind: 'REMOVED',
      before: beforeVal,
      after: null,
    });
    return;
  }

  if (valuesEqual(beforeVal, afterVal)) {
    return;
  }

  if (isPlainRecord(beforeVal) && isPlainRecord(afterVal)) {
    const allKeys = Array.from(new Set([...Object.keys(beforeVal), ...Object.keys(afterVal)])).sort();
    for (const key of allKeys) {
      const hasBefore = Object.prototype.hasOwnProperty.call(beforeVal, key);
      const hasAfter = Object.prototype.hasOwnProperty.call(afterVal, key);
      const nextPath = path ? `${path}.${key}` : key;
      if (!hasBefore && hasAfter) {
        collectJsonDiffs(undefined, afterVal[key], nextPath, out);
      } else if (hasBefore && !hasAfter) {
        collectJsonDiffs(beforeVal[key], undefined, nextPath, out);
      } else {
        collectJsonDiffs(beforeVal[key], afterVal[key], nextPath, out);
      }
    }
    return;
  }

  if (Array.isArray(beforeVal) && Array.isArray(afterVal)) {
    const maxLen = Math.max(beforeVal.length, afterVal.length);
    for (let i = 0; i < maxLen; i += 1) {
      const nextPath = path ? `${path}[${i}]` : `[${i}]`;
      if (i >= beforeVal.length) {
        collectJsonDiffs(undefined, afterVal[i], nextPath, out);
      } else if (i >= afterVal.length) {
        collectJsonDiffs(beforeVal[i], undefined, nextPath, out);
      } else {
        collectJsonDiffs(beforeVal[i], afterVal[i], nextPath, out);
      }
    }
    return;
  }

  out.push({
    path: path || '$',
    kind: 'CHANGED',
    before: beforeVal,
    after: afterVal,
  });
}

export function computeJsonDiff(beforeJson: unknown, afterJson: unknown): AuditDiffEntryDto[] {
  const diffs: AuditDiffEntryDto[] = [];
  collectJsonDiffs(beforeJson, afterJson, '', diffs);
  diffs.sort((a, b) => a.path.localeCompare(b.path));
  return diffs;
}

const AUDIT_SORT_FIELDS = new Set(['created_at', 'entity_type', 'action']);

export async function listAuditLogs(
  basePrisma: BasePrismaClient,
  query: AuditLogListQueryInput,
): Promise<PaginatedResult<AuditLogDto>> {
  const ctx = requireTenantContext();
  const sortBy = AUDIT_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'created_at';
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  const dateFilter: Prisma.DateTimeFilter = {};
  if (query.date_from) {
    const parsedFrom = new Date(query.date_from);
    if (Number.isNaN(parsedFrom.getTime())) {
      throw new AppError('VALIDATION_ERROR', 'Invalid date_from timestamp');
    }
    dateFilter.gte = parsedFrom;
  }
  if (query.date_to) {
    const parsedTo = new Date(query.date_to);
    if (Number.isNaN(parsedTo.getTime())) {
      throw new AppError('VALIDATION_ERROR', 'Invalid date_to timestamp');
    }
    // If YYYY-MM-DD was provided without time, include the full end day
    if (/^\d{4}-\d{2}-\d{2}$/.test(query.date_to.trim())) {
      parsedTo.setUTCHours(23, 59, 59, 999);
    }
    dateFilter.lte = parsedTo;
  }

  return runWithTenantDb(basePrisma, async (tx) => {
    const baseWhere: Prisma.AuditLogWhereInput = {
      company_id: ctx.companyId,
      ...(query.actor_user_id ? { actor_user_id: query.actor_user_id } : {}),
      ...(query.entity_type ? { entity_type: query.entity_type } : {}),
      ...(query.action ? { action: { contains: query.action, mode: 'insensitive' } } : {}),
      ...(Object.keys(dateFilter).length > 0 ? { created_at: dateFilter } : {}),
      ...(query.q
        ? {
            OR: [
              { action: { contains: query.q, mode: 'insensitive' } },
              { entity_type: { contains: query.q, mode: 'insensitive' } },
              { entity_id: { contains: query.q, mode: 'insensitive' } },
              { ip_address: { contains: query.q, mode: 'insensitive' } },
              {
                actor: {
                  is: {
                    OR: [
                      { name: { contains: query.q, mode: 'insensitive' } },
                      { email: { contains: query.q, mode: 'insensitive' } },
                    ],
                  },
                },
              },
            ],
          }
        : {}),
    };

    const filteredWhere: Prisma.AuditLogWhereInput = {
      ...baseWhere,
      ...(query.tab && query.tab !== 'all' ? { entity_type: query.tab } : {}),
    };

    const [total, rows, allCount, groupedByEntity] = await Promise.all([
      tx.auditLog.count({ where: filteredWhere }),
      tx.auditLog.findMany({
        where: filteredWhere,
        include: {
          actor: {
            select: { name: true, email: true },
          },
        },
        orderBy: { [sortBy]: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.auditLog.count({ where: baseWhere }),
      tx.auditLog.groupBy({
        by: ['entity_type'],
        where: baseWhere,
        _count: { _all: true },
      }),
    ]);

    const tabCounts: Record<string, number> = { all: allCount };
    for (const grp of groupedByEntity) {
      tabCounts[grp.entity_type] = grp._count._all;
    }

    return {
      data: rows.map(serializeAuditLog),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts,
        aggregates: {
          distinctEntityTypes: groupedByEntity.length,
        },
      }),
    };
  });
}

export async function getAuditLogDiff(
  basePrisma: BasePrismaClient,
  auditLogId: string,
): Promise<AuditLogDiffResponseDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const row = await tx.auditLog.findFirst({
      where: { id: auditLogId, company_id: ctx.companyId },
      include: {
        actor: {
          select: { name: true, email: true },
        },
      },
    });
    if (!row) {
      throw new AppError('NOT_FOUND', 'Audit log entry not found');
    }

    const diffs = computeJsonDiff(row.before_json, row.after_json);
    const added = diffs.filter((d) => d.kind === 'ADDED').length;
    const removed = diffs.filter((d) => d.kind === 'REMOVED').length;
    const changed = diffs.filter((d) => d.kind === 'CHANGED').length;

    return {
      audit_log: serializeAuditLog(row),
      summary: {
        added,
        removed,
        changed,
        total: diffs.length,
      },
      diffs,
    };
  });
}
