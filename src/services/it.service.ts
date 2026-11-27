import {
  BillingCycle,
  DomainSslStatus,
  HardwareAssetStatus,
  ItRequestKind,
  ItTicketPriority,
  ItTicketStatus,
  Prisma,
  SaasSubscriptionStatus,
} from '../generated/prisma/client.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import {
  formatMoney,
  formatRate,
  resolveCurrencySnapshot,
  toDecimal,
} from '../lib/money.js';
import {
  buildPaginationMeta,
  type ListQueryInput,
  type PaginatedResult,
} from '../lib/pagination.js';
import { allocateNextSequence } from './admin-studio.service.js';
import { recordAuditLog } from './audit.service.js';
import { validateCustomFieldsForEntity } from './custom-fields.service.js';
import { resolveDepartmentFilter } from './hr-employee.service.js';

// ==========================================
// 1. SaaS Subscriptions
// ==========================================

export interface SaasSubscriptionDto {
  id: string;
  company_id: string;
  department_id: string | null;
  name: string;
  vendor: string;
  billing_cycle: BillingCycle;
  seat_count: number;
  cost: string;
  currency_code: string;
  exchange_rate_to_base: string;
  base_currency_code: string;
  base_cost: string;
  renewal_date: string;
  auto_renew: boolean;
  status: SaasSubscriptionStatus;
  notes: string | null;
  custom_fields: Prisma.JsonValue;
  created_by_user_id: string | null;
  created_at: string;
  updated_at: string;
}

