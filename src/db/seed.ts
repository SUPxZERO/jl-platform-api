import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { Prisma } from '../generated/prisma/client.js';
import { createPgDatabase } from './client.js';
import { runWithTenantDb, type BasePrismaClient } from './rls-client.js';
import { hashPassword } from '../lib/crypto.js';

export const SEED_DEFAULTS = {
  companyName: 'សិប្បកម្ម JL',
  companyLegalName: 'SEPAKAM JL FOOD PRODUCT INDUSTRIES CO., LTD.',
  accentColor: '#B3202F',
  fiscalYearStartMonth: 1,
  adminEmail: 'admin@jl.local',
  managerEmail: 'manager@jl.local',
  defaultPassword: process.env.SEED_DEFAULT_PASSWORD ?? 'SepakamJL2026!',
  managerTotpSecret: process.env.SEED_TOTP_SECRET ?? 'JBSWY3DPEHPK3PXP',
};

export interface SeedOutput {
  companyId: string;
  adminUserId: string;
  managerUserId: string;
  departmentIds: Record<string, string>;
}

const INITIAL_DEPARTMENTS = [
  { code: 'FIN', name: 'Finance' },
  { code: 'HR', name: 'HR' },
  { code: 'IT', name: 'IT' },
  { code: 'OPS', name: 'Operations' },
] as const;

export async function seedCleanSlate(basePrisma: BasePrismaClient): Promise<SeedOutput> {
  const existingCompanies = await basePrisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "companies" WHERE legal_name = ${SEED_DEFAULTS.companyLegalName} LIMIT 1
  `;

  let companyId = existingCompanies[0]?.id;

  if (!companyId) {
    companyId = randomUUID();
    await runWithTenantDb(
      basePrisma,
      async (tx) => {
        await tx.company.create({
          data: {
            id: companyId,
            name: SEED_DEFAULTS.companyName,
            legal_name: SEED_DEFAULTS.companyLegalName,
            accent_color: SEED_DEFAULTS.accentColor,
            fiscal_year_start_month: SEED_DEFAULTS.fiscalYearStartMonth,
          },
        });
      },
      companyId,
    );
  }

  const passwordHash = await hashPassword(SEED_DEFAULTS.defaultPassword);

  const adminUser = await basePrisma.user.upsert({
    where: { email: SEED_DEFAULTS.adminEmail },
    update: {},
    create: {
      email: SEED_DEFAULTS.adminEmail,
      name: 'JL Platform Developer',
      password_hash: passwordHash,
      totp_enabled: false,
      preferred_locale: 'km',
    },
  });

  const managerUser = await basePrisma.user.upsert({
    where: { email: SEED_DEFAULTS.managerEmail },
    update: {},
    create: {
      email: SEED_DEFAULTS.managerEmail,
      name: 'JL Company Manager',
      password_hash: passwordHash,
      totp_secret: SEED_DEFAULTS.managerTotpSecret,
      totp_enabled: true,
      preferred_locale: 'km',
    },
  });

  const departmentIds = await runWithTenantDb(
    basePrisma,
    async (tx) => {
      const deptMap: Record<string, string> = {};

      for (const dept of INITIAL_DEPARTMENTS) {
        const existingDept = await tx.department.findFirst({
          where: { company_id: companyId, code: dept.code },
        });
        if (existingDept) {
          deptMap[dept.code] = existingDept.id;
        } else {
          const created = await tx.department.create({
            data: {
              company_id: companyId,
              code: dept.code,
              name: dept.name,
              status: 'ACTIVE',
            },
          });
          deptMap[dept.code] = created.id;
        }
      }

      const existingUsd = await tx.currency.findFirst({
        where: { company_id: companyId, code: 'USD' },
      });
      if (!existingUsd) {
        const usd = await tx.currency.create({
          data: {
            company_id: companyId,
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
            company_id: companyId,
            currency_id: usd.id,
            currency_code: 'USD',
            base_currency_code: 'USD',
            rate_to_base: new Prisma.Decimal('1.000000'),
            source: 'SYSTEM',
            note: 'Initial base currency seed',
          },
        });
      }

      const existingKhr = await tx.currency.findFirst({
        where: { company_id: companyId, code: 'KHR' },
      });
      if (!existingKhr) {
        const khr = await tx.currency.create({
          data: {
            company_id: companyId,
            code: 'KHR',
            name: 'Khmer Riel',
            symbol: '៛',
            decimal_places: 0,
            is_base: false,
            is_active: true,
            rate_to_base: new Prisma.Decimal('4065.000000'),
          },
        });
        await tx.exchangeRateHistory.create({
          data: {
            company_id: companyId,
            currency_id: khr.id,
            currency_code: 'KHR',
            base_currency_code: 'USD',
            rate_to_base: new Prisma.Decimal('4065.000000'),
            source: 'SYSTEM',
            note: 'Initial KHR reference rate seed',
          },
        });
      }

      const existingAdminMember = await tx.companyMember.findFirst({
        where: { company_id: companyId, user_id: adminUser.id },
      });
      if (!existingAdminMember) {
        await tx.companyMember.create({
          data: {
            company_id: companyId,
            user_id: adminUser.id,
            department_id: deptMap['IT'] ?? null,
            role: 'DEVELOPER_ADMIN',
            approval_limit_base: new Prisma.Decimal('1000000.0000'),
            is_active: true,
          },
        });
      }

      const existingManagerMember = await tx.companyMember.findFirst({
        where: { company_id: companyId, user_id: managerUser.id },
      });
      if (!existingManagerMember) {
        await tx.companyMember.create({
          data: {
            company_id: companyId,
            user_id: managerUser.id,
            department_id: deptMap['FIN'] ?? null,
            role: 'COMPANY_OWNER',
            approval_limit_base: new Prisma.Decimal('500000.0000'),
            is_active: true,
          },
        });
      }

      return deptMap;
    },
    companyId,
  );

  return {
    companyId,
    adminUserId: adminUser.id,
    managerUserId: managerUser.id,
    departmentIds,
  };
}

async function main(): Promise<void> {
  const db = createPgDatabase();
  try {
    const result = await seedCleanSlate(db.basePrisma);
    console.log('Clean-slate seed completed:', JSON.stringify(result));
  } finally {
    await db.close();
  }
}

const invokedPath = process.argv[1];
if (invokedPath && import.meta.url === pathToFileURL(invokedPath).href) {
  main().catch((err: unknown) => {
    console.error('Seed failed:', err);
    process.exit(1);
  });
}
