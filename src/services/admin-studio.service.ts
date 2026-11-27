import { randomUUID } from 'node:crypto';
import { CompanyRole, Prisma } from '../generated/prisma/client.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { hashPassword } from '../lib/crypto.js';
import { AppError } from '../lib/errors.js';
import { formatMoney, formatRate, toDecimal } from '../lib/money.js';
import {
  buildPaginationMeta,
  type ListQueryInput,
  type PaginatedResult,
} from '../lib/pagination.js';
import { recordAuditLog } from './audit.service.js';
import type { CompanyDto, MembershipDto } from './auth.service.js';
import type { CurrencyDto } from './currency.service.js';
import type { DepartmentDto } from './department.service.js';
import { createPresignedAttachment, type PresignAttachmentResult } from './storage.service.js';

function requireStudioAdmin(): ReturnType<typeof requireTenantContext> {
  const ctx = requireTenantContext();
  if (ctx.role !== 'DEVELOPER_ADMIN' && ctx.role !== 'COMPANY_OWNER') {
    throw new AppError(
      'FORBIDDEN',
      'Only Company Owner or Developer Admin can access Admin Configuration Studio',
    );
  }
  return ctx;
}

// ==========================================
// 1. Approval Rules
// ==========================================

export interface ApprovalRuleStepDto {
  step_order: number;
  required_role: CompanyRole;
}

export interface ApprovalRuleDto {
  id: string;
  company_id: string;
  name: string;
  department_id: string | null;
  request_type_id: string | null;
  min_amount_base: string;
  max_amount_base: string | null;
  steps_json: ApprovalRuleStepDto[];
  priority: number;
  is_active: boolean;
  version: number;
  created_at: string;
  updated_at: string;
}

function parseStepsJson(raw: Prisma.JsonValue): ApprovalRuleStepDto[] {
  if (!Array.isArray(raw)) return [];
  const steps: ApprovalRuleStepDto[] = [];
  for (const item of raw) {
    if (
      item &&
      typeof item === 'object' &&
      'step_order' in item &&
      'required_role' in item &&
      typeof item.step_order === 'number' &&
      typeof item.required_role === 'string'
    ) {
      steps.push({
        step_order: item.step_order,
        required_role: item.required_role as CompanyRole,
      });
    }
  }
  return steps.sort((a, b) => a.step_order - b.step_order);
}

