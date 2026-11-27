import { env } from '../config/env.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { signIcsFeedToken, verifyIcsFeedToken } from '../lib/crypto.js';
import { AppError } from '../lib/errors.js';
import {
  buildPaginationMeta,
  type ListQueryInput,
  type PaginatedResult,
} from '../lib/pagination.js';
import { Prisma } from '../generated/prisma/client.js';
import { recordAuditLog } from './audit.service.js';
import { hasHrSalaryAccess, resolveDepartmentFilter } from './hr-employee.service.js';

export interface HolidayDto {
  id: string;
  company_id: string;
  date: string;
  name: string;
  is_public_holiday: boolean;
  country_code: string;
  is_custom: boolean;
  source: string;
  created_at: string;
  updated_at: string;
}

function serializeHoliday(row: {
  id: string;
  company_id: string;
  date: Date;
  name: string;
  is_public_holiday: boolean;
  country_code: string;
  is_custom: boolean;
  source: string;
  created_at: Date;
  updated_at: Date;
}): HolidayDto {
  return {
    id: row.id,
    company_id: row.company_id,
    date: row.date.toISOString(),
    name: row.name,
    is_public_holiday: row.is_public_holiday,
    country_code: row.country_code,
    is_custom: row.is_custom,
    source: row.source,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function getCambodiaFallbackHolidays(year: number): Array<{ date: string; name: string }> {
  return [
    { date: `${year}-01-01`, name: 'International New Year Day / ទិវាចូលឆ្នាំសកល' },
    { date: `${year}-01-07`, name: 'Victory over Genocide Day / ទិវាជ័យជម្នះលើរបបប្រល័យពូជសាសន៍' },
    { date: `${year}-03-08`, name: "International Women's Day / ទិវាអន្តរជាតិនារី" },
    { date: `${year}-04-14`, name: 'Khmer New Year Day 1 / បុណ្យចូលឆ្នាំថ្មីប្រពៃណីជាតិ' },
    { date: `${year}-04-15`, name: 'Khmer New Year Day 2 / បុណ្យចូលឆ្នាំថ្មីប្រពៃណីជាតិ' },
    { date: `${year}-04-16`, name: 'Khmer New Year Day 3 / បុណ្យចូលឆ្នាំថ្មីប្រពៃណីជាតិ' },
    { date: `${year}-05-01`, name: 'International Labor Day / ទិវាពលកម្មអន្តរជាតិ' },
    { date: `${year}-05-14`, name: "King Norodom Sihamoni's Birthday / ព្រះរាជពិធីបុណ្យចម្រើនព្រះជន្ម" },
    { date: `${year}-06-01`, name: "International Children's Day / ទិវាកុមារអន្តរជាតិ" },
    { date: `${year}-06-18`, name: "Queen Mother's Birthday / ព្រះរាជពិធីបុណ្យចម្រើនព្រះជន្មសម្តេចម៉ែ" },
    { date: `${year}-09-24`, name: 'Constitutional Day / ទិវាប្រកាសរដ្ឋធម្មនុញ្ញ' },
    { date: `${year}-10-15`, name: "Commemoration Day of King's Father / ទិវាប្រារព្ធពិធីគោរពព្រះវិញ្ញាណក្ខន្ធ" },
    { date: `${year}-10-23`, name: 'Paris Peace Agreements Day / ទិវាសន្ធិសញ្ញាសន្តិភាពក្រុងប៉ារីស' },
    { date: `${year}-10-29`, name: "King's Coronation Day / ព្រះរាជពិធីគ្រងព្រះបរមរាជសម្បត្តិ" },
    { date: `${year}-11-09`, name: 'Independence Day / ទិវាបុណ្យឯករាជ្យជាតិ' },
  ];
}

async function fetchCambodiaPublicHolidays(year: number): Promise<{
  source: string;
  usedFallback: boolean;
  items: Array<{ date: string; name: string }>;
}> {
  if (process.env.NODE_ENV === 'test') {
    return {
      source: 'CAMBODIA_FALLBACK',
      usedFallback: true,
      items: getCambodiaFallbackHolidays(year),
    };
  }

  // Primary: Nager.Date free tier
  try {
    const res = await fetch(`${env.HOLIDAY_NAGER_URL}/${year}/KH`, {
      signal: AbortSignal.timeout(3500),
    });
    if (res.ok) {
      const payload = (await res.json()) as Array<{
        date?: string;
        localName?: string;
        name?: string;
      }>;
      if (Array.isArray(payload) && payload.length > 0) {
        const items = payload
          .filter((h) => typeof h.date === 'string' && (h.localName || h.name))
          .map((h) => ({
            date: h.date!.slice(0, 10),
            name:
              h.localName && h.name && h.localName !== h.name
                ? `${h.name} / ${h.localName}`
                : (h.name ?? h.localName ?? 'Cambodia Holiday'),
          }));
        if (items.length > 0) {
          return { source: 'NAGER_DATE', usedFallback: false, items };
        }
      }
    }
  } catch {
    // Fall through to Calendarific or offline fallback
  }

  // Secondary: Calendarific free tier if API key configured
  if (env.CALENDARIFIC_API_KEY) {
    try {
      const url = `https://calendarific.com/api/v2/holidays?api_key=${encodeURIComponent(env.CALENDARIFIC_API_KEY)}&country=KH&year=${year}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(3500) });
      if (res.ok) {
        const payload = (await res.json()) as {
          response?: {
            holidays?: Array<{ name?: string; date?: { iso?: string } }>;
          };
        };
        const holidays = payload.response?.holidays ?? [];
        const items = holidays
          .filter((h) => h.name && h.date?.iso)
          .map((h) => ({
            date: h.date!.iso!.slice(0, 10),
            name: h.name!,
          }));
        if (items.length > 0) {
          return { source: 'CALENDARIFIC', usedFallback: false, items };
        }
      }
    } catch {
      // Fall through to offline fallback
    }
  }

  return {
    source: 'CAMBODIA_FALLBACK',
    usedFallback: true,
    items: getCambodiaFallbackHolidays(year),
  };
}

const HOLIDAY_SORT_FIELDS = new Set(['date', 'name', 'country_code', 'created_at']);

export async function listHolidays(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<HolidayDto>> {
  const ctx = requireTenantContext();
  const sortBy = HOLIDAY_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'date';
  const sortDir = query.sortDir === 'desc' ? 'desc' : 'asc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const baseWhere: Prisma.HolidayWhereInput = {
      company_id: ctx.companyId,
      ...(query.q
        ? {
            OR: [
              { name: { contains: query.q, mode: 'insensitive' } },
              { country_code: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const tabParam = (query.tab && query.tab !== 'all' ? query.tab : undefined)?.toUpperCase();
    const filteredWhere: Prisma.HolidayWhereInput = {
      ...baseWhere,
      ...(tabParam === 'PUBLIC'
        ? { is_public_holiday: true }
        : tabParam === 'CUSTOM'
          ? { is_custom: true }
          : {}),
    };

    const [total, rows, publicCount, customCount, allCount] = await Promise.all([
      tx.holiday.count({ where: filteredWhere }),
      tx.holiday.findMany({
        where: filteredWhere,
        orderBy: { [sortBy]: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.holiday.count({ where: { ...baseWhere, is_public_holiday: true } }),
      tx.holiday.count({ where: { ...baseWhere, is_custom: true } }),
      tx.holiday.count({ where: baseWhere }),
    ]);

    return {
      data: rows.map(serializeHoliday),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: allCount,
          PUBLIC: publicCount,
          CUSTOM: customCount,
        },
        aggregates: {
          publicHolidays: publicCount,
          customHolidays: customCount,
        },
      }),
    };
  });
}

export async function createHoliday(
  basePrisma: BasePrismaClient,
  input: {
    date: string;
    name: string;
    is_public_holiday?: boolean;
    country_code?: string;
    is_custom?: boolean;
  },
): Promise<HolidayDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const isHr = await hasHrSalaryAccess(tx, ctx);
    if (
      !isHr &&
      ctx.role !== 'COMPANY_OWNER' &&
      ctx.role !== 'DEVELOPER_ADMIN' &&
      ctx.role !== 'DEPARTMENT_LEAD'
    ) {
      throw new AppError('FORBIDDEN', 'Only HR, Department Leads, or Managers can add holidays');
    }

    const dayDate = new Date(`${input.date.slice(0, 10)}T00:00:00.000Z`);
    const countryCode = (input.country_code ?? 'KH').toUpperCase();

    const dup = await tx.holiday.findFirst({
      where: {
        company_id: ctx.companyId,
        date: dayDate,
        country_code: countryCode,
        name: input.name,
      },
      select: { id: true },
    });
    if (dup) {
      throw new AppError('CONFLICT', 'Holiday already exists for this date');
    }

    const created = await tx.holiday.create({
      data: {
        company_id: ctx.companyId,
        date: dayDate,
        name: input.name,
        is_public_holiday: input.is_public_holiday ?? false,
        country_code: countryCode,
        is_custom: input.is_custom ?? true,
        source: 'MANUAL',
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'Holiday',
      entityId: created.id,
      action: 'holiday.create',
      afterJson: {
        date: created.date.toISOString().slice(0, 10),
        name: created.name,
        country_code: created.country_code,
        is_custom: created.is_custom,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeHoliday(created);
  });
}

export async function syncCambodiaHolidays(
  basePrisma: BasePrismaClient,
  input?: { year?: number },
): Promise<{
  year: number;
  source: string;
  usedFallback: boolean;
  syncedCount: number;
  skippedCount: number;
  holidays: HolidayDto[];
}> {
  const ctx = requireTenantContext();
  const year = input?.year ?? new Date().getUTCFullYear();
  const fetched = await fetchCambodiaPublicHolidays(year);

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.holiday.findMany({
      where: {
        company_id: ctx.companyId,
        country_code: 'KH',
        date: {
          gte: new Date(`${year}-01-01T00:00:00.000Z`),
          lte: new Date(`${year}-12-31T23:59:59.999Z`),
        },
      },
      select: { date: true, name: true },
    });
    const existingKeys = new Set(
      existing.map((e) => `${e.date.toISOString().slice(0, 10)}::${e.name}`),
    );

    const inserted: HolidayDto[] = [];
    let skippedCount = 0;

    for (const item of fetched.items) {
      const key = `${item.date}::${item.name}`;
      if (existingKeys.has(key)) {
        skippedCount += 1;
        continue;
      }
      const created = await tx.holiday.create({
        data: {
          company_id: ctx.companyId,
          date: new Date(`${item.date}T00:00:00.000Z`),
          name: item.name,
          is_public_holiday: true,
          country_code: 'KH',
          is_custom: false,
          source: fetched.source,
        },
      });
      existingKeys.add(key);
      inserted.push(serializeHoliday(created));
    }

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'Holiday',
      entityId: `${ctx.companyId}:${year}`,
      action: 'holiday.sync_cambodia',
      afterJson: {
        year,
        source: fetched.source,
        usedFallback: fetched.usedFallback,
        syncedCount: inserted.length,
        skippedCount,
      },
      ipAddress: ctx.ipAddress,
    });

    return {
      year,
      source: fetched.source,
      usedFallback: fetched.usedFallback,
      syncedCount: inserted.length,
      skippedCount,
      holidays: inserted,
    };
  });
}

export interface ScheduleEventDto {
  id: string;
  event_type:
    | 'INSTALLMENT_DUE'
    | 'EMPLOYEE_LEAVE'
    | 'HOLIDAY'
    | 'SAAS_RENEWAL'
    | 'DOMAIN_EXPIRY'
    | 'SSL_EXPIRY';
  title: string;
  start_date: string;
  end_date: string;
  all_day: boolean;
  department_id: string | null;
  status: string;
  reference_id: string;
  metadata: Record<string, unknown>;
}

function resolveDateRange(startRaw?: string, endRaw?: string): { start: Date; end: Date } {
  const now = new Date();
  const defaultStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0));
  const defaultEnd = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999),
  );

  const start = startRaw ? new Date(`${startRaw.slice(0, 10)}T00:00:00.000Z`) : defaultStart;
  const end = endRaw ? new Date(`${endRaw.slice(0, 10)}T23:59:59.999Z`) : defaultEnd;

  if (end.getTime() < start.getTime()) {
    throw new AppError('VALIDATION_ERROR', 'end date cannot be earlier than start date');
  }
  return { start, end };
}

async function queryScheduleEventsInTx(
  tx: Prisma.TransactionClient,
  companyId: string,
  params: { start: Date; end: Date; dept?: string },
): Promise<{
  events: ScheduleEventDto[];
  counts: {
    installments: number;
    leaves: number;
    holidays: number;
    saas_renewals: number;
    domain_expiries: number;
    ssl_expiries: number;
    total: number;
  };
}> {
  const deptId = await resolveDepartmentFilter(tx, companyId, params.dept);

  const [installments, leaves, holidays, saasSubscriptions, domainAssets] = await Promise.all([
    tx.installment.findMany({
      where: {
        company_id: companyId,
        status: { not: 'CANCELLED' },
        due_date: { gte: params.start, lte: params.end },
        ...(deptId ? { commitment: { department_id: deptId } } : {}),
      },
      include: {
        commitment: {
          select: {
            commitment_no: true,
            title: true,
            department_id: true,
            currency_code: true,
          },
        },
      },
      orderBy: { due_date: 'asc' },
    }),
    tx.leaveRequest.findMany({
      where: {
        company_id: companyId,
        status: 'APPROVED',
        start_date: { lte: params.end },
        end_date: { gte: params.start },
        ...(deptId ? { department_id: deptId } : {}),
      },
      include: {
        employee: { select: { name: true, employee_code: true } },
      },
      orderBy: { start_date: 'asc' },
    }),
    tx.holiday.findMany({
      where: {
        company_id: companyId,
        date: { gte: params.start, lte: params.end },
      },
      orderBy: { date: 'asc' },
    }),
    tx.saasSubscription.findMany({
      where: {
        company_id: companyId,
        status: 'ACTIVE',
        renewal_date: { gte: params.start, lte: params.end },
        ...(deptId ? { department_id: deptId } : {}),
      },
      orderBy: { renewal_date: 'asc' },
    }),
    tx.domainSslAsset.findMany({
      where: {
        company_id: companyId,
        status: { in: ['ACTIVE', 'EXPIRING_SOON'] },
        ...(deptId ? { department_id: deptId } : {}),
        OR: [
          { domain_expiry_date: { gte: params.start, lte: params.end } },
          { ssl_expiry_date: { gte: params.start, lte: params.end } },
        ],
      },
      orderBy: { domain_expiry_date: 'asc' },
    }),
  ]);

  const domainExpiryEvents: ScheduleEventDto[] = [];
  const sslExpiryEvents: ScheduleEventDto[] = [];

  for (const asset of domainAssets) {
    if (
      asset.domain_expiry_date.getTime() >= params.start.getTime() &&
      asset.domain_expiry_date.getTime() <= params.end.getTime()
    ) {
      domainExpiryEvents.push({
        id: `domain:${asset.id}`,
        event_type: 'DOMAIN_EXPIRY',
        title: `Domain Renewal: ${asset.domain_name}`,
        start_date: asset.domain_expiry_date.toISOString(),
        end_date: asset.domain_expiry_date.toISOString(),
        all_day: true,
        department_id: asset.department_id,
        status: asset.status,
        reference_id: asset.id,
        metadata: {
          domain_name: asset.domain_name,
          registrar: asset.registrar,
          auto_renew: asset.auto_renew,
          cost: asset.cost.toFixed(4),
          currency_code: asset.currency_code,
        },
      });
    }

    if (
      asset.ssl_expiry_date &&
      asset.ssl_expiry_date.getTime() >= params.start.getTime() &&
      asset.ssl_expiry_date.getTime() <= params.end.getTime()
    ) {
      sslExpiryEvents.push({
        id: `ssl:${asset.id}`,
        event_type: 'SSL_EXPIRY',
        title: `SSL Expiry: ${asset.domain_name}`,
        start_date: asset.ssl_expiry_date.toISOString(),
        end_date: asset.ssl_expiry_date.toISOString(),
        all_day: true,
        department_id: asset.department_id,
        status: asset.status,
        reference_id: asset.id,
        metadata: {
          domain_name: asset.domain_name,
          registrar: asset.registrar,
          auto_renew: asset.auto_renew,
        },
      });
    }
  }

  const events: ScheduleEventDto[] = [
    ...installments.map((inst) => ({
      id: `inst:${inst.id}`,
      event_type: 'INSTALLMENT_DUE' as const,
      title: `${inst.commitment.commitment_no}: ${inst.title}`,
      start_date: inst.due_date.toISOString(),
      end_date: inst.due_date.toISOString(),
      all_day: true,
      department_id: inst.commitment.department_id,
      status: inst.status,
      reference_id: inst.id,
      metadata: {
        commitment_id: inst.commitment_id,
        commitment_no: inst.commitment.commitment_no,
        amount: inst.amount.toFixed(4),
        currency_code: inst.commitment.currency_code,
      },
    })),
    ...leaves.map((lve) => ({
      id: `leave:${lve.id}`,
      event_type: 'EMPLOYEE_LEAVE' as const,
      title: `${lve.employee.name} (${lve.leave_type})`,
      start_date: lve.start_date.toISOString(),
      end_date: lve.end_date.toISOString(),
      all_day: true,
      department_id: lve.department_id,
      status: lve.status,
      reference_id: lve.id,
      metadata: {
        request_no: lve.request_no,
        employee_id: lve.employee_id,
        employee_code: lve.employee.employee_code,
        leave_type: lve.leave_type,
        days_count: lve.days_count.toFixed(2),
      },
    })),
    ...holidays.map((hol) => ({
      id: `holiday:${hol.id}`,
      event_type: 'HOLIDAY' as const,
      title: hol.name,
      start_date: hol.date.toISOString(),
      end_date: hol.date.toISOString(),
      all_day: true,
      department_id: null,
      status: hol.is_public_holiday ? 'PUBLIC' : 'CUSTOM',
      reference_id: hol.id,
      metadata: {
        country_code: hol.country_code,
        is_public_holiday: hol.is_public_holiday,
        is_custom: hol.is_custom,
        source: hol.source,
      },
    })),
    ...saasSubscriptions.map((sub) => ({
      id: `saas:${sub.id}`,
      event_type: 'SAAS_RENEWAL' as const,
      title: `SaaS Renewal: ${sub.name} (${sub.vendor})`,
      start_date: sub.renewal_date.toISOString(),
      end_date: sub.renewal_date.toISOString(),
      all_day: true,
      department_id: sub.department_id,
      status: sub.status,
      reference_id: sub.id,
      metadata: {
        vendor: sub.vendor,
        billing_cycle: sub.billing_cycle,
        seat_count: sub.seat_count,
        cost: sub.cost.toFixed(4),
        currency_code: sub.currency_code,
        auto_renew: sub.auto_renew,
      },
    })),
    ...domainExpiryEvents,
    ...sslExpiryEvents,
  ];

  events.sort((a, b) => a.start_date.localeCompare(b.start_date));

  return {
    events,
    counts: {
      installments: installments.length,
      leaves: leaves.length,
      holidays: holidays.length,
      saas_renewals: saasSubscriptions.length,
      domain_expiries: domainExpiryEvents.length,
      ssl_expiries: sslExpiryEvents.length,
      total: events.length,
    },
  };
}

export async function getScheduleEvents(
  basePrisma: BasePrismaClient,
  query: { start?: string; end?: string; dept?: string },
): Promise<{
  data: ScheduleEventDto[];
  meta: {
    start: string;
    end: string;
    counts: {
      installments: number;
      leaves: number;
      holidays: number;
      saas_renewals: number;
      domain_expiries: number;
      ssl_expiries: number;
      total: number;
    };
  };
}> {
  const ctx = requireTenantContext();
  const { start, end } = resolveDateRange(query.start, query.end);

  const result = await runWithTenantDb(basePrisma, (tx) =>
    queryScheduleEventsInTx(tx, ctx.companyId, { start, end, dept: query.dept }),
  );

  return {
    data: result.events,
    meta: {
      start: start.toISOString().slice(0, 10),
      end: end.toISOString().slice(0, 10),
      counts: result.counts,
    },
  };
}

export async function rotateOrGetIcsToken(
  basePrisma: BasePrismaClient,
  input: { rotate?: boolean; dept?: string },
): Promise<{ token: string; feedUrl: string; rotated: boolean; version: number }> {
  const ctx = requireTenantContext();

  const version = await runWithTenantDb(basePrisma, async (tx) => {
    const member = await tx.companyMember.findFirst({
      where: { company_id: ctx.companyId, user_id: ctx.userId, is_active: true },
      select: { id: true, ics_token_version: true },
    });
    if (!member) {
      throw new AppError('FORBIDDEN', 'Active company membership required');
    }

    if (input.rotate) {
      const updated = await tx.companyMember.update({
        where: { id: member.id },
        data: { ics_token_version: member.ics_token_version + 1 },
        select: { ics_token_version: true },
      });

      await recordAuditLog(tx, {
        companyId: ctx.companyId,
        actorUserId: ctx.userId,
        entityType: 'CompanyMember',
        entityId: member.id,
        action: 'schedule.rotate_ics_token',
        beforeJson: { ics_token_version: member.ics_token_version },
        afterJson: { ics_token_version: updated.ics_token_version },
        ipAddress: ctx.ipAddress,
      });

      return updated.ics_token_version;
    }

    return member.ics_token_version;
  });

  const token = signIcsFeedToken({
    companyId: ctx.companyId,
    userId: ctx.userId,
    version,
    dept: input.dept,
  });

  return {
    token,
    feedUrl: `${env.APP_URL}/api/v1/schedule/feed.ics?token=${encodeURIComponent(token)}`,
    rotated: Boolean(input.rotate),
    version,
  };
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function formatIcsDateOnly(iso: string): string {
  return iso.slice(0, 10).replace(/-/g, '');
}

function addOneDayYmd(iso: string): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

function formatIcsUtcStamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

export async function generateScheduleIcsFeed(
  basePrisma: BasePrismaClient,
  rawToken: string,
): Promise<string> {
  const payload = verifyIcsFeedToken(rawToken);
  if (!payload) {
    throw new AppError('UNAUTHENTICATED', 'Invalid or malformed iCal subscription token');
  }

  const now = new Date();
  const start = new Date(now.getTime() - 180 * 86_400_000);
  const end = new Date(now.getTime() + 365 * 86_400_000);

  const { companyName, events } = await runWithTenantDb(
    basePrisma,
    async (tx) => {
      const member = await tx.companyMember.findFirst({
        where: {
          company_id: payload.companyId,
          user_id: payload.userId,
          is_active: true,
        },
        select: { ics_token_version: true },
      });
      if (!member || member.ics_token_version !== payload.version) {
        throw new AppError('UNAUTHENTICATED', 'iCal subscription token has been rotated or revoked');
      }

      const company = await tx.company.findUnique({
        where: { id: payload.companyId },
        select: { name: true },
      });
      const schedule = await queryScheduleEventsInTx(tx, payload.companyId, {
        start,
        end,
        dept: payload.dept,
      });

      return {
        companyName: company?.name ?? 'SEPAKAM JL',
        events: schedule.events,
      };
    },
    payload.companyId,
  );

  const dtStamp = formatIcsUtcStamp(now);
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SEPAKAM JL//Operations Platform//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(`${companyName} Schedule`)}`,
  ];

  for (const ev of events) {
    const dtStart = formatIcsDateOnly(ev.start_date);
    const dtEnd = addOneDayYmd(ev.end_date);
    lines.push(
      'BEGIN:VEVENT',
      `UID:${ev.id}@jl-platform.local`,
      `DTSTAMP:${dtStamp}`,
      `DTSTART;VALUE=DATE:${dtStart}`,
      `DTEND;VALUE=DATE:${dtEnd}`,
      `SUMMARY:${escapeIcsText(ev.title)}`,
      `CATEGORIES:${ev.event_type}`,
      `DESCRIPTION:${escapeIcsText(`Type: ${ev.event_type} | Status: ${ev.status}`)}`,
      'END:VEVENT',
    );
  }

  lines.push('END:VCALENDAR');
  return `${lines.join('\r\n')}\r\n`;
}