function serializeSaasSubscription(row: {
  id: string;
  company_id: string;
  department_id: string | null;
  name: string;
  vendor: string;
  billing_cycle: BillingCycle;
  seat_count: number;
  cost: Prisma.Decimal;
  currency_code: string;
  exchange_rate_to_base: Prisma.Decimal;
  base_currency_code: string;
  base_cost: Prisma.Decimal;
  renewal_date: Date;
  auto_renew: boolean;
  status: SaasSubscriptionStatus;
  notes: string | null;
  custom_fields: Prisma.JsonValue;
  created_by_user_id: string | null;
  created_at: Date;
  updated_at: Date;
}): SaasSubscriptionDto {
  return {
    id: row.id,
    company_id: row.company_id,
    department_id: row.department_id,
    name: row.name,
    vendor: row.vendor,
    billing_cycle: row.billing_cycle,
    seat_count: row.seat_count,
    cost: formatMoney(row.cost),
    currency_code: row.currency_code,
    exchange_rate_to_base: formatRate(row.exchange_rate_to_base),
    base_currency_code: row.base_currency_code,
    base_cost: formatMoney(row.base_cost),
    renewal_date: row.renewal_date.toISOString(),
    auto_renew: row.auto_renew,
    status: row.status,
    notes: row.notes,
    custom_fields: row.custom_fields,
    created_by_user_id: row.created_by_user_id,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

const SAAS_SORT_FIELDS = new Set(['renewal_date', 'vendor', 'name', 'cost', 'status', 'created_at']);

export async function listSaasSubscriptions(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<SaasSubscriptionDto>> {
  const ctx = requireTenantContext();
  const sortBy = SAAS_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'renewal_date';
  const sortDir = query.sortDir === 'desc' ? 'desc' : 'asc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const deptId = await resolveDepartmentFilter(tx, ctx.companyId, query.dept);
    const baseWhere: Prisma.SaasSubscriptionWhereInput = {
      company_id: ctx.companyId,
      ...(deptId ? { department_id: deptId } : {}),
      ...(query.currency ? { currency_code: query.currency.toUpperCase() } : {}),
      ...(query.q
        ? {
            OR: [
              { name: { contains: query.q, mode: 'insensitive' } },
              { vendor: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const statusParam = (
      query.status ?? (query.tab && query.tab !== 'all' ? query.tab : undefined)
    )?.toUpperCase();
    const valid = new Set<SaasSubscriptionStatus>(['ACTIVE', 'PAUSED', 'CANCELLED', 'EXPIRED']);
    const statusFilter =
      statusParam && valid.has(statusParam as SaasSubscriptionStatus)
        ? (statusParam as SaasSubscriptionStatus)
        : undefined;

    const filteredWhere: Prisma.SaasSubscriptionWhereInput = {
      ...baseWhere,
      ...(statusFilter ? { status: statusFilter } : {}),
    };

    const [total, rows, activeCount, pausedCount, expiredCount, cancelledCount, activeSum] =
      await Promise.all([
        tx.saasSubscription.count({ where: filteredWhere }),
        tx.saasSubscription.findMany({
          where: filteredWhere,
          orderBy: { [sortBy]: sortDir },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        tx.saasSubscription.count({ where: { ...baseWhere, status: 'ACTIVE' } }),
        tx.saasSubscription.count({ where: { ...baseWhere, status: 'PAUSED' } }),
        tx.saasSubscription.count({ where: { ...baseWhere, status: 'EXPIRED' } }),
        tx.saasSubscription.count({ where: { ...baseWhere, status: 'CANCELLED' } }),
        tx.saasSubscription.aggregate({
          where: { ...baseWhere, status: 'ACTIVE' },
          _sum: { base_cost: true },
        }),
      ]);

    const allCount = activeCount + pausedCount + expiredCount + cancelledCount;

    return {
      data: rows.map(serializeSaasSubscription),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: allCount,
          ACTIVE: activeCount,
          PAUSED: pausedCount,
          EXPIRED: expiredCount,
          CANCELLED: cancelledCount,
        },
        aggregates: {
          activeBaseSpend: formatMoney(activeSum._sum.base_cost ?? new Prisma.Decimal(0)),
        },
      }),
    };
  });
}

export async function createSaasSubscription(
  basePrisma: BasePrismaClient,
  input: {
    department_id?: string | null;
    name?: string;
    vendor: string;
    billing_cycle?: BillingCycle;
    seat_count?: number;
    cost: string;
    currency_code?: string;
    renewal_date: string;
    auto_renew?: boolean;
    status?: SaasSubscriptionStatus;
    notes?: string | null;
    custom_fields?: Record<string, unknown>;
  },
): Promise<SaasSubscriptionDto> {
  const ctx = requireTenantContext();
  const cost = toDecimal(input.cost).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);

  return runWithTenantDb(basePrisma, async (tx) => {
    const validatedCustomFields = await validateCustomFieldsForEntity(
      tx,
      ctx.companyId,
      'SAAS_SUBSCRIPTION',
      input.custom_fields,
    );

    const baseCurr = await tx.currency.findFirst({
      where: { company_id: ctx.companyId, is_base: true },
    });
    const currCode = (input.currency_code ?? baseCurr?.code ?? 'USD').toUpperCase();
    const snapshot = await resolveCurrencySnapshot(tx, ctx.companyId, currCode, cost);

    let deptId = input.department_id ?? null;
    if (!deptId) {
      const itDept = await tx.department.findFirst({
        where: { company_id: ctx.companyId, code: 'IT' },
        select: { id: true },
      });
      deptId = itDept?.id ?? null;
    }

    const created = await tx.saasSubscription.create({
      data: {
        company_id: ctx.companyId,
        department_id: deptId,
        name: (input.name ?? input.vendor).trim(),
        vendor: input.vendor.trim(),
        billing_cycle: input.billing_cycle ?? 'MONTHLY',
        seat_count: input.seat_count ?? 1,
        cost,
        currency_code: snapshot.currencyCode,
        exchange_rate_to_base: snapshot.exchangeRateToBase,
        base_currency_code: snapshot.baseCurrencyCode,
        base_cost: snapshot.baseAmount,
        renewal_date: new Date(input.renewal_date),
        auto_renew: input.auto_renew ?? true,
        status: input.status ?? 'ACTIVE',
        notes: input.notes ?? null,
        custom_fields: validatedCustomFields as Prisma.InputJsonValue,
        created_by_user_id: ctx.userId,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'SaasSubscription',
      entityId: created.id,
      action: 'saas_subscription.create',
      afterJson: {
        name: created.name,
        vendor: created.vendor,
        cost: formatMoney(created.cost),
        currency_code: created.currency_code,
        renewal_date: created.renewal_date.toISOString(),
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeSaasSubscription(created);
  });
}

export async function updateSaasSubscription(
  basePrisma: BasePrismaClient,
  id: string,
  input: {
    department_id?: string | null;
    name?: string;
    vendor?: string;
    billing_cycle?: BillingCycle;
    seat_count?: number;
    cost?: string;
    currency_code?: string;
    renewal_date?: string;
    auto_renew?: boolean;
    status?: SaasSubscriptionStatus;
    notes?: string | null;
    custom_fields?: Record<string, unknown>;
  },
): Promise<SaasSubscriptionDto> {
  const ctx = requireTenantContext();

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.saasSubscription.findFirst({
      where: { id, company_id: ctx.companyId },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'SaaS subscription not found');
    }

    const validatedCustomFields =
      input.custom_fields !== undefined
        ? await validateCustomFieldsForEntity(
            tx,
            ctx.companyId,
            'SAAS_SUBSCRIPTION',
            input.custom_fields,
          )
        : undefined;

    const newCost =
      input.cost !== undefined
        ? toDecimal(input.cost).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
        : existing.cost;
    const newCurr = (input.currency_code ?? existing.currency_code).toUpperCase();
    const snapshot = await resolveCurrencySnapshot(tx, ctx.companyId, newCurr, newCost);

    const updated = await tx.saasSubscription.update({
      where: { id: existing.id },
      data: {
        ...(input.department_id !== undefined ? { department_id: input.department_id } : {}),
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.vendor !== undefined ? { vendor: input.vendor.trim() } : {}),
        ...(input.billing_cycle !== undefined ? { billing_cycle: input.billing_cycle } : {}),
        ...(input.seat_count !== undefined ? { seat_count: input.seat_count } : {}),
        cost: newCost,
        currency_code: snapshot.currencyCode,
        exchange_rate_to_base: snapshot.exchangeRateToBase,
        base_currency_code: snapshot.baseCurrencyCode,
        base_cost: snapshot.baseAmount,
        ...(input.renewal_date !== undefined ? { renewal_date: new Date(input.renewal_date) } : {}),
        ...(input.auto_renew !== undefined ? { auto_renew: input.auto_renew } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(validatedCustomFields !== undefined
          ? { custom_fields: validatedCustomFields as Prisma.InputJsonValue }
          : {}),
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'SaasSubscription',
      entityId: updated.id,
      action: 'saas_subscription.update',
      beforeJson: { status: existing.status, renewal_date: existing.renewal_date.toISOString() },
      afterJson: { status: updated.status, renewal_date: updated.renewal_date.toISOString() },
      ipAddress: ctx.ipAddress,
    });

    return serializeSaasSubscription(updated);
  });
}

// ==========================================
// 2. Domain & SSL Assets
// ==========================================

export interface DomainSslAssetDto {
  id: string;
  company_id: string;
  department_id: string | null;
  domain_name: string;
  registrar: string;
  ssl_expiry_date: string | null;
  domain_expiry_date: string;
  auto_renew: boolean;
  cost: string;
  currency_code: string;
  exchange_rate_to_base: string;
  base_currency_code: string;
  base_cost: string;
  status: DomainSslStatus;
  notes: string | null;
  custom_fields: Prisma.JsonValue;
  created_by_user_id: string | null;
  created_at: string;
  updated_at: string;
}

function serializeDomainSsl(row: {
  id: string;
  company_id: string;
  department_id: string | null;
  domain_name: string;
  registrar: string;
  ssl_expiry_date: Date | null;
  domain_expiry_date: Date;
  auto_renew: boolean;
  cost: Prisma.Decimal;
  currency_code: string;
  exchange_rate_to_base: Prisma.Decimal;
  base_currency_code: string;
  base_cost: Prisma.Decimal;
  status: DomainSslStatus;
  notes: string | null;
  custom_fields: Prisma.JsonValue;
  created_by_user_id: string | null;
  created_at: Date;
  updated_at: Date;
}): DomainSslAssetDto {
  return {
    id: row.id,
    company_id: row.company_id,
    department_id: row.department_id,
    domain_name: row.domain_name,
    registrar: row.registrar,
    ssl_expiry_date: row.ssl_expiry_date ? row.ssl_expiry_date.toISOString() : null,
    domain_expiry_date: row.domain_expiry_date.toISOString(),
    auto_renew: row.auto_renew,
    cost: formatMoney(row.cost),
    currency_code: row.currency_code,
    exchange_rate_to_base: formatRate(row.exchange_rate_to_base),
    base_currency_code: row.base_currency_code,
    base_cost: formatMoney(row.base_cost),
    status: row.status,
    notes: row.notes,
    custom_fields: row.custom_fields,
    created_by_user_id: row.created_by_user_id,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

const DOMAIN_SORT_FIELDS = new Set([
  'domain_expiry_date',
  'ssl_expiry_date',
  'domain_name',
  'registrar',
  'status',
  'created_at',
]);

export async function listDomainSslAssets(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<DomainSslAssetDto>> {
  const ctx = requireTenantContext();
  const sortBy = DOMAIN_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'domain_expiry_date';
  const sortDir = query.sortDir === 'desc' ? 'desc' : 'asc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const deptId = await resolveDepartmentFilter(tx, ctx.companyId, query.dept);
    const baseWhere: Prisma.DomainSslAssetWhereInput = {
      company_id: ctx.companyId,
      ...(deptId ? { department_id: deptId } : {}),
      ...(query.q
        ? {
            OR: [
              { domain_name: { contains: query.q, mode: 'insensitive' } },
              { registrar: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const statusParam = (
      query.status ?? (query.tab && query.tab !== 'all' ? query.tab : undefined)
    )?.toUpperCase();
    const valid = new Set<DomainSslStatus>([
      'ACTIVE',
      'EXPIRING_SOON',
      'EXPIRED',
      'TRANSFERRED',
      'CANCELLED',
    ]);
    const statusFilter =
      statusParam && valid.has(statusParam as DomainSslStatus)
        ? (statusParam as DomainSslStatus)
        : undefined;

    const filteredWhere: Prisma.DomainSslAssetWhereInput = {
      ...baseWhere,
      ...(statusFilter ? { status: statusFilter } : {}),
    };

    const [total, rows, activeCount, expiringCount, expiredCount] = await Promise.all([
      tx.domainSslAsset.count({ where: filteredWhere }),
      tx.domainSslAsset.findMany({
        where: filteredWhere,
        orderBy: { [sortBy]: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.domainSslAsset.count({ where: { ...baseWhere, status: 'ACTIVE' } }),
      tx.domainSslAsset.count({ where: { ...baseWhere, status: 'EXPIRING_SOON' } }),
      tx.domainSslAsset.count({ where: { ...baseWhere, status: 'EXPIRED' } }),
    ]);

    const allCount = await tx.domainSslAsset.count({ where: baseWhere });

    return {
      data: rows.map(serializeDomainSsl),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: allCount,
          ACTIVE: activeCount,
          EXPIRING_SOON: expiringCount,
          EXPIRED: expiredCount,
        },
        aggregates: { totalDomains: allCount },
      }),
    };
  });
}

export async function createDomainSslAsset(
  basePrisma: BasePrismaClient,
  input: {
    department_id?: string | null;
    domain_name: string;
    registrar: string;
    ssl_expiry_date?: string | null;
    domain_expiry_date: string;
    auto_renew?: boolean;
    cost?: string;
    currency_code?: string;
    status?: DomainSslStatus;
    notes?: string | null;
    custom_fields?: Record<string, unknown>;
  },
): Promise<DomainSslAssetDto> {
  const ctx = requireTenantContext();
  const domainName = input.domain_name.trim().toLowerCase();
  const cost = toDecimal(input.cost ?? '0').toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);

  return runWithTenantDb(basePrisma, async (tx) => {
    const dup = await tx.domainSslAsset.findFirst({
      where: { company_id: ctx.companyId, domain_name: domainName },
    });
    if (dup) {
      throw new AppError('CONFLICT', `Domain '${domainName}' already exists`);
    }

    const validatedCustomFields = await validateCustomFieldsForEntity(
      tx,
      ctx.companyId,
      'DOMAIN_SSL_ASSET',
      input.custom_fields,
    );

    const baseCurr = await tx.currency.findFirst({
      where: { company_id: ctx.companyId, is_base: true },
    });
    const currCode = (input.currency_code ?? baseCurr?.code ?? 'USD').toUpperCase();
    const snapshot = await resolveCurrencySnapshot(tx, ctx.companyId, currCode, cost);

    let deptId = input.department_id ?? null;
    if (!deptId) {
      const itDept = await tx.department.findFirst({
        where: { company_id: ctx.companyId, code: 'IT' },
        select: { id: true },
      });
      deptId = itDept?.id ?? null;
    }

    const created = await tx.domainSslAsset.create({
      data: {
        company_id: ctx.companyId,
        department_id: deptId,
        domain_name: domainName,
        registrar: input.registrar.trim(),
        ssl_expiry_date: input.ssl_expiry_date ? new Date(input.ssl_expiry_date) : null,
        domain_expiry_date: new Date(input.domain_expiry_date),
        auto_renew: input.auto_renew ?? true,
        cost,
        currency_code: snapshot.currencyCode,
        exchange_rate_to_base: snapshot.exchangeRateToBase,
        base_currency_code: snapshot.baseCurrencyCode,
        base_cost: snapshot.baseAmount,
        status: input.status ?? 'ACTIVE',
        notes: input.notes ?? null,
        custom_fields: validatedCustomFields as Prisma.InputJsonValue,
        created_by_user_id: ctx.userId,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'DomainSslAsset',
      entityId: created.id,
      action: 'domain_ssl.create',
      afterJson: {
        domain_name: created.domain_name,
        domain_expiry_date: created.domain_expiry_date.toISOString(),
        ssl_expiry_date: created.ssl_expiry_date?.toISOString() ?? null,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeDomainSsl(created);
  });
}

export async function updateDomainSslAsset(
  basePrisma: BasePrismaClient,
  id: string,
  input: {
    department_id?: string | null;
    registrar?: string;
    ssl_expiry_date?: string | null;
    domain_expiry_date?: string;
    auto_renew?: boolean;
    cost?: string;
    currency_code?: string;
    status?: DomainSslStatus;
    notes?: string | null;
    custom_fields?: Record<string, unknown>;
  },
): Promise<DomainSslAssetDto> {
  const ctx = requireTenantContext();

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.domainSslAsset.findFirst({
      where: { id, company_id: ctx.companyId },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Domain/SSL asset not found');
    }

    const validatedCustomFields =
      input.custom_fields !== undefined
        ? await validateCustomFieldsForEntity(
            tx,
            ctx.companyId,
            'DOMAIN_SSL_ASSET',
            input.custom_fields,
          )
        : undefined;

    const newCost =
      input.cost !== undefined
        ? toDecimal(input.cost).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
        : existing.cost;
    const newCurr = (input.currency_code ?? existing.currency_code).toUpperCase();
    const snapshot = await resolveCurrencySnapshot(tx, ctx.companyId, newCurr, newCost);

    const updated = await tx.domainSslAsset.update({
      where: { id: existing.id },
      data: {
        ...(input.department_id !== undefined ? { department_id: input.department_id } : {}),
        ...(input.registrar !== undefined ? { registrar: input.registrar.trim() } : {}),
        ...(input.ssl_expiry_date !== undefined
          ? { ssl_expiry_date: input.ssl_expiry_date ? new Date(input.ssl_expiry_date) : null }
          : {}),
        ...(input.domain_expiry_date !== undefined
          ? { domain_expiry_date: new Date(input.domain_expiry_date) }
          : {}),
        ...(input.auto_renew !== undefined ? { auto_renew: input.auto_renew } : {}),
        cost: newCost,
        currency_code: snapshot.currencyCode,
        exchange_rate_to_base: snapshot.exchangeRateToBase,
        base_currency_code: snapshot.baseCurrencyCode,
        base_cost: snapshot.baseAmount,
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(validatedCustomFields !== undefined
          ? { custom_fields: validatedCustomFields as Prisma.InputJsonValue }
          : {}),
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'DomainSslAsset',
      entityId: updated.id,
      action: 'domain_ssl.update',
      beforeJson: { status: existing.status },
      afterJson: { status: updated.status },
      ipAddress: ctx.ipAddress,
    });

    return serializeDomainSsl(updated);
  });
}

// ==========================================
// 3. Hardware Assets
// ==========================================

export interface HardwareAssetDto {
  id: string;
  company_id: string;
  department_id: string | null;
  asset_tag: string;
  category: string;
  model_name: string;
  serial_number: string | null;
  warranty_expiry: string | null;
  purchase_cost: string | null;
  currency_code: string;
  purchase_commitment_id: string | null;
  assigned_employee_id: string | null;
  assigned_employee_name?: string | null;
  status: HardwareAssetStatus;
  notes: string | null;
  custom_fields: Prisma.JsonValue;
  created_by_user_id: string | null;
  created_at: string;
  updated_at: string;
}

function serializeHardwareAsset(row: {
  id: string;
  company_id: string;
  department_id: string | null;
  asset_tag: string;
  category: string;
  model_name: string;
  serial_number: string | null;
  warranty_expiry: Date | null;
  purchase_cost: Prisma.Decimal | null;
  currency_code: string;
  purchase_commitment_id: string | null;
  assigned_employee_id: string | null;
  assigned_employee?: { name: string } | null;
  status: HardwareAssetStatus;
  notes: string | null;
  custom_fields: Prisma.JsonValue;
  created_by_user_id: string | null;
  created_at: Date;
  updated_at: Date;
}): HardwareAssetDto {
  return {
    id: row.id,
    company_id: row.company_id,
    department_id: row.department_id,
    asset_tag: row.asset_tag,
    category: row.category,
    model_name: row.model_name,
    serial_number: row.serial_number,
    warranty_expiry: row.warranty_expiry ? row.warranty_expiry.toISOString() : null,
    purchase_cost: row.purchase_cost ? formatMoney(row.purchase_cost) : null,
    currency_code: row.currency_code,
    purchase_commitment_id: row.purchase_commitment_id,
    assigned_employee_id: row.assigned_employee_id,
    ...(row.assigned_employee !== undefined
      ? { assigned_employee_name: row.assigned_employee?.name ?? null }
      : {}),
    status: row.status,
    notes: row.notes,
    custom_fields: row.custom_fields,
    created_by_user_id: row.created_by_user_id,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

const HARDWARE_SORT_FIELDS = new Set([
  'asset_tag',
  'category',
  'model_name',
  'warranty_expiry',
  'status',
  'created_at',
]);

export async function listHardwareAssets(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<HardwareAssetDto>> {
  const ctx = requireTenantContext();
  const sortBy = HARDWARE_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'created_at';
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const deptId = await resolveDepartmentFilter(tx, ctx.companyId, query.dept);
    const baseWhere: Prisma.HardwareAssetWhereInput = {
      company_id: ctx.companyId,
      ...(deptId ? { department_id: deptId } : {}),
      ...(query.q
        ? {
            OR: [
              { asset_tag: { contains: query.q, mode: 'insensitive' } },
              { model_name: { contains: query.q, mode: 'insensitive' } },
              { serial_number: { contains: query.q, mode: 'insensitive' } },
              { category: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const statusParam = (
      query.status ?? (query.tab && query.tab !== 'all' ? query.tab : undefined)
    )?.toUpperCase();
    const valid = new Set<HardwareAssetStatus>([
      'IN_STOCK',
      'ASSIGNED',
      'MAINTENANCE',
      'RETIRED',
      'LOST',
    ]);
    const statusFilter =
      statusParam && valid.has(statusParam as HardwareAssetStatus)
        ? (statusParam as HardwareAssetStatus)
        : undefined;

    const filteredWhere: Prisma.HardwareAssetWhereInput = {
      ...baseWhere,
      ...(statusFilter ? { status: statusFilter } : {}),
    };

    const [total, rows, inStockCount, assignedCount, maintenanceCount, retiredCount, allCount] =
      await Promise.all([
        tx.hardwareAsset.count({ where: filteredWhere }),
        tx.hardwareAsset.findMany({
          where: filteredWhere,
          include: { assigned_employee: { select: { name: true } } },
          orderBy: { [sortBy]: sortDir },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        tx.hardwareAsset.count({ where: { ...baseWhere, status: 'IN_STOCK' } }),
        tx.hardwareAsset.count({ where: { ...baseWhere, status: 'ASSIGNED' } }),
        tx.hardwareAsset.count({ where: { ...baseWhere, status: 'MAINTENANCE' } }),
        tx.hardwareAsset.count({ where: { ...baseWhere, status: 'RETIRED' } }),
        tx.hardwareAsset.count({ where: baseWhere }),
      ]);

    return {
      data: rows.map(serializeHardwareAsset),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: allCount,
          IN_STOCK: inStockCount,
          ASSIGNED: assignedCount,
          MAINTENANCE: maintenanceCount,
          RETIRED: retiredCount,
        },
        aggregates: { totalAssets: allCount, assignedAssets: assignedCount },
      }),
    };
  });
}

export async function createHardwareAsset(
  basePrisma: BasePrismaClient,
  input: {
    department_id?: string | null;
    asset_tag: string;
    category: string;
    model_name: string;
    serial_number?: string | null;
    warranty_expiry?: string | null;
    purchase_cost?: string | null;
    currency_code?: string;
    purchase_commitment_id?: string | null;
    assigned_employee_id?: string | null;
    status?: HardwareAssetStatus;
    notes?: string | null;
    custom_fields?: Record<string, unknown>;
  },
): Promise<HardwareAssetDto> {
  const ctx = requireTenantContext();
  const assetTag = input.asset_tag.trim().toUpperCase();

  return runWithTenantDb(basePrisma, async (tx) => {
    const dup = await tx.hardwareAsset.findFirst({
      where: { company_id: ctx.companyId, asset_tag: assetTag },
    });
    if (dup) {
      throw new AppError('CONFLICT', `Hardware asset tag '${assetTag}' already exists`);
    }

    if (input.purchase_commitment_id) {
      const commitment = await tx.commitment.findFirst({
        where: { id: input.purchase_commitment_id, company_id: ctx.companyId },
      });
      if (!commitment) {
        throw new AppError('NOT_FOUND', 'Purchase commitment not found');
      }
    }

    if (input.assigned_employee_id) {
      const employee = await tx.employee.findFirst({
        where: { id: input.assigned_employee_id, company_id: ctx.companyId },
      });
      if (!employee) {
        throw new AppError('NOT_FOUND', 'Assigned employee not found');
      }
    }

    const validatedCustomFields = await validateCustomFieldsForEntity(
      tx,
      ctx.companyId,
      'HARDWARE_ASSET',
      input.custom_fields,
    );

    const status = input.status ?? (input.assigned_employee_id ? 'ASSIGNED' : 'IN_STOCK');

    const created = await tx.hardwareAsset.create({
      data: {
        company_id: ctx.companyId,
        department_id: input.department_id ?? null,
        asset_tag: assetTag,
        category: input.category.trim().toUpperCase(),
        model_name: input.model_name.trim(),
        serial_number: input.serial_number ?? null,
        warranty_expiry: input.warranty_expiry ? new Date(input.warranty_expiry) : null,
        purchase_cost: input.purchase_cost
          ? toDecimal(input.purchase_cost).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
          : null,
        currency_code: (input.currency_code ?? 'USD').toUpperCase(),
        purchase_commitment_id: input.purchase_commitment_id ?? null,
        assigned_employee_id: input.assigned_employee_id ?? null,
        status,
        notes: input.notes ?? null,
        custom_fields: validatedCustomFields as Prisma.InputJsonValue,
        created_by_user_id: ctx.userId,
      },
      include: { assigned_employee: { select: { name: true } } },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'HardwareAsset',
      entityId: created.id,
      action: 'hardware_asset.create',
      afterJson: {
        asset_tag: created.asset_tag,
        category: created.category,
        model_name: created.model_name,
        assigned_employee_id: created.assigned_employee_id,
        status: created.status,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeHardwareAsset(created);
  });
}

export async function updateHardwareAsset(
  basePrisma: BasePrismaClient,
  id: string,
  input: {
    department_id?: string | null;
    category?: string;
    model_name?: string;
    serial_number?: string | null;
    warranty_expiry?: string | null;
    purchase_cost?: string | null;
    currency_code?: string;
    purchase_commitment_id?: string | null;
    assigned_employee_id?: string | null;
    status?: HardwareAssetStatus;
    notes?: string | null;
    custom_fields?: Record<string, unknown>;
  },
): Promise<HardwareAssetDto> {
  const ctx = requireTenantContext();

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.hardwareAsset.findFirst({
      where: { id, company_id: ctx.companyId },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Hardware asset not found');
    }

    if (input.purchase_commitment_id) {
      const commitment = await tx.commitment.findFirst({
        where: { id: input.purchase_commitment_id, company_id: ctx.companyId },
      });
      if (!commitment) throw new AppError('NOT_FOUND', 'Purchase commitment not found');
    }

    if (input.assigned_employee_id) {
      const employee = await tx.employee.findFirst({
        where: { id: input.assigned_employee_id, company_id: ctx.companyId },
      });
      if (!employee) throw new AppError('NOT_FOUND', 'Assigned employee not found');
    }

    const validatedCustomFields =
      input.custom_fields !== undefined
        ? await validateCustomFieldsForEntity(tx, ctx.companyId, 'HARDWARE_ASSET', input.custom_fields)
        : undefined;

    const updated = await tx.hardwareAsset.update({
      where: { id: existing.id },
      data: {
        ...(input.department_id !== undefined ? { department_id: input.department_id } : {}),
        ...(input.category !== undefined ? { category: input.category.trim().toUpperCase() } : {}),
        ...(input.model_name !== undefined ? { model_name: input.model_name.trim() } : {}),
        ...(input.serial_number !== undefined ? { serial_number: input.serial_number } : {}),
        ...(input.warranty_expiry !== undefined
          ? { warranty_expiry: input.warranty_expiry ? new Date(input.warranty_expiry) : null }
          : {}),
        ...(input.purchase_cost !== undefined
          ? {
              purchase_cost: input.purchase_cost
                ? toDecimal(input.purchase_cost).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
                : null,
            }
          : {}),
        ...(input.currency_code !== undefined
          ? { currency_code: input.currency_code.toUpperCase() }
          : {}),
        ...(input.purchase_commitment_id !== undefined
          ? { purchase_commitment_id: input.purchase_commitment_id }
          : {}),
        ...(input.assigned_employee_id !== undefined
          ? { assigned_employee_id: input.assigned_employee_id }
          : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(validatedCustomFields !== undefined
          ? { custom_fields: validatedCustomFields as Prisma.InputJsonValue }
          : {}),
      },
      include: { assigned_employee: { select: { name: true } } },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'HardwareAsset',
      entityId: updated.id,
      action: 'hardware_asset.update',
      beforeJson: { status: existing.status, assigned_employee_id: existing.assigned_employee_id },
      afterJson: { status: updated.status, assigned_employee_id: updated.assigned_employee_id },
      ipAddress: ctx.ipAddress,
    });

    return serializeHardwareAsset(updated);
  });
}

// ==========================================
// 4. IT Ticket Requests & Finance Routing
// ==========================================

export interface ItTicketRequestDto {
  id: string;
  company_id: string;
  ticket_no: string;
  department_id: string | null;
  requester_user_id: string;
  assigned_to_user_id: string | null;
  title: string;
  description: string | null;
  request_kind: ItRequestKind;
  priority: ItTicketPriority;
  estimated_cost: string | null;
  currency_code: string;
  budget_line_id: string | null;
  linked_payment_request_id: string | null;
  status: ItTicketStatus;
  resolved_at: string | null;
  custom_fields: Prisma.JsonValue;
  created_at: string;
  updated_at: string;
}

function serializeItTicket(row: {
  id: string;
  company_id: string;
  ticket_no: string;
  department_id: string | null;
  requester_user_id: string;
  assigned_to_user_id: string | null;
  title: string;
  description: string | null;
  request_kind: ItRequestKind;
  priority: ItTicketPriority;
  estimated_cost: Prisma.Decimal | null;
  currency_code: string;
  budget_line_id: string | null;
  linked_payment_request_id: string | null;
  status: ItTicketStatus;
  resolved_at: Date | null;
  custom_fields: Prisma.JsonValue;
  created_at: Date;
  updated_at: Date;
}): ItTicketRequestDto {
  return {
    id: row.id,
    company_id: row.company_id,
    ticket_no: row.ticket_no,
    department_id: row.department_id,
    requester_user_id: row.requester_user_id,
    assigned_to_user_id: row.assigned_to_user_id,
    title: row.title,
    description: row.description,
    request_kind: row.request_kind,
    priority: row.priority,
    estimated_cost: row.estimated_cost ? formatMoney(row.estimated_cost) : null,
    currency_code: row.currency_code,
    budget_line_id: row.budget_line_id,
    linked_payment_request_id: row.linked_payment_request_id,
    status: row.status,
    resolved_at: row.resolved_at ? row.resolved_at.toISOString() : null,
    custom_fields: row.custom_fields,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

const IT_TICKET_SORT_FIELDS = new Set([
  'ticket_no',
  'title',
  'request_kind',
  'priority',
  'status',
  'created_at',
]);

export async function listItTicketRequests(
  basePrisma: BasePrismaClient,
  query: ListQueryInput & { request_kind?: ItRequestKind },
): Promise<PaginatedResult<ItTicketRequestDto>> {
  const ctx = requireTenantContext();
  const sortBy = IT_TICKET_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'created_at';
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const deptId = await resolveDepartmentFilter(tx, ctx.companyId, query.dept);
    const baseWhere: Prisma.ItTicketRequestWhereInput = {
      company_id: ctx.companyId,
      ...(deptId ? { department_id: deptId } : {}),
      ...(query.request_kind ? { request_kind: query.request_kind } : {}),
      ...(query.q
        ? {
            OR: [
              { ticket_no: { contains: query.q, mode: 'insensitive' } },
              { title: { contains: query.q, mode: 'insensitive' } },
              { description: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const statusParam = (
      query.status ?? (query.tab && query.tab !== 'all' ? query.tab : undefined)
    )?.toUpperCase();
    const valid = new Set<ItTicketStatus>([
      'OPEN',
      'IN_PROGRESS',
      'PENDING_FINANCE',
      'RESOLVED',
      'CLOSED',
      'CANCELLED',
    ]);
    const statusFilter =
      statusParam && valid.has(statusParam as ItTicketStatus)
        ? (statusParam as ItTicketStatus)
        : undefined;

    const filteredWhere: Prisma.ItTicketRequestWhereInput = {
      ...baseWhere,
      ...(statusFilter ? { status: statusFilter } : {}),
    };

    const [total, rows, openCount, pendingFinanceCount, resolvedCount, allCount] =
      await Promise.all([
        tx.itTicketRequest.count({ where: filteredWhere }),
        tx.itTicketRequest.findMany({
          where: filteredWhere,
          orderBy: { [sortBy]: sortDir },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        tx.itTicketRequest.count({ where: { ...baseWhere, status: 'OPEN' } }),
        tx.itTicketRequest.count({ where: { ...baseWhere, status: 'PENDING_FINANCE' } }),
        tx.itTicketRequest.count({ where: { ...baseWhere, status: 'RESOLVED' } }),
        tx.itTicketRequest.count({ where: baseWhere }),
      ]);

    return {
      data: rows.map(serializeItTicket),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: allCount,
          OPEN: openCount,
          PENDING_FINANCE: pendingFinanceCount,
          RESOLVED: resolvedCount,
        },
        aggregates: { openTickets: openCount, pendingFinanceTickets: pendingFinanceCount },
      }),
    };
  });
}

async function createLinkedPaymentRequestForTicket(
  tx: Prisma.TransactionClient,
  params: {
    companyId: string;
    userId: string;
    ticket: {
      id: string;
      ticket_no: string;
      title: string;
      description: string | null;
      department_id: string | null;
      budget_line_id: string | null;
      estimated_cost: Prisma.Decimal | null;
      currency_code: string;
    };
    overrideDepartmentId?: string;
    overrideBudgetLineId?: string | null;
    overrideCost?: string;
    overrideCurrency?: string;
  },
): Promise<string> {
  const cost = params.overrideCost
    ? toDecimal(params.overrideCost).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
    : params.ticket.estimated_cost;

  if (!cost || cost.lte(0)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'A positive estimated_cost is required to route an IT purchase ticket to Finance',
    );
  }

  let deptId = params.overrideDepartmentId ?? params.ticket.department_id;
  if (!deptId) {
    const itDept = await tx.department.findFirst({
      where: { company_id: params.companyId, code: 'IT' },
      select: { id: true },
    });
    const fallbackDept =
      itDept ??
      (await tx.department.findFirst({
        where: { company_id: params.companyId },
        select: { id: true },
      }));
    deptId = fallbackDept?.id ?? null;
  }
  if (!deptId) {
    throw new AppError('NOT_FOUND', 'Department not found for PaymentRequest creation');
  }

  const currCode = (params.overrideCurrency ?? params.ticket.currency_code ?? 'USD').toUpperCase();
  const snapshot = await resolveCurrencySnapshot(tx, params.companyId, currCode, cost);

  const reqCount = await tx.paymentRequest.count({ where: { company_id: params.companyId } });
  const requestNo = await allocateNextSequence(
    tx,
    params.companyId,
    'PAYMENT_REQUEST',
    'REQ',
    reqCount,
  );

  const pr = await tx.paymentRequest.create({
    data: {
      company_id: params.companyId,
      request_no: requestNo,
      department_id: deptId,
      budget_line_id:
        params.overrideBudgetLineId !== undefined
          ? params.overrideBudgetLineId
          : params.ticket.budget_line_id,
      requester_user_id: params.userId,
      title: `[${params.ticket.ticket_no}] ${params.ticket.title}`,
      description: params.ticket.description,
      status: 'DRAFT',
      subtotal_amount: cost,
      tax_amount: new Prisma.Decimal('0.0000'),
      total_amount: cost,
      currency_code: snapshot.currencyCode,
      exchange_rate_to_base: snapshot.exchangeRateToBase,
      base_currency_code: snapshot.baseCurrencyCode,
      base_amount: snapshot.baseAmount,
      custom_fields: { it_ticket_id: params.ticket.id, it_ticket_no: params.ticket.ticket_no },
    },
  });

  return pr.id;
}

export async function createItTicketRequest(
  basePrisma: BasePrismaClient,
  input: {
    department_id?: string | null;
    assigned_to_user_id?: string | null;
    title: string;
    description?: string | null;
    request_kind: ItRequestKind;
    priority?: ItTicketPriority;
    estimated_cost?: string | null;
    currency_code?: string;
    budget_line_id?: string | null;
    route_to_finance?: boolean;
    custom_fields?: Record<string, unknown>;
  },
): Promise<ItTicketRequestDto> {
  const ctx = requireTenantContext();

  return runWithTenantDb(basePrisma, async (tx) => {
    const validatedCustomFields = await validateCustomFieldsForEntity(
      tx,
      ctx.companyId,
      'IT_TICKET_REQUEST',
      input.custom_fields,
    );

    let deptId = input.department_id ?? null;
    if (!deptId) {
      const itDept = await tx.department.findFirst({
        where: { company_id: ctx.companyId, code: 'IT' },
        select: { id: true },
      });
      deptId = itDept?.id ?? ctx.departmentId ?? null;
    }

    const existingCount = await tx.itTicketRequest.count({
      where: { company_id: ctx.companyId },
    });
    const ticketNo = await allocateNextSequence(
      tx,
      ctx.companyId,
      'IT_TICKET',
      'IT',
      existingCount,
    );

    const estimatedCost = input.estimated_cost
      ? toDecimal(input.estimated_cost).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
      : null;

    let ticket = await tx.itTicketRequest.create({
      data: {
        company_id: ctx.companyId,
        ticket_no: ticketNo,
        department_id: deptId,
        requester_user_id: ctx.userId,
        assigned_to_user_id: input.assigned_to_user_id ?? null,
        title: input.title.trim(),
        description: input.description ?? null,
        request_kind: input.request_kind,
        priority: input.priority ?? 'MEDIUM',
        estimated_cost: estimatedCost,
        currency_code: (input.currency_code ?? 'USD').toUpperCase(),
        budget_line_id: input.budget_line_id ?? null,
        status: 'OPEN',
        custom_fields: validatedCustomFields as Prisma.InputJsonValue,
      },
    });

    if (input.route_to_finance && input.request_kind === 'PURCHASE') {
      const paymentRequestId = await createLinkedPaymentRequestForTicket(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        ticket,
      });

      ticket = await tx.itTicketRequest.update({
        where: { id: ticket.id },
        data: {
          linked_payment_request_id: paymentRequestId,
          status: 'PENDING_FINANCE',
        },
      });
    }

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'ItTicketRequest',
      entityId: ticket.id,
      action: 'it_ticket.create',
      afterJson: {
        ticket_no: ticket.ticket_no,
        request_kind: ticket.request_kind,
        status: ticket.status,
        linked_payment_request_id: ticket.linked_payment_request_id,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeItTicket(ticket);
  });
}

export async function updateItTicketRequest(
  basePrisma: BasePrismaClient,
  id: string,
  input: {
    assigned_to_user_id?: string | null;
    title?: string;
    description?: string | null;
    priority?: ItTicketPriority;
    estimated_cost?: string | null;
    budget_line_id?: string | null;
    status?: ItTicketStatus;
    custom_fields?: Record<string, unknown>;
  },
): Promise<ItTicketRequestDto> {
  const ctx = requireTenantContext();

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.itTicketRequest.findFirst({
      where: { id, company_id: ctx.companyId },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'IT ticket not found');
    }

    const validatedCustomFields =
      input.custom_fields !== undefined
        ? await validateCustomFieldsForEntity(
            tx,
            ctx.companyId,
            'IT_TICKET_REQUEST',
            input.custom_fields,
          )
        : undefined;

    const nextStatus = input.status ?? existing.status;
    const resolvedAt =
      (nextStatus === 'RESOLVED' || nextStatus === 'CLOSED') && !existing.resolved_at
        ? new Date()
        : existing.resolved_at;

    const updated = await tx.itTicketRequest.update({
      where: { id: existing.id },
      data: {
        ...(input.assigned_to_user_id !== undefined
          ? { assigned_to_user_id: input.assigned_to_user_id }
          : {}),
        ...(input.title !== undefined ? { title: input.title.trim() } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.estimated_cost !== undefined
          ? {
              estimated_cost: input.estimated_cost
                ? toDecimal(input.estimated_cost).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
                : null,
            }
          : {}),
        ...(input.budget_line_id !== undefined ? { budget_line_id: input.budget_line_id } : {}),
        status: nextStatus,
        resolved_at: resolvedAt,
        ...(validatedCustomFields !== undefined
          ? { custom_fields: validatedCustomFields as Prisma.InputJsonValue }
          : {}),
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'ItTicketRequest',
      entityId: updated.id,
      action: 'it_ticket.update',
      beforeJson: { status: existing.status },
      afterJson: { status: updated.status },
      ipAddress: ctx.ipAddress,
    });

    return serializeItTicket(updated);
  });
}

export async function routeItTicketToFinance(
  basePrisma: BasePrismaClient,
  id: string,
  input?: {
    budget_line_id?: string | null;
    department_id?: string;
    estimated_cost?: string;
    currency_code?: string;
  },
): Promise<ItTicketRequestDto> {
  const ctx = requireTenantContext();

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.itTicketRequest.findFirst({
      where: { id, company_id: ctx.companyId },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'IT ticket not found');
    }
    if (existing.request_kind !== 'PURCHASE') {
      throw new AppError(
        'INVALID_TRANSITION',
        'Only PURCHASE IT tickets can be routed to Finance PaymentRequest approval',
      );
    }
    if (existing.linked_payment_request_id) {
      throw new AppError('CONFLICT', 'IT ticket is already linked to a Finance PaymentRequest');
    }

    const paymentRequestId = await createLinkedPaymentRequestForTicket(tx, {
      companyId: ctx.companyId,
      userId: ctx.userId,
      ticket: existing,
      overrideDepartmentId: input?.department_id,
      overrideBudgetLineId: input?.budget_line_id,
      overrideCost: input?.estimated_cost,
      overrideCurrency: input?.currency_code,
    });

    const updated = await tx.itTicketRequest.update({
      where: { id: existing.id },
      data: {
        linked_payment_request_id: paymentRequestId,
        status: 'PENDING_FINANCE',
        ...(input?.budget_line_id !== undefined ? { budget_line_id: input.budget_line_id } : {}),
        ...(input?.estimated_cost
          ? {
              estimated_cost: toDecimal(input.estimated_cost).toDecimalPlaces(
                4,
                Prisma.Decimal.ROUND_HALF_UP,
              ),
            }
          : {}),
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'ItTicketRequest',
      entityId: updated.id,
      action: 'it_ticket.route_to_finance',
      afterJson: {
        linked_payment_request_id: paymentRequestId,
        status: updated.status,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeItTicket(updated);
  });
}

// ==========================================
// 5. In-App Notifications (IT Alerts)
// ==========================================

export interface InAppNotificationDto {
  id: string;
  company_id: string;
  user_id: string | null;
  category: string;
  entity_type: string;
  entity_id: string;
  alert_threshold_days: number | null;
  dedupe_key: string;
  title: string;
  message: string;
  severity: string;
  deep_link: string | null;
  is_read: boolean;
  telegram_sent: boolean;
  created_at: string;
}

export function serializeNotification(row: {
  id: string;
  company_id: string;
  user_id: string | null;
  category: string;
  entity_type: string;
  entity_id: string;
  alert_threshold_days: number | null;
  dedupe_key: string;
  title: string;
  message: string;
  severity: string;
  deep_link: string | null;
  is_read: boolean;
  telegram_sent: boolean;
  created_at: Date;
}): InAppNotificationDto {
  return {
    id: row.id,
    company_id: row.company_id,
    user_id: row.user_id,
    category: row.category,
    entity_type: row.entity_type,
    entity_id: row.entity_id,
    alert_threshold_days: row.alert_threshold_days,
    dedupe_key: row.dedupe_key,
    title: row.title,
    message: row.message,
    severity: row.severity,
    deep_link: row.deep_link,
    is_read: row.is_read,
    telegram_sent: row.telegram_sent,
    created_at: row.created_at.toISOString(),
  };
}

export async function listInAppNotifications(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<InAppNotificationDto>> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const baseWhere: Prisma.InAppNotificationWhereInput = {
      company_id: ctx.companyId,
      ...(query.q
        ? {
            OR: [
              { title: { contains: query.q, mode: 'insensitive' } },
              { message: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const tabLower = (query.status ?? query.tab)?.toLowerCase();
    const readFilter = tabLower === 'unread' ? false : tabLower === 'read' ? true : undefined;

    const filteredWhere: Prisma.InAppNotificationWhereInput = {
      ...baseWhere,
      ...(readFilter !== undefined ? { is_read: readFilter } : {}),
    };

    const [total, rows, unreadCount, readCount] = await Promise.all([
      tx.inAppNotification.count({ where: filteredWhere }),
      tx.inAppNotification.findMany({
        where: filteredWhere,
        orderBy: { created_at: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.inAppNotification.count({ where: { ...baseWhere, is_read: false } }),
      tx.inAppNotification.count({ where: { ...baseWhere, is_read: true } }),
    ]);

    return {
      data: rows.map(serializeNotification),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: unreadCount + readCount,
          unread: unreadCount,
          read: readCount,
        },
        aggregates: { unreadCount },
      }),
    };
  });
}

export async function markNotificationRead(
  basePrisma: BasePrismaClient,
  id: string,
): Promise<InAppNotificationDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.inAppNotification.findFirst({
      where: { id, company_id: ctx.companyId },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Notification not found');
    }

    const updated = await tx.inAppNotification.update({
      where: { id: existing.id },
      data: { is_read: true },
    });

    return serializeNotification(updated);
  });
}
