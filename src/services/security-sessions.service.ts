import { Prisma } from '../generated/prisma/client.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import {
  buildPaginationMeta,
  type ListQueryInput,
  type PaginatedResult,
} from '../lib/pagination.js';
import { recordAuditLog } from './audit.service.js';

export interface SecuritySessionDto {
  id: string;
  company_id: string;
  user_id: string;
  user_name: string;
  user_email: string;
  two_factor_verified: boolean;
  ip_address: string | null;
  user_agent: string | null;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
  is_current: boolean;
  status: 'ACTIVE' | 'REVOKED' | 'EXPIRED';
}

const SESSION_SORT_FIELDS = new Set(['created_at', 'expires_at', 'revoked_at']);

function computeSessionStatus(
  revokedAt: Date | null,
  expiresAt: Date,
  nowMs: number,
): 'ACTIVE' | 'REVOKED' | 'EXPIRED' {
  if (revokedAt !== null) return 'REVOKED';
  if (expiresAt.getTime() <= nowMs) return 'EXPIRED';
  return 'ACTIVE';
}

export async function listSecuritySessions(
  basePrisma: BasePrismaClient,
  query: ListQueryInput & { user_id?: string },
): Promise<PaginatedResult<SecuritySessionDto>> {
  const ctx = requireTenantContext();
  const isPrivileged =
    ctx.role === 'DEVELOPER_ADMIN' || ctx.role === 'COMPANY_OWNER';
  const sortBy = SESSION_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'created_at';
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';
  const now = new Date();

  return runWithTenantDb(basePrisma, async (tx) => {
    const scopeUserId = isPrivileged ? query.user_id : ctx.userId;

    const baseWhere: Prisma.SessionWhereInput = {
      company_id: ctx.companyId,
      ...(scopeUserId ? { user_id: scopeUserId } : {}),
      ...(query.q
        ? {
            OR: [
              { ip_address: { contains: query.q, mode: 'insensitive' } },
              { user_agent: { contains: query.q, mode: 'insensitive' } },
              {
                user: {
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

    const tab = (query.tab ?? query.status ?? 'active').toLowerCase();
    const tabWhere: Prisma.SessionWhereInput =
      tab === 'active'
        ? { ...baseWhere, revoked_at: null, expires_at: { gt: now } }
        : tab === 'revoked'
          ? { ...baseWhere, revoked_at: { not: null } }
          : tab === 'expired'
            ? { ...baseWhere, revoked_at: null, expires_at: { lte: now } }
            : baseWhere;

    const [total, rows, activeCount, revokedCount, expiredCount] = await Promise.all([
      tx.session.count({ where: tabWhere }),
      tx.session.findMany({
        where: tabWhere,
        include: {
          user: { select: { name: true, email: true } },
        },
        orderBy: { [sortBy]: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.session.count({ where: { ...baseWhere, revoked_at: null, expires_at: { gt: now } } }),
      tx.session.count({ where: { ...baseWhere, revoked_at: { not: null } } }),
      tx.session.count({ where: { ...baseWhere, revoked_at: null, expires_at: { lte: now } } }),
    ]);

    const nowMs = now.getTime();
    const data: SecuritySessionDto[] = rows.map((row) => ({
      id: row.id,
      company_id: row.company_id,
      user_id: row.user_id,
      user_name: row.user.name,
      user_email: row.user.email,
      two_factor_verified: row.two_factor_verified,
      ip_address: row.ip_address,
      user_agent: row.user_agent,
      expires_at: row.expires_at.toISOString(),
      revoked_at: row.revoked_at ? row.revoked_at.toISOString() : null,
      created_at: row.created_at.toISOString(),
      is_current: row.id === ctx.sessionId,
      status: computeSessionStatus(row.revoked_at, row.expires_at, nowMs),
    }));

    return {
      data,
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: activeCount + revokedCount + expiredCount,
          active: activeCount,
          revoked: revokedCount,
          expired: expiredCount,
        },
        aggregates: {
          activeCount,
          revokedCount,
          expiredCount,
        },
      }),
    };
  });
}

export async function revokeSecuritySession(
  basePrisma: BasePrismaClient,
  sessionId: string,
): Promise<SecuritySessionDto> {
  const ctx = requireTenantContext();
  const isPrivileged =
    ctx.role === 'DEVELOPER_ADMIN' || ctx.role === 'COMPANY_OWNER';

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.session.findFirst({
      where: { id: sessionId, company_id: ctx.companyId },
      include: { user: { select: { name: true, email: true } } },
    });

    if (!existing) {
      throw new AppError('NOT_FOUND', 'Session not found');
    }

    if (existing.user_id !== ctx.userId && !isPrivileged) {
      throw new AppError('FORBIDDEN', 'You can only revoke your own sessions');
    }

    const revokedAt = existing.revoked_at ?? new Date();
    const updated =
      existing.revoked_at !== null
        ? existing
        : await tx.session.update({
            where: { id: existing.id },
            data: { revoked_at: revokedAt },
            include: { user: { select: { name: true, email: true } } },
          });

    if (existing.revoked_at === null) {
      await recordAuditLog(tx, {
        companyId: ctx.companyId,
        actorUserId: ctx.userId,
        entityType: 'Session',
        entityId: updated.id,
        action: 'security.session_revoke',
        beforeJson: { revoked_at: null, target_user_id: existing.user_id },
        afterJson: { revoked_at: revokedAt.toISOString(), target_user_id: existing.user_id },
        ipAddress: ctx.ipAddress,
      });
    }

    return {
      id: updated.id,
      company_id: updated.company_id,
      user_id: updated.user_id,
      user_name: updated.user.name,
      user_email: updated.user.email,
      two_factor_verified: updated.two_factor_verified,
      ip_address: updated.ip_address,
      user_agent: updated.user_agent,
      expires_at: updated.expires_at.toISOString(),
      revoked_at: updated.revoked_at ? updated.revoked_at.toISOString() : null,
      created_at: updated.created_at.toISOString(),
      is_current: updated.id === ctx.sessionId,
      status: computeSessionStatus(updated.revoked_at, updated.expires_at, Date.now()),
    };
  });
}