function serializeApprovalRule(row: {
  id: string;
  company_id: string;
  name: string;
  department_id: string | null;
  request_type_id: string | null;
  min_amount_base: Prisma.Decimal;
  max_amount_base: Prisma.Decimal | null;
  steps_json: Prisma.JsonValue;
  priority: number;
  is_active: boolean;
  version: number;
  created_at: Date;
  updated_at: Date;
}): ApprovalRuleDto {
  return {
    id: row.id,
    company_id: row.company_id,
    name: row.name,
    department_id: row.department_id,
    request_type_id: row.request_type_id,
    min_amount_base: formatMoney(row.min_amount_base),
    max_amount_base: row.max_amount_base ? formatMoney(row.max_amount_base) : null,
    steps_json: parseStepsJson(row.steps_json),
    priority: row.priority,
    is_active: row.is_active,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

const RULE_SORT_FIELDS = new Set(['priority', 'name', 'min_amount_base', 'is_active', 'created_at']);

export async function listApprovalRules(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<ApprovalRuleDto>> {
  const ctx = requireTenantContext();
  const sortBy = RULE_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'priority';
  const sortDir = query.sortBy === 'priority' && !query.sortDir ? 'desc' : query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const baseWhere: Prisma.ApprovalRuleWhereInput = {
      company_id: ctx.companyId,
      ...(query.dept && query.dept.toLowerCase() !== 'all' ? { department_id: query.dept } : {}),
      ...(query.q
        ? {
            name: { contains: query.q, mode: 'insensitive' },
          }
        : {}),
    };

    const tabLower = (query.status ?? query.tab)?.toLowerCase();
    const activeFilter =
      tabLower === 'active' ? true : tabLower === 'inactive' ? false : undefined;

    const filteredWhere: Prisma.ApprovalRuleWhereInput = {
      ...baseWhere,
      ...(activeFilter !== undefined ? { is_active: activeFilter } : {}),
    };

    const [total, rows, activeCount, inactiveCount] = await Promise.all([
      tx.approvalRule.count({ where: filteredWhere }),
      tx.approvalRule.findMany({
        where: filteredWhere,
        orderBy: [{ [sortBy]: sortDir }, { created_at: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.approvalRule.count({ where: { ...baseWhere, is_active: true } }),
      tx.approvalRule.count({ where: { ...baseWhere, is_active: false } }),
    ]);

    return {
      data: rows.map(serializeApprovalRule),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: activeCount + inactiveCount,
          active: activeCount,
          inactive: inactiveCount,
        },
        aggregates: { activeRules: activeCount },
      }),
    };
  });
}

export async function createApprovalRule(
  basePrisma: BasePrismaClient,
  input: {
    name: string;
    department_id?: string | null;
    request_type_id?: string | null;
    min_amount_base?: string;
    max_amount_base?: string | null;
    steps_json: ApprovalRuleStepDto[];
    priority?: number;
    is_active?: boolean;
  },
): Promise<ApprovalRuleDto> {
  const ctx = requireStudioAdmin();
  const minAmt = toDecimal(input.min_amount_base ?? '0').toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
  const maxAmt =
    input.max_amount_base !== undefined && input.max_amount_base !== null
      ? toDecimal(input.max_amount_base).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
      : null;

  if (maxAmt && maxAmt.lt(minAmt)) {
    throw new AppError('VALIDATION_ERROR', 'max_amount_base cannot be less than min_amount_base');
  }

  return runWithTenantDb(basePrisma, async (tx) => {
    if (input.department_id) {
      const dept = await tx.department.findFirst({
        where: { id: input.department_id, company_id: ctx.companyId },
      });
      if (!dept) throw new AppError('NOT_FOUND', 'Department not found');
    }
    if (input.request_type_id) {
      const rt = await tx.requestType.findFirst({
        where: { id: input.request_type_id, company_id: ctx.companyId },
      });
      if (!rt) throw new AppError('NOT_FOUND', 'Request type not found');
    }

    const sortedSteps = [...input.steps_json].sort((a, b) => a.step_order - b.step_order);

    const created = await tx.approvalRule.create({
      data: {
        company_id: ctx.companyId,
        name: input.name.trim(),
        department_id: input.department_id ?? null,
        request_type_id: input.request_type_id ?? null,
        min_amount_base: minAmt,
        max_amount_base: maxAmt,
        steps_json: sortedSteps as unknown as Prisma.InputJsonValue,
        priority: input.priority ?? 0,
        is_active: input.is_active ?? true,
        version: 1,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'ApprovalRule',
      entityId: created.id,
      action: 'approval_rule.create',
      afterJson: {
        name: created.name,
        min_amount_base: formatMoney(created.min_amount_base),
        max_amount_base: created.max_amount_base ? formatMoney(created.max_amount_base) : null,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeApprovalRule(created);
  });
}

export async function updateApprovalRule(
  basePrisma: BasePrismaClient,
  ruleId: string,
  input: {
    name?: string;
    department_id?: string | null;
    request_type_id?: string | null;
    min_amount_base?: string;
    max_amount_base?: string | null;
    steps_json?: ApprovalRuleStepDto[];
    priority?: number;
    is_active?: boolean;
  },
): Promise<ApprovalRuleDto> {
  const ctx = requireStudioAdmin();

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.approvalRule.findFirst({
      where: { id: ruleId, company_id: ctx.companyId },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Approval rule not found');
    }

    const minAmt =
      input.min_amount_base !== undefined
        ? toDecimal(input.min_amount_base).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
        : existing.min_amount_base;
    const maxAmt =
      input.max_amount_base === null
        ? null
        : input.max_amount_base !== undefined
          ? toDecimal(input.max_amount_base).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
          : existing.max_amount_base;

    if (maxAmt && maxAmt.lt(minAmt)) {
      throw new AppError('VALIDATION_ERROR', 'max_amount_base cannot be less than min_amount_base');
    }

    const updated = await tx.approvalRule.update({
      where: { id: existing.id },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.department_id !== undefined ? { department_id: input.department_id } : {}),
        ...(input.request_type_id !== undefined ? { request_type_id: input.request_type_id } : {}),
        min_amount_base: minAmt,
        max_amount_base: maxAmt,
        ...(input.steps_json !== undefined
          ? {
              steps_json: [...input.steps_json].sort(
                (a, b) => a.step_order - b.step_order,
              ) as unknown as Prisma.InputJsonValue,
              version: existing.version + 1,
            }
          : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.is_active !== undefined ? { is_active: input.is_active } : {}),
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'ApprovalRule',
      entityId: updated.id,
      action: 'approval_rule.update',
      beforeJson: { name: existing.name, is_active: existing.is_active, version: existing.version },
      afterJson: { name: updated.name, is_active: updated.is_active, version: updated.version },
      ipAddress: ctx.ipAddress,
    });

    return serializeApprovalRule(updated);
  });
}

export async function deleteApprovalRule(
  basePrisma: BasePrismaClient,
  ruleId: string,
): Promise<{ deleted: true; id: string }> {
  const ctx = requireStudioAdmin();

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.approvalRule.findFirst({
      where: { id: ruleId, company_id: ctx.companyId },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Approval rule not found');
    }

    await tx.approvalRule.delete({ where: { id: existing.id } });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'ApprovalRule',
      entityId: existing.id,
      action: 'approval_rule.delete',
      beforeJson: { name: existing.name },
      ipAddress: ctx.ipAddress,
    });

    return { deleted: true, id: existing.id };
  });
}

/**
 * Evaluates active `ApprovalRule` rows for a submitted PaymentRequest.
 * Specificity order: priority DESC, then exact (dept + request_type) match,
 * then single match, then wildcard match.
 */
export async function resolveMatchingApprovalRuleSteps(
  tx: Prisma.TransactionClient,
  params: {
    companyId: string;
    departmentId: string;
    requestTypeId: string | null;
    baseAmount: Prisma.Decimal;
  },
): Promise<ApprovalRuleStepDto[] | null> {
  const rules = await tx.approvalRule.findMany({
    where: {
      company_id: params.companyId,
      is_active: true,
      min_amount_base: { lte: params.baseAmount },
      AND: [
        {
          OR: [{ department_id: params.departmentId }, { department_id: null }],
        },
        {
          OR: [
            ...(params.requestTypeId ? [{ request_type_id: params.requestTypeId }] : []),
            { request_type_id: null },
          ],
        },
        {
          OR: [{ max_amount_base: { gte: params.baseAmount } }, { max_amount_base: null }],
        },
      ],
    },
    orderBy: [{ priority: 'desc' }, { created_at: 'desc' }],
  });

  if (rules.length === 0) return null;

  const scored = rules
    .map((r) => ({
      rule: r,
      specificity:
        (r.department_id === params.departmentId ? 2 : 0) +
        (params.requestTypeId && r.request_type_id === params.requestTypeId ? 1 : 0),
    }))
    .sort((a, b) => {
      if (b.rule.priority !== a.rule.priority) return b.rule.priority - a.rule.priority;
      return b.specificity - a.specificity;
    });

  const winner = scored[0]?.rule;
  if (!winner) return null;
  const parsed = parseStepsJson(winner.steps_json);
  return parsed.length > 0 ? parsed : null;
}

// ==========================================
// 2. Numbering Sequences
// ==========================================

export interface NumberingSequenceDto {
  id: string;
  company_id: string;
  entity_type: string;
  prefix: string;
  include_year: boolean;
  current_seq: number;
  padding: number;
  preview: string;
  created_at: string;
  updated_at: string;
}

export function formatSequenceNumber(params: {
  prefix: string;
  includeYear: boolean;
  seq: number;
  padding: number;
  year?: number;
}): string {
  const numPart = String(params.seq).padStart(params.padding, '0');
  if (params.includeYear) {
    const yr = params.year ?? new Date().getUTCFullYear();
    return `${params.prefix}-${yr}-${numPart}`;
  }
  return `${params.prefix}-${numPart}`;
}

function serializeSequence(row: {
  id: string;
  company_id: string;
  entity_type: string;
  prefix: string;
  include_year: boolean;
  current_seq: number;
  padding: number;
  created_at: Date;
  updated_at: Date;
}): NumberingSequenceDto {
  return {
    id: row.id,
    company_id: row.company_id,
    entity_type: row.entity_type,
    prefix: row.prefix,
    include_year: row.include_year,
    current_seq: row.current_seq,
    padding: row.padding,
    preview: formatSequenceNumber({
      prefix: row.prefix,
      includeYear: row.include_year,
      seq: row.current_seq + 1,
      padding: row.padding,
    }),
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export async function allocateNextSequence(
  tx: Prisma.TransactionClient,
  companyId: string,
  entityType: string,
  defaultPrefix: string,
  fallbackCount = 0,
): Promise<string> {
  const normalizedType = entityType.toUpperCase();
  const existing = await tx.numberingSequence.findFirst({
    where: { company_id: companyId, entity_type: normalizedType },
  });

  if (!existing) {
    const created = await tx.numberingSequence.create({
      data: {
        company_id: companyId,
        entity_type: normalizedType,
        prefix: defaultPrefix,
        include_year: true,
        current_seq: fallbackCount + 1,
        padding: 4,
      },
    });
    return formatSequenceNumber({
      prefix: created.prefix,
      includeYear: created.include_year,
      seq: created.current_seq,
      padding: created.padding,
    });
  }

  const nextSeq = Math.max(existing.current_seq, fallbackCount) + 1;
  const updated = await tx.numberingSequence.update({
    where: { id: existing.id },
    data: { current_seq: nextSeq },
  });

  return formatSequenceNumber({
    prefix: updated.prefix,
    includeYear: updated.include_year,
    seq: updated.current_seq,
    padding: updated.padding,
  });
}

export async function listNumberingSequences(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<NumberingSequenceDto>> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const where: Prisma.NumberingSequenceWhereInput = {
      company_id: ctx.companyId,
      ...(query.q
        ? {
            OR: [
              { entity_type: { contains: query.q, mode: 'insensitive' } },
              { prefix: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [total, rows] = await Promise.all([
      tx.numberingSequence.count({ where }),
      tx.numberingSequence.findMany({
        where,
        orderBy: { entity_type: 'asc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ]);

    return {
      data: rows.map(serializeSequence),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: { all: total },
        aggregates: { totalSequences: total },
      }),
    };
  });
}

export async function upsertNumberingSequence(
  basePrisma: BasePrismaClient,
  input: {
    entity_type: string;
    prefix: string;
    include_year?: boolean;
    current_seq?: number;
    padding?: number;
  },
): Promise<NumberingSequenceDto> {
  const ctx = requireStudioAdmin();
  const entityType = input.entity_type.trim().toUpperCase();
  const prefix = input.prefix.trim().toUpperCase();

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.numberingSequence.findFirst({
      where: { company_id: ctx.companyId, entity_type: entityType },
    });

    const saved = existing
      ? await tx.numberingSequence.update({
          where: { id: existing.id },
          data: {
            prefix,
            ...(input.include_year !== undefined ? { include_year: input.include_year } : {}),
            ...(input.current_seq !== undefined ? { current_seq: input.current_seq } : {}),
            ...(input.padding !== undefined ? { padding: input.padding } : {}),
          },
        })
      : await tx.numberingSequence.create({
          data: {
            company_id: ctx.companyId,
            entity_type: entityType,
            prefix,
            include_year: input.include_year ?? true,
            current_seq: input.current_seq ?? 0,
            padding: input.padding ?? 4,
          },
        });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'NumberingSequence',
      entityId: saved.id,
      action: existing ? 'numbering_sequence.update' : 'numbering_sequence.create',
      beforeJson: existing
        ? { prefix: existing.prefix, current_seq: existing.current_seq, padding: existing.padding }
        : null,
      afterJson: {
        entity_type: saved.entity_type,
        prefix: saved.prefix,
        current_seq: saved.current_seq,
        padding: saved.padding,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeSequence(saved);
  });
}

// ==========================================
// 3. Role Policies & Approval Limits
// ==========================================

export interface RolePolicyDto {
  id: string;
  company_id: string;
  role: CompanyRole;
  display_name: string;
  default_approval_limit_base: string;
  max_approval_limit_base: string | null;
  can_approve_over_budget: boolean;
  can_manage_studio: boolean;
  permissions_json: Record<string, unknown>;
  member_count?: number;
  created_at: string;
  updated_at: string;
}

const DEFAULT_ROLE_POLICIES: Array<{
  role: CompanyRole;
  display_name: string;
  default_limit: string;
  max_limit: string | null;
  can_approve_over_budget: boolean;
  can_manage_studio: boolean;
  permissions: Record<string, unknown>;
}> = [
  {
    role: 'DEVELOPER_ADMIN',
    display_name: 'Developer Admin',
    default_limit: '1000000.0000',
    max_limit: null,
    can_approve_over_budget: true,
    can_manage_studio: true,
    permissions: { studio: true, backups: true, approvals: true },
  },
  {
    role: 'COMPANY_OWNER',
    display_name: 'Company Owner / Manager',
    default_limit: '500000.0000',
    max_limit: null,
    can_approve_over_budget: true,
    can_manage_studio: true,
    permissions: { studio: true, backups: true, approvals: true },
  },
  {
    role: 'DEPARTMENT_LEAD',
    display_name: 'Department Lead',
    default_limit: '5000.0000',
    max_limit: '25000.0000',
    can_approve_over_budget: false,
    can_manage_studio: false,
    permissions: { studio: false, approvals: true },
  },
  {
    role: 'FINANCE_OFFICER',
    display_name: 'Finance Officer',
    default_limit: '2500.0000',
    max_limit: '10000.0000',
    can_approve_over_budget: false,
    can_manage_studio: false,
    permissions: { studio: false, payments: true, approvals: true },
  },
  {
    role: 'MEMBER',
    display_name: 'Member',
    default_limit: '0.0000',
    max_limit: '0.0000',
    can_approve_over_budget: false,
    can_manage_studio: false,
    permissions: { studio: false, approvals: false },
  },
];

function serializeRolePolicy(
  row: {
    id: string;
    company_id: string;
    role: CompanyRole;
    display_name: string;
    default_approval_limit_base: Prisma.Decimal;
    max_approval_limit_base: Prisma.Decimal | null;
    can_approve_over_budget: boolean;
    can_manage_studio: boolean;
    permissions_json: Prisma.JsonValue;
    created_at: Date;
    updated_at: Date;
  },
  memberCount?: number,
): RolePolicyDto {
  const perms =
    row.permissions_json &&
    typeof row.permissions_json === 'object' &&
    !Array.isArray(row.permissions_json)
      ? (row.permissions_json as Record<string, unknown>)
      : {};
  return {
    id: row.id,
    company_id: row.company_id,
    role: row.role,
    display_name: row.display_name,
    default_approval_limit_base: formatMoney(row.default_approval_limit_base),
    max_approval_limit_base: row.max_approval_limit_base
      ? formatMoney(row.max_approval_limit_base)
      : null,
    can_approve_over_budget: row.can_approve_over_budget,
    can_manage_studio: row.can_manage_studio,
    permissions_json: perms,
    ...(memberCount !== undefined ? { member_count: memberCount } : {}),
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

async function ensureDefaultRolePoliciesInTx(
  tx: Prisma.TransactionClient,
  companyId: string,
): Promise<
  Array<{
    id: string;
    company_id: string;
    role: CompanyRole;
    display_name: string;
    default_approval_limit_base: Prisma.Decimal;
    max_approval_limit_base: Prisma.Decimal | null;
    can_approve_over_budget: boolean;
    can_manage_studio: boolean;
    permissions_json: Prisma.JsonValue;
    created_at: Date;
    updated_at: Date;
  }>
> {
  const existing = await tx.rolePolicy.findMany({
    where: { company_id: companyId },
  });
  const byRole = new Map(existing.map((r) => [r.role, r]));

  for (const def of DEFAULT_ROLE_POLICIES) {
    if (!byRole.has(def.role)) {
      const created = await tx.rolePolicy.create({
        data: {
          company_id: companyId,
          role: def.role,
          display_name: def.display_name,
          default_approval_limit_base: new Prisma.Decimal(def.default_limit),
          max_approval_limit_base: def.max_limit ? new Prisma.Decimal(def.max_limit) : null,
          can_approve_over_budget: def.can_approve_over_budget,
          can_manage_studio: def.can_manage_studio,
          permissions_json: def.permissions as Prisma.InputJsonValue,
        },
      });
      byRole.set(def.role, created);
    }
  }

  return DEFAULT_ROLE_POLICIES.map((d) => byRole.get(d.role)!);
}

export async function listRolePolicies(basePrisma: BasePrismaClient): Promise<RolePolicyDto[]> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const policies = await ensureDefaultRolePoliciesInTx(tx, ctx.companyId);
    const counts = await tx.companyMember.groupBy({
      by: ['role'],
      where: { company_id: ctx.companyId, is_active: true },
      _count: { _all: true },
    });
    const countMap = new Map(counts.map((c) => [c.role, c._count._all]));
    return policies.map((p) => serializeRolePolicy(p, countMap.get(p.role) ?? 0));
  });
}

export async function updateRolePolicy(
  basePrisma: BasePrismaClient,
  role: CompanyRole,
  input: {
    display_name?: string;
    default_approval_limit_base?: string;
    max_approval_limit_base?: string | null;
    can_approve_over_budget?: boolean;
    can_manage_studio?: boolean;
    permissions_json?: Record<string, unknown>;
  },
): Promise<RolePolicyDto> {
  const ctx = requireStudioAdmin();

  return runWithTenantDb(basePrisma, async (tx) => {
    await ensureDefaultRolePoliciesInTx(tx, ctx.companyId);
    const existing = await tx.rolePolicy.findFirst({
      where: { company_id: ctx.companyId, role },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', `Role policy '${role}' not found`);
    }

    const defaultLimit =
      input.default_approval_limit_base !== undefined
        ? toDecimal(input.default_approval_limit_base).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
        : existing.default_approval_limit_base;
    const maxLimit =
      input.max_approval_limit_base === null
        ? null
        : input.max_approval_limit_base !== undefined
          ? toDecimal(input.max_approval_limit_base).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
          : existing.max_approval_limit_base;

    if (maxLimit && maxLimit.lt(defaultLimit)) {
      throw new AppError(
        'VALIDATION_ERROR',
        'max_approval_limit_base cannot be less than default_approval_limit_base',
      );
    }

    const updated = await tx.rolePolicy.update({
      where: { id: existing.id },
      data: {
        ...(input.display_name !== undefined ? { display_name: input.display_name.trim() } : {}),
        default_approval_limit_base: defaultLimit,
        max_approval_limit_base: maxLimit,
        ...(input.can_approve_over_budget !== undefined
          ? { can_approve_over_budget: input.can_approve_over_budget }
          : {}),
        ...(input.can_manage_studio !== undefined
          ? { can_manage_studio: input.can_manage_studio }
          : {}),
        ...(input.permissions_json !== undefined
          ? { permissions_json: input.permissions_json as Prisma.InputJsonValue }
          : {}),
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'RolePolicy',
      entityId: updated.id,
      action: 'role_policy.update',
      beforeJson: {
        role: existing.role,
        default_approval_limit_base: formatMoney(existing.default_approval_limit_base),
      },
      afterJson: {
        role: updated.role,
        default_approval_limit_base: formatMoney(updated.default_approval_limit_base),
      },
      ipAddress: ctx.ipAddress,
    });

    const memberCount = await tx.companyMember.count({
      where: { company_id: ctx.companyId, role, is_active: true },
    });

    return serializeRolePolicy(updated, memberCount);
  });
}

// ==========================================
// 4. Branding & Logo R2 Presign
// ==========================================

export async function presignCompanyLogo(
  basePrisma: BasePrismaClient,
  input: { file_name: string; mime_type: string; size_bytes?: number },
): Promise<PresignAttachmentResult> {
  const ctx = requireStudioAdmin();
  return createPresignedAttachment(basePrisma, {
    entity_type: 'CompanyBranding',
    entity_id: ctx.companyId,
    doc_type: 'LOGO',
    file_name: input.file_name,
    mime_type: input.mime_type,
    size_bytes: input.size_bytes,
    mark_uploaded: false,
  });
}

// ==========================================
// 5. Isolated Company 2 Provisioning Template
// ==========================================

const DEFAULT_COMPANY_DEPARTMENTS = [
  { code: 'FIN', name: 'Finance' },
  { code: 'HR', name: 'HR' },
  { code: 'IT', name: 'IT' },
  { code: 'OPS', name: 'Operations' },
] as const;

const DEFAULT_NUMBERING_SEQUENCES = [
  { entity_type: 'PAYMENT_REQUEST', prefix: 'REQ', padding: 4 },
  { entity_type: 'COMMITMENT', prefix: 'COM', padding: 4 },
  { entity_type: 'PAYMENT', prefix: 'PAY', padding: 4 },
  { entity_type: 'IT_TICKET', prefix: 'IT', padding: 4 },
  { entity_type: 'PROJECT', prefix: 'PRJ', padding: 4 },
] as const;

export async function provisionIsolatedCompany(
  basePrisma: BasePrismaClient,
  input: {
    name: string;
    legal_name: string;
    accent_color?: string;
    fiscal_year_start_month?: number;
    khr_rate_to_base?: string;
    departments?: Array<{ code: string; name: string }>;
    owner_email?: string;
    owner_name?: string;
    owner_password?: string;
  },
): Promise<{
  company: CompanyDto;
  departments: DepartmentDto[];
  currencies: CurrencyDto[];
  numbering_sequences: NumberingSequenceDto[];
  role_policies: RolePolicyDto[];
  owner_membership: MembershipDto;
}> {
  const ctx = requireStudioAdmin();

  const existingCompany = await basePrisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "companies" WHERE legal_name = ${input.legal_name.trim()} LIMIT 1
  `;
  if (existingCompany.length > 0) {
    throw new AppError(
      'CONFLICT',
      `A company with legal_name '${input.legal_name.trim()}' already exists`,
    );
  }

  let ownerUserId = ctx.userId;
  if (input.owner_email) {
    const normalizedEmail = input.owner_email.trim().toLowerCase();
    const existingUser = await basePrisma.user.findUnique({
      where: { email: normalizedEmail },
    });
    if (existingUser) {
      ownerUserId = existingUser.id;
    } else {
      const pwHash = await hashPassword(input.owner_password ?? 'SepakamJL2026!');
      const createdUser = await basePrisma.user.create({
        data: {
          email: normalizedEmail,
          name: input.owner_name?.trim() || `${input.name.trim()} Manager`,
          password_hash: pwHash,
          totp_enabled: false,
          preferred_locale: 'km',
        },
      });
      ownerUserId = createdUser.id;
    }
  }

  const newCompanyId = randomUUID();
  const khrRate = toDecimal(input.khr_rate_to_base ?? '4065.000000').toDecimalPlaces(
    6,
    Prisma.Decimal.ROUND_HALF_UP,
  );
  const deptInputs =
    input.departments && input.departments.length > 0
      ? input.departments
      : DEFAULT_COMPANY_DEPARTMENTS;

  return runWithTenantDb(
    basePrisma,
    async (tx) => {
      const company = await tx.company.create({
        data: {
          id: newCompanyId,
          name: input.name.trim(),
          legal_name: input.legal_name.trim(),
          accent_color: input.accent_color ?? '#1E293B',
          fiscal_year_start_month: input.fiscal_year_start_month ?? 1,
        },
      });

      const departments: DepartmentDto[] = [];
      for (const d of deptInputs) {
        const createdDept = await tx.department.create({
          data: {
            company_id: newCompanyId,
            code: d.code.trim().toUpperCase(),
            name: d.name.trim(),
            status: 'ACTIVE',
          },
        });
        departments.push({
          id: createdDept.id,
          company_id: createdDept.company_id,
          code: createdDept.code,
          name: createdDept.name,
          head_user_id: createdDept.head_user_id,
          status: createdDept.status,
          created_at: createdDept.created_at.toISOString(),
          updated_at: createdDept.updated_at.toISOString(),
        });
      }

      const usd = await tx.currency.create({
        data: {
          company_id: newCompanyId,
          code: 'USD',
          name: 'US Dollar',
          symbol: '$',
          decimal_places: 2,
          is_base: true,
          is_active: true,
          rate_to_base: new Prisma.Decimal('1.000000'),
        },
      });
      await tx.exchangeRateHistory.create({
        data: {
          company_id: newCompanyId,
          currency_id: usd.id,
          currency_code: 'USD',
          base_currency_code: 'USD',
          rate_to_base: new Prisma.Decimal('1.000000'),
          source: 'PROVISION_TEMPLATE',
          recorded_by_user_id: ctx.userId,
          note: 'Initial base currency provisioned for isolated company',
        },
      });

      const khr = await tx.currency.create({
        data: {
          company_id: newCompanyId,
          code: 'KHR',
          name: 'Khmer Riel',
          symbol: '៛',
          decimal_places: 0,
          is_base: false,
          is_active: true,
          rate_to_base: khrRate,
        },
      });
      await tx.exchangeRateHistory.create({
        data: {
          company_id: newCompanyId,
          currency_id: khr.id,
          currency_code: 'KHR',
          base_currency_code: 'USD',
          rate_to_base: khrRate,
          source: 'PROVISION_TEMPLATE',
          recorded_by_user_id: ctx.userId,
          note: 'Initial KHR currency provisioned for isolated company',
        },
      });

      const currencies: CurrencyDto[] = [usd, khr].map((c) => ({
        id: c.id,
        company_id: c.company_id,
        code: c.code,
        name: c.name,
        symbol: c.symbol,
        decimal_places: c.decimal_places,
        is_base: c.is_base,
        is_active: c.is_active,
        rate_to_base: formatRate(c.rate_to_base),
        created_at: c.created_at.toISOString(),
        updated_at: c.updated_at.toISOString(),
      }));

      const rolePoliciesRaw = await ensureDefaultRolePoliciesInTx(tx, newCompanyId);
      const role_policies = rolePoliciesRaw.map((rp) => serializeRolePolicy(rp));

      const numbering_sequences: NumberingSequenceDto[] = [];
      for (const seq of DEFAULT_NUMBERING_SEQUENCES) {
        const createdSeq = await tx.numberingSequence.create({
          data: {
            company_id: newCompanyId,
            entity_type: seq.entity_type,
            prefix: seq.prefix,
            include_year: true,
            current_seq: 0,
            padding: seq.padding,
          },
        });
        numbering_sequences.push(serializeSequence(createdSeq));
      }

      const ownerMembershipRow = await tx.companyMember.create({
        data: {
          company_id: newCompanyId,
          user_id: ownerUserId,
          department_id: departments[0]?.id ?? null,
          role: 'COMPANY_OWNER',
          approval_limit_base: new Prisma.Decimal('500000.0000'),
          is_active: true,
        },
      });

      // Also keep provisioning DEVELOPER_ADMIN connected if different user
      if (ownerUserId !== ctx.userId && ctx.role === 'DEVELOPER_ADMIN') {
        await tx.companyMember.create({
          data: {
            company_id: newCompanyId,
            user_id: ctx.userId,
            department_id: departments.find((d) => d.code === 'IT')?.id ?? departments[0]?.id ?? null,
            role: 'DEVELOPER_ADMIN',
            approval_limit_base: new Prisma.Decimal('1000000.0000'),
            is_active: true,
          },
        });
      }

      await recordAuditLog(tx, {
        companyId: newCompanyId,
        actorUserId: ctx.userId,
        entityType: 'Company',
        entityId: company.id,
        action: 'company.provision_isolated',
        afterJson: {
          name: company.name,
          legal_name: company.legal_name,
          departments: departments.map((d) => d.code),
          currencies: currencies.map((c) => c.code),
        },
        ipAddress: ctx.ipAddress,
      });

      return {
        company: {
          id: company.id,
          name: company.name,
          legal_name: company.legal_name,
          logo_url: company.logo_url,
          accent_color: company.accent_color,
          fiscal_year_start_month: company.fiscal_year_start_month,
          created_at: company.created_at.toISOString(),
          updated_at: company.updated_at.toISOString(),
        },
        departments,
        currencies,
        numbering_sequences,
        role_policies,
        owner_membership: {
          id: ownerMembershipRow.id,
          company_id: ownerMembershipRow.company_id,
          user_id: ownerMembershipRow.user_id,
          department_id: ownerMembershipRow.department_id,
          role: ownerMembershipRow.role,
          approval_limit_base: formatMoney(ownerMembershipRow.approval_limit_base),
          is_active: ownerMembershipRow.is_active,
        },
      };
    },
    newCompanyId,
  );
}
