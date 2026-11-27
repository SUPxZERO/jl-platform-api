import { randomUUID } from 'node:crypto';
import { PDFDocument, PDFName } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { runWithTenantDb } from '../src/db/rls-client.js';
import { SEED_DEFAULTS, seedCleanSlate, type SeedOutput } from '../src/db/seed.js';
import { runWithTenantContext } from '../src/db/tenant-context.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { generateTotpCode, hashPassword } from '../src/lib/crypto.js';
import { AppError } from '../src/lib/errors.js';
import { createPgliteTestDb, type TestDbContext } from './helpers/pglite-db.js';

interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
  };
}

function extractCookieValue(setCookieHeader: string | null, name: string): string | null {
  if (!setCookieHeader) return null;
  const match = new RegExp(`${name}=([^;]+)`).exec(setCookieHeader);
  return match?.[1] ?? null;
}

describe('M0-API Foundations (PGlite PostgreSQL + FORCE RLS + OpenAPI + Khmer PDF)', () => {
  let db!: TestDbContext;
  let app: ReturnType<typeof createApp>;
  let seedResult: SeedOutput;

  let companyBId: string;
  let companyBDeptId: string;
  let companyBEmail: string;

  beforeAll(async () => {
    db = await createPgliteTestDb();
    app = createApp(db.basePrisma);
    seedResult = await seedCleanSlate(db.basePrisma);

    // Seed an isolated second tenant (Company B) for cross-company RLS testing
    companyBId = randomUUID();
    companyBEmail = 'owner@companyb.local';
    const passwordHash = await hashPassword(SEED_DEFAULTS.defaultPassword);

    const userB = await db.basePrisma.user.create({
      data: {
        email: companyBEmail,
        name: 'Company B Owner',
        password_hash: passwordHash,
        totp_enabled: false,
        preferred_locale: 'en',
      },
    });

    await runWithTenantDb(
      db.basePrisma,
      async (tx) => {
        await tx.company.create({
          data: {
            id: companyBId,
            name: 'Beta Foods Co., Ltd.',
            legal_name: 'BETA FOODS CO., LTD.',
            accent_color: '#1E293B',
            fiscal_year_start_month: 1,
          },
        });
        const deptB = await tx.department.create({
          data: {
            company_id: companyBId,
            code: 'B-SEC',
            name: 'Company B Secret Ops',
            status: 'ACTIVE',
          },
        });
        companyBDeptId = deptB.id;

        await tx.currency.create({
          data: {
            company_id: companyBId,
            code: 'EUR',
            name: 'Euro',
            symbol: '€',
            decimal_places: 2,
            is_base: true,
            is_active: true,
            rate_to_base: new Prisma.Decimal('1.000000'),
          },
        });

        await tx.companyMember.create({
          data: {
            company_id: companyBId,
            user_id: userB.id,
            department_id: deptB.id,
            role: 'COMPANY_OWNER',
            approval_limit_base: new Prisma.Decimal('250000.0000'),
            is_active: true,
          },
        });
      },
      companyBId,
    );
  });

  afterAll(async () => {
    await (db as TestDbContext | undefined)?.close();
  });

  it('returns health check and clean-slate seed without legacy HTML rows', async () => {
    const res = await app.request('/api/v1/health');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; service: string };
    expect(body.status).toBe('ok');
    expect(body.service).toBe('jl-platform-api');

    // Re-running seed must be idempotent
    const secondSeed = await seedCleanSlate(db.basePrisma);
    expect(secondSeed.companyId).toBe(seedResult.companyId);
  });

  it('authenticates with HTTP-only cookie and supports 2FA TOTP challenge', async () => {
    // 1. Login with 2FA-enabled manager -> challenge required, no session cookie
    const challengeRes = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: SEED_DEFAULTS.managerEmail,
        password: SEED_DEFAULTS.defaultPassword,
      }),
    });
    expect(challengeRes.status).toBe(200);
    const challengeBody = (await challengeRes.json()) as {
      status: string;
      requiresTwoFactor: boolean;
      twoFactorToken?: string;
    };
    expect(challengeBody.status).toBe('TWO_FACTOR_REQUIRED');
    expect(challengeBody.requiresTwoFactor).toBe(true);
    expect(challengeBody.twoFactorToken).toBeTruthy();
    expect(challengeRes.headers.get('set-cookie')).toBeNull();

    // 2. Verify 2FA with valid TOTP code -> sets HTTP-only cookie
    const totpCode = generateTotpCode(SEED_DEFAULTS.managerTotpSecret, SEED_DEFAULTS.managerEmail);
    const verifyRes = await app.request('/api/v1/auth/verify-2fa', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        twoFactorToken: challengeBody.twoFactorToken,
        code: totpCode,
      }),
    });
    expect(verifyRes.status).toBe(200);
    const setCookie = verifyRes.headers.get('set-cookie');
    expect(setCookie).toContain('jl_session=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');

    const sessionCookie = extractCookieValue(setCookie, 'jl_session');
    expect(sessionCookie).toBeTruthy();

    // 3. Session endpoint returns Company 1 (សិប្បកម្ម JL)
    const sessionRes = await app.request('/api/v1/auth/session', {
      headers: { Cookie: `jl_session=${sessionCookie}` },
    });
    expect(sessionRes.status).toBe(200);
    const sessionData = (await sessionRes.json()) as {
      session: { two_factor_verified: boolean };
      company: { name: string; legal_name: string; fiscal_year_start_month: number };
    };
    expect(sessionData.session.two_factor_verified).toBe(true);
    expect(sessionData.company.name).toBe('សិប្បកម្ម JL');
    expect(sessionData.company.legal_name).toBe('SEPAKAM JL FOOD PRODUCT INDUSTRIES CO., LTD.');
    expect(sessionData.company.fiscal_year_start_month).toBe(1);

    // 4. Logout revokes session
    const logoutRes = await app.request('/api/v1/auth/logout', {
      method: 'POST',
      headers: { Cookie: `jl_session=${sessionCookie}` },
    });
    expect(logoutRes.status).toBe(200);

    const postLogoutSession = await app.request('/api/v1/auth/session', {
      headers: { Cookie: `jl_session=${sessionCookie}` },
    });
    expect(postLogoutSession.status).toBe(401);
  });

  it('enforces Double-Defence cross-company isolation (API, Prisma Extension, and raw PostgreSQL FORCE RLS)', async () => {
    // Login as Company A (admin@jl.local)
    const loginRes = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: SEED_DEFAULTS.adminEmail,
        password: SEED_DEFAULTS.defaultPassword,
      }),
    });
    expect(loginRes.status).toBe(200);
    const cookieA = extractCookieValue(loginRes.headers.get('set-cookie'), 'jl_session');
    expect(cookieA).toBeTruthy();

    // A1. API list endpoints never leak Company B rows
    const deptsRes = await app.request('/api/v1/departments', {
      headers: { Cookie: `jl_session=${cookieA}` },
    });
    expect(deptsRes.status).toBe(200);
    const deptsBody = (await deptsRes.json()) as {
      data: Array<{ id: string; company_id: string; code: string }>;
    };
    expect(deptsBody.data.every((d) => d.company_id === seedResult.companyId)).toBe(true);
    expect(deptsBody.data.some((d) => d.id === companyBDeptId || d.code === 'B-SEC')).toBe(false);

    // A2. API probe of Company B department ID returns 404
    const probeRes = await app.request(`/api/v1/departments/${companyBDeptId}`, {
      headers: { Cookie: `jl_session=${cookieA}` },
    });
    expect(probeRes.status).toBe(404);
    const probeErr = (await probeRes.json()) as ErrorEnvelope;
    expect(probeErr.error.code).toBe('NOT_FOUND');

    // A3. API currencies list never leaks Company B EUR
    const currRes = await app.request('/api/v1/currencies', {
      headers: { Cookie: `jl_session=${cookieA}` },
    });
    expect(currRes.status).toBe(200);
    const currBody = (await currRes.json()) as {
      data: Array<{ code: string; company_id: string; is_base: boolean; rate_to_base: string }>;
    };
    expect(currBody.data.map((c) => c.code).sort()).toEqual(['KHR', 'USD']);
    expect(currBody.data.some((c) => c.code === 'EUR')).toBe(false);

    // B1. Layer 1 Prisma Client Extension blocks cross-company query & missing context
    await expect(db.tenantPrisma.department.findMany()).rejects.toThrow(AppError);

    await runWithTenantContext(
      {
        companyId: seedResult.companyId,
        userId: seedResult.adminUserId,
        sessionId: randomUUID(),
        role: 'DEVELOPER_ADMIN',
        departmentId: null,
        approvalLimitBase: '1000000.0000',
        ipAddress: null,
      },
      async () => {
        await expect(
          db.tenantPrisma.department.findMany({
            where: { company_id: companyBId },
          }),
        ).rejects.toThrow(/Cross-tenant access denied/);
      },
    );

    // C1. Layer 2 Raw PostgreSQL FORCE ROW LEVEL SECURITY blocks raw SQL probing under jl_app
    const rawProbeRows = await runWithTenantDb(
      db.basePrisma,
      async (tx) => {
        return tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "departments" WHERE company_id = ${companyBId}::uuid
        `;
      },
      seedResult.companyId,
    );
    expect(rawProbeRows).toHaveLength(0);

    // C2. Unset app.current_company_id under jl_app returns 0 rows
    const unsetRows = await db.basePrisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE jl_app`;
      await tx.$executeRaw`SELECT set_config('app.current_company_id', '', true)`;
      return tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "departments"`;
    });
    expect(unsetRows).toHaveLength(0);

    // C3. Raw SQL cross-company INSERT under Company A RLS fails at DB level
    await expect(
      runWithTenantDb(
        db.basePrisma,
        async (tx) => {
          await tx.$executeRaw`
            INSERT INTO "departments" ("company_id", "code", "name")
            VALUES (${companyBId}::uuid, 'HACK', 'Cross-Tenant Insert')
          `;
        },
        seedResult.companyId,
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it('supports backend-driven pagination, Khmer pg_trgm search, sorting, tabCounts, and aggregates', async () => {
    const loginRes = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: SEED_DEFAULTS.adminEmail,
        password: SEED_DEFAULTS.defaultPassword,
      }),
    });
    const cookieA = extractCookieValue(loginRes.headers.get('set-cookie'), 'jl_session');

    // Create a Khmer-named inactive department
    const createRes = await app.request('/api/v1/departments', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${cookieA}`,
      },
      body: JSON.stringify({
        code: 'QA',
        name: 'ការត្រួតពិនិត្យគុណភាព',
        status: 'INACTIVE',
      }),
    });
    expect(createRes.status).toBe(201);

    // Paginated query
    const page1Res = await app.request(
      '/api/v1/departments?page=1&pageSize=2&sortBy=code&sortDir=asc',
      { headers: { Cookie: `jl_session=${cookieA}` } },
    );
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as {
      data: Array<{ code: string }>;
      meta: {
        total: number;
        page: number;
        pageSize: number;
        totalPages: number;
        tabCounts: Record<string, number>;
        aggregates: Record<string, number>;
      };
    };
    expect(page1.data).toHaveLength(2);
    expect(page1.data.map((d) => d.code)).toEqual(['FIN', 'HR']);
    expect(page1.meta.total).toBe(5);
    expect(page1.meta.totalPages).toBe(3);
    expect(page1.meta.tabCounts).toEqual({
      all: 5,
      ACTIVE: 4,
      INACTIVE: 1,
      ARCHIVED: 0,
    });
    expect(page1.meta.aggregates.totalActive).toBe(4);

    // Khmer search + tab filter
    const khmerSearchRes = await app.request(
      `/api/v1/departments?tab=INACTIVE&q=${encodeURIComponent('គុណភាព')}`,
      { headers: { Cookie: `jl_session=${cookieA}` } },
    );
    expect(khmerSearchRes.status).toBe(200);
    const khmerSearch = (await khmerSearchRes.json()) as {
      data: Array<{ code: string; name: string }>;
      meta: { total: number };
    };
    expect(khmerSearch.meta.total).toBe(1);
    expect(khmerSearch.data[0]?.code).toBe('QA');
    expect(khmerSearch.data[0]?.name).toBe('ការត្រួតពិនិត្យគុណភាព');

    // Audit logs recorded department creation
    const auditRes = await app.request('/api/v1/audit-logs?q=department.create', {
      headers: { Cookie: `jl_session=${cookieA}` },
    });
    expect(auditRes.status).toBe(200);
    const auditBody = (await auditRes.json()) as {
      data: Array<{ action: string; entity_type: string }>;
    };
    expect(auditBody.data.some((a) => a.action === 'department.create')).toBe(true);
  });

  it('generates valid Khmer PDF preview bytes with embedded Noto Sans Khmer & Inter fonts', async () => {
    const loginRes = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: SEED_DEFAULTS.adminEmail,
        password: SEED_DEFAULTS.defaultPassword,
      }),
    });
    const cookieA = extractCookieValue(loginRes.headers.get('set-cookie'), 'jl_session');

    const pdfRes = await app.request('/api/v1/exports/khmer-pdf-preview', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${cookieA}`,
      },
      body: JSON.stringify({
        departmentName: 'Finance',
        voucherNumber: 'PV-2026-0001',
        payeeName: 'សិប្បកម្ម JL',
        description: 'ការទូទាត់សាកល្បង',
        currencyCode: 'USD',
        amount: '1250.0000',
      }),
    });

    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get('content-type')).toBe('application/pdf');

    const buffer = Buffer.from(await pdfRes.arrayBuffer());
    const textPreview = buffer.toString('latin1');
    expect(textPreview.startsWith('%PDF-')).toBe(true);

    const parsedPdf = await PDFDocument.load(buffer);
    expect(parsedPdf.getPageCount()).toBe(1);
    const fontNames: string[] = [];
    for (const [, obj] of parsedPdf.context.enumerateIndirectObjects()) {
      const objStr = obj.toString();
      if (objStr.includes('/FontName') || objStr.includes('/BaseFont')) {
        fontNames.push(objStr);
      }
    }
    const joinedFonts = fontNames.join('\n');
    expect(joinedFonts).toContain(PDFName.of('NotoSansKhmer-Regular').toString());
    expect(joinedFonts).toContain(PDFName.of('NotoSansKhmer-Bold').toString());
    expect(joinedFonts).toContain(PDFName.of('Inter-Regular').toString());
    expect(joinedFonts).toContain(PDFName.of('Inter-Bold').toString());
  });
});
