import { env } from '../config/env.js';
import { Prisma } from '../generated/prisma/client.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import { formatRate, toDecimal } from '../lib/money.js';
import {
  buildPaginationMeta,
  type ListQueryInput,
  type PaginatedResult,
} from '../lib/pagination.js';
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

export interface ExchangeRateHistoryDto {
  id: string;
  company_id: string;
  currency_id: string | null;
  currency_code: string;
  base_currency_code: string;
  rate_to_base: string;
  source: string;
  effective_at: string;
  recorded_by_user_id: string | null;
  note: string | null;
  created_at: string;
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

function serializeHistory(row: {
  id: string;
  company_id: string;
  currency_id: string | null;
  currency_code: string;
  base_currency_code: string;
  rate_to_base: Prisma.Decimal;
  source: string;
  effective_at: Date;
  recorded_by_user_id: string | null;
  note: string | null;
  created_at: Date;
}): ExchangeRateHistoryDto {
  return {
    id: row.id,
    company_id: row.company_id,
    currency_id: row.currency_id,
    currency_code: row.currency_code,
    base_currency_code: row.base_currency_code,
    rate_to_base: row.rate_to_base.toFixed(6),
    source: row.source,
    effective_at: row.effective_at.toISOString(),
    recorded_by_user_id: row.recorded_by_user_id,
    note: row.note,
    created_at: row.created_at.toISOString(),
  };
}

function assertCurrencyAdminRole(role: string): void {
  if (role !== 'DEVELOPER_ADMIN' && role !== 'COMPANY_OWNER' && role !== 'FINANCE_OFFICER') {
    throw new AppError('FORBIDDEN', 'Insufficient permissions to manage currencies');
  }
}

const CURRENCY_SORT_FIELDS = new Set(['code', 'name', 'is_base', 'created_at', 'rate_to_base']);

export async function listCurrencies(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<CurrencyDto>> {
  const ctx = requireTenantContext();
  const sortBy = CURRENCY_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'code';
  const sortDir = query.sortDir === 'desc' ? 'desc' : 'asc';
  const tabLower = query.tab?.toLowerCase();
  const statusLower = query.status?.toLowerCase();

  return runWithTenantDb(basePrisma, async (tx) => {
    const baseWhere: Prisma.CurrencyWhereInput = {
      company_id: ctx.companyId,
      ...(query.currency ? { code: query.currency.toUpperCase() } : {}),
      ...(query.q
        ? {
            OR: [
              { code: { contains: query.q, mode: 'insensitive' } },
              { name: { contains: query.q, mode: 'insensitive' } },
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

    const filteredWhere: Prisma.CurrencyWhereInput = {
      ...baseWhere,
      ...(activeFlag !== undefined ? { is_active: activeFlag } : {}),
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
  assertCurrencyAdminRole(ctx.role);

  const parsedRate = toDecimal(input.is_base ? '1.000000' : input.rate_to_base);
  if (parsedRate.lte(0)) {
    throw new AppError('VALIDATION_ERROR', 'rate_to_base must be greater than zero');
  }

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.currency.findFirst({
      where: { company_id: ctx.companyId, code: input.code },
    });
    if (existing) {
      throw new AppError('CONFLICT', `Currency '${input.code}' already exists`);
    }

    const currentBase = await tx.currency.findFirst({
      where: { company_id: ctx.companyId, is_base: true },
    });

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
        rate_to_base: parsedRate.toDecimalPlaces(6, Prisma.Decimal.ROUND_HALF_UP),
      },
    });

    await tx.exchangeRateHistory.create({
      data: {
        company_id: ctx.companyId,
        currency_id: created.id,
        currency_code: created.code,
        base_currency_code: input.is_base ? created.code : (currentBase?.code ?? created.code),
        rate_to_base: created.rate_to_base,
        source: 'MANUAL',
        recorded_by_user_id: ctx.userId,
        note: 'Currency created',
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

export async function updateCurrency(
  basePrisma: BasePrismaClient,
  currencyId: string,
  input: {
    name?: string;
    symbol?: string;
    decimal_places?: number;
    is_active?: boolean;
    rate_to_base?: string;
    note?: string;
  },
): Promise<CurrencyDto> {
  const ctx = requireTenantContext();
  assertCurrencyAdminRole(ctx.role);

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.currency.findFirst({
      where: { id: currencyId, company_id: ctx.companyId },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Currency not found');
    }

    if (existing.is_base && input.is_active === false) {
      throw new AppError('VALIDATION_ERROR', 'Cannot deactivate the active base currency');
    }

    let nextRate = existing.rate_to_base;
    if (input.rate_to_base !== undefined) {
      nextRate = toDecimal(input.rate_to_base).toDecimalPlaces(6, Prisma.Decimal.ROUND_HALF_UP);
      if (nextRate.lte(0)) {
        throw new AppError('VALIDATION_ERROR', 'rate_to_base must be greater than zero');
      }
      if (existing.is_base && !nextRate.eq(1)) {
        throw new AppError('VALIDATION_ERROR', 'Base currency rate_to_base must remain 1.000000');
      }
    }

    const updated = await tx.currency.update({
      where: { id: existing.id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.symbol !== undefined ? { symbol: input.symbol } : {}),
        ...(input.decimal_places !== undefined ? { decimal_places: input.decimal_places } : {}),
        ...(input.is_active !== undefined ? { is_active: input.is_active } : {}),
        ...(input.rate_to_base !== undefined ? { rate_to_base: nextRate } : {}),
      },
    });

    if (input.rate_to_base !== undefined && !nextRate.eq(existing.rate_to_base)) {
      const baseCurrency = await tx.currency.findFirst({
        where: { company_id: ctx.companyId, is_base: true },
      });
      await tx.exchangeRateHistory.create({
        data: {
          company_id: ctx.companyId,
          currency_id: updated.id,
          currency_code: updated.code,
          base_currency_code: baseCurrency?.code ?? updated.code,
          rate_to_base: nextRate,
          source: 'MANUAL',
          recorded_by_user_id: ctx.userId,
          note: input.note ?? 'Manual rate update',
        },
      });
    }

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'Currency',
      entityId: updated.id,
      action: 'currency.update',
      beforeJson: {
        name: existing.name,
        is_active: existing.is_active,
        rate_to_base: existing.rate_to_base.toFixed(6),
      },
      afterJson: {
        name: updated.name,
        is_active: updated.is_active,
        rate_to_base: updated.rate_to_base.toFixed(6),
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeCurrency(updated);
  });
}

/**
 * Switches the company's base currency (`is_base = true`) and recalculates active/inactive
 * currency rates relative to the new base. Historical locked transaction snapshots on
 * PaymentRequest, Commitment, and Payment are NEVER mutated.
 */
export async function setBaseCurrency(
  basePrisma: BasePrismaClient,
  currencyId: string,
): Promise<CurrencyDto> {
  const ctx = requireTenantContext();
  assertCurrencyAdminRole(ctx.role);

  return runWithTenantDb(basePrisma, async (tx) => {
    const target = await tx.currency.findFirst({
      where: { id: currencyId, company_id: ctx.companyId },
    });
    if (!target) {
      throw new AppError('NOT_FOUND', 'Currency not found');
    }
    if (!target.is_active) {
      throw new AppError('VALIDATION_ERROR', 'Cannot set an inactive currency as base currency');
    }
    if (target.is_base) {
      return serializeCurrency(target);
    }

    const pivotRate = target.rate_to_base;
    if (pivotRate.lte(0)) {
      throw new AppError('VALIDATION_ERROR', 'Target currency rate_to_base must be positive');
    }

    const allCurrencies = await tx.currency.findMany({
      where: { company_id: ctx.companyId },
    });

    const oldBase = allCurrencies.find((c) => c.is_base);

    for (const curr of allCurrencies) {
      const isNewBase = curr.id === target.id;
      const newRate = isNewBase
        ? new Prisma.Decimal('1.000000')
        : curr.rate_to_base.div(pivotRate).toDecimalPlaces(6, Prisma.Decimal.ROUND_HALF_UP);

      const safeRate = newRate.gt(0) ? newRate : new Prisma.Decimal('0.000001');

      await tx.currency.update({
        where: { id: curr.id },
        data: {
          is_base: isNewBase,
          rate_to_base: safeRate,
        },
      });

      await tx.exchangeRateHistory.create({
        data: {
          company_id: ctx.companyId,
          currency_id: curr.id,
          currency_code: curr.code,
          base_currency_code: target.code,
          rate_to_base: safeRate,
          source: 'BASE_SWITCH',
          recorded_by_user_id: ctx.userId,
          note: `Base currency switched from ${oldBase?.code ?? 'N/A'} to ${target.code}`,
        },
      });
    }

    const updatedTarget = await tx.currency.findUniqueOrThrow({
      where: { id: target.id },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'Currency',
      entityId: updatedTarget.id,
      action: 'currency.set_base',
      beforeJson: {
        previous_base_code: oldBase?.code ?? null,
      },
      afterJson: {
        new_base_code: updatedTarget.code,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeCurrency(updatedTarget);
  });
}

const HISTORY_SORT_FIELDS = new Set(['effective_at', 'created_at', 'currency_code', 'source']);

export async function listExchangeRateHistory(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<ExchangeRateHistoryDto>> {
  const ctx = requireTenantContext();
  const sortBy = HISTORY_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'effective_at';
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const baseWhere: Prisma.ExchangeRateHistoryWhereInput = {
      company_id: ctx.companyId,
      ...(query.currency ? { currency_code: query.currency.toUpperCase() } : {}),
      ...(query.q
        ? {
            OR: [
              { currency_code: { contains: query.q, mode: 'insensitive' } },
              { source: { contains: query.q, mode: 'insensitive' } },
              { note: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const filteredWhere: Prisma.ExchangeRateHistoryWhereInput = {
      ...baseWhere,
      ...(query.tab && query.tab !== 'all' ? { source: query.tab.toUpperCase() } : {}),
    };

    const [total, rows, allCount] = await Promise.all([
      tx.exchangeRateHistory.count({ where: filteredWhere }),
      tx.exchangeRateHistory.findMany({
        where: filteredWhere,
        orderBy: { [sortBy]: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.exchangeRateHistory.count({ where: baseWhere }),
    ]);

    return {
      data: rows.map(serializeHistory),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: allCount,
        },
        aggregates: {
          totalEntries: allCount,
        },
      }),
    };
  });
}

const FALLBACK_USD_RATES: Record<string, number> = {
  USD: 1,
  KHR: 4065,
  EUR: 0.92,
  THB: 34.5,
  CNY: 7.24,
  SGD: 1.34,
  JPY: 152,
};

async function fetchExternalRates(
  baseCode: string,
  targetCodes: string[],
): Promise<{ rates: Record<string, number>; source: string; usedFallback: boolean }> {
  if (!env.FX_SYNC_ENABLED || env.NODE_ENV === 'test') {
    return buildFallbackRates(baseCode, targetCodes, 'FALLBACK_REFERENCE');
  }

  // Try Fawazahmed0 Currency API first ($0 free CDN)
  try {
    const lowerBase = baseCode.toLowerCase();
    const res = await fetch(`${env.FX_API_URL}/${lowerBase}.json`, {
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const json = (await res.json()) as Record<string, unknown>;
      const baseMap = json[lowerBase] as Record<string, unknown> | undefined;
      if (baseMap && typeof baseMap === 'object') {
        const rates: Record<string, number> = {};
        for (const code of targetCodes) {
          const val = baseMap[code.toLowerCase()];
          if (typeof val === 'number' && val > 0) {
            rates[code] = val;
          }
        }
        if (Object.keys(rates).length > 0) {
          return { rates, source: 'FAWAZAHMED0', usedFallback: false };
        }
      }
    }
  } catch {
    // Fall through to OpenExchangeRates or offline fallback
  }

  if (env.OPEN_EXCHANGE_RATES_APP_ID) {
    try {
      const res = await fetch(
        `https://openexchangerates.org/api/latest.json?app_id=${encodeURIComponent(env.OPEN_EXCHANGE_RATES_APP_ID)}`,
        { signal: AbortSignal.timeout(4000) },
      );
      if (res.ok) {
        const json = (await res.json()) as { rates?: Record<string, number> };
        const usdRates = json.rates;
        if (usdRates && usdRates[baseCode]) {
          const basePerUsd = usdRates[baseCode];
          const rates: Record<string, number> = {};
          for (const code of targetCodes) {
            const targetPerUsd = usdRates[code];
            if (typeof targetPerUsd === 'number' && targetPerUsd > 0) {
              rates[code] = targetPerUsd / basePerUsd;
            }
          }
          if (Object.keys(rates).length > 0) {
            return { rates, source: 'OPENEXCHANGERATES', usedFallback: false };
          }
        }
      }
    } catch {
      // Fall through to offline fallback
    }
  }

  return buildFallbackRates(baseCode, targetCodes, 'FALLBACK_REFERENCE');
}

function buildFallbackRates(
  baseCode: string,
  targetCodes: string[],
  source: string,
): { rates: Record<string, number>; source: string; usedFallback: boolean } {
  const basePerUsd = FALLBACK_USD_RATES[baseCode.toUpperCase()] ?? 1;
  const rates: Record<string, number> = {};
  for (const code of targetCodes) {
    const targetPerUsd = FALLBACK_USD_RATES[code.toUpperCase()];
    if (targetPerUsd) {
      rates[code] = targetPerUsd / basePerUsd;
    }
  }
  return { rates, source, usedFallback: true };
}

export interface FxSyncResult {
  baseCurrencyCode: string;
  source: string;
  usedFallback: boolean;
  updated: Array<{
    code: string;
    previousRate: string;
    newRate: string;
  }>;
}

export async function syncFxRates(
  basePrisma: BasePrismaClient,
  input?: {
    manualOverrides?: Record<string, string>;
    note?: string;
    actorUserId?: string;
  },
): Promise<FxSyncResult> {
  const ctx = requireTenantContext();
  assertCurrencyAdminRole(ctx.role);

  return runWithTenantDb(basePrisma, async (tx) => {
    const currencies = await tx.currency.findMany({
      where: { company_id: ctx.companyId, is_active: true },
    });

    const baseCurrency = currencies.find((c) => c.is_base);
    if (!baseCurrency) {
      throw new AppError('VALIDATION_ERROR', 'No base currency configured for company');
    }

    const nonBaseCurrencies = currencies.filter((c) => !c.is_base);
    const targetCodes = nonBaseCurrencies.map((c) => c.code);

    const fetched = await fetchExternalRates(baseCurrency.code, targetCodes);
    const overrides = input?.manualOverrides ?? {};
    const updatedList: FxSyncResult['updated'] = [];

    for (const curr of nonBaseCurrencies) {
      const overrideVal = overrides[curr.code] ?? overrides[curr.code.toUpperCase()];
      const rawRate = overrideVal ?? fetched.rates[curr.code];
      if (rawRate === undefined) {
        continue;
      }

      const nextRate = toDecimal(rawRate).toDecimalPlaces(6, Prisma.Decimal.ROUND_HALF_UP);
      if (nextRate.lte(0)) {
        continue;
      }

      const sourceUsed = overrideVal !== undefined ? 'MANUAL_OVERRIDE' : fetched.source;
      const previousRate = formatRate(curr.rate_to_base);

      await tx.currency.update({
        where: { id: curr.id },
        data: { rate_to_base: nextRate },
      });

      await tx.exchangeRateHistory.create({
        data: {
          company_id: ctx.companyId,
          currency_id: curr.id,
          currency_code: curr.code,
          base_currency_code: baseCurrency.code,
          rate_to_base: nextRate,
          source: sourceUsed,
          recorded_by_user_id: input?.actorUserId ?? ctx.userId,
          note: input?.note ?? `FX sync (${sourceUsed})`,
        },
      });

      updatedList.push({
        code: curr.code,
        previousRate,
        newRate: nextRate.toFixed(6),
      });
    }

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: input?.actorUserId ?? ctx.userId,
      entityType: 'Currency',
      entityId: baseCurrency.id,
      action: 'currency.sync_fx',
      afterJson: {
        base_currency_code: baseCurrency.code,
        source: fetched.source,
        used_fallback: fetched.usedFallback,
        updated: updatedList,
      },
      ipAddress: ctx.ipAddress,
    });

    return {
      baseCurrencyCode: baseCurrency.code,
      source: fetched.source,
      usedFallback: fetched.usedFallback,
      updated: updatedList,
    };
  });
}
