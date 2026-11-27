import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { runWithTenantDb } from '../src/db/rls-client.js';
import { SEED_DEFAULTS, seedCleanSlate, type SeedOutput } from '../src/db/seed.js';
import { runWithTenantContext } from '../src/db/tenant-context.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { generateTotpCode, hashPassword } from '../src/lib/crypto.js';
import { AppError } from '../src/lib/errors.js';
import { createPgliteTestDb, type TestDbContext } from './helpers/pglite-db.js';

function extractCookieValue(setCookieHeader: string | null, name: string): string | null {
  if (!setCookieHeader) return null;
  const match = new RegExp(`${name}=([^;]+)`).exec(setCookieHeader);
  return match?.[1] ?? null;
}

async function loginAs(
  app: ReturnType<typeof createApp>,
  email: string,
  password: string,
  totpSecret?: string,
): Promise<string> {
  const res = await app.request('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    requiresTwoFactor: boolean;
    twoFactorToken?: string;
  };
  if (!body.requiresTwoFactor) {
    const cookie = extractCookieValue(res.headers.get('set-cookie'), 'jl_session');
    expect(cookie).toBeTruthy();
    return cookie!;
  }
  const code = generateTotpCode(totpSecret!, email);
  const verifyRes = await app.request('/api/v1/auth/verify-2fa', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ twoFactorToken: body.twoFactorToken, code }),
  });
  expect(verifyRes.status).toBe(200);
  const cookie = extractCookieValue(verifyRes.headers.get('set-cookie'), 'jl_session');
  expect(cookie).toBeTruthy();
  return cookie!;
}

describe('M2-API HR & Schedule (RLS, Salary Privacy RBAC, Payroll -> Finance, Claims, Advances, Leave, Holidays, iCal)', () => {
  let db!: TestDbContext;
  let app: ReturnType<typeof createApp>;
  let seedResult: SeedOutput;

  let managerCookie: string;
  let hrCookie: string;
  let financeCookie: string;
  let memberCookie: string;

  let companyBId: string;
  let companyBEmployeeId: string;
  let companyBBatchId: string;
  let companyBClaimId: string;
  let companyBAdvanceId: string;
  let companyBLeaveId: string;
  let companyBHolidayId: string;

  beforeAll(async () => {
    db = await createPgliteTestDb();
    app = createApp(db.basePrisma);
    seedResult = await seedCleanSlate(db.basePrisma);

    const pwHash = await hashPassword(SEED_DEFAULTS.defaultPassword);

    // HR Department Lead (has HR salary-line access)
    const hrUser = await db.basePrisma.user.create({
      data: {
        email: 'hr-lead@jl.local',
        name: 'HR Manager',
        password_hash: pwHash,
        totp_enabled: false,
        preferred_locale: 'km',
      },
    });

    // Finance Officer in FIN dept (NO HR salary-line access)
    const finUser = await db.basePrisma.user.create({
      data: {
        email: 'finance-officer@jl.local',
        name: 'Finance Officer',
        password_hash: pwHash,
        totp_enabled: false,
        preferred_locale: 'en',
      },
    });

    // Regular Member in OPS dept (NO HR salary-line access)
    const memberUser = await db.basePrisma.user.create({
      data: {
        email: 'ops-member@jl.local',
        name: 'Operations Staff',
        password_hash: pwHash,
        totp_enabled: false,
        preferred_locale: 'km',
      },
    });

    await runWithTenantDb(
      db.basePrisma,
      async (tx) => {
        await tx.companyMember.createMany({
          data: [
            {
              company_id: seedResult.companyId,
              user_id: hrUser.id,
              department_id: seedResult.departmentIds['HR']!,
              role: 'DEPARTMENT_LEAD',
              approval_limit_base: new Prisma.Decimal('2000.0000'),
              is_active: true,
            },
            {
              company_id: seedResult.companyId,
              user_id: finUser.id,
              department_id: seedResult.departmentIds['FIN']!,
              role: 'FINANCE_OFFICER',
              approval_limit_base: new Prisma.Decimal('1000.0000'),
              is_active: true,
            },
            {
              company_id: seedResult.companyId,
              user_id: memberUser.id,
              department_id: seedResult.departmentIds['OPS']!,
              role: 'MEMBER',
              approval_limit_base: new Prisma.Decimal('0.0000'),
              is_active: true,
            },
          ],
        });
      },
      seedResult.companyId,
    );

    // Seed isolated Company B with M2 records for RLS verification
    companyBId = randomUUID();
    const userB = await db.basePrisma.user.create({
      data: {
        email: 'owner-b-m2@jl.local',
        name: 'Company B Owner',
        password_hash: pwHash,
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
            name: 'Company B Ltd',
            legal_name: 'COMPANY B M2 TEST CO., LTD.',
            accent_color: '#1E293B',
            fiscal_year_start_month: 1,
          },
        });
        const deptB = await tx.department.create({
          data: { company_id: companyBId, code: 'HR', name: 'HR B', status: 'ACTIVE' },
        });
        await tx.currency.create({
          data: {
            company_id: companyBId,
            code: 'USD',
            name: 'US Dollar',
            symbol: '$',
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
            approval_limit_base: new Prisma.Decimal('500000.0000'),
            is_active: true,
          },
        });

        const empB = await tx.employee.create({
          data: {
            company_id: companyBId,
            department_id: deptB.id,
            employee_code: 'EMP-B-001',
            name: 'Secret Tenant B Employee',
            job_title: 'Director',
            base_salary: new Prisma.Decimal('5000.0000'),
            currency_code: 'USD',
            bank_name: 'ABA',
            bank_account_no: '999-888-777',
            status: 'ACTIVE',
          },
        });
        companyBEmployeeId = empB.id;

        const batchB = await tx.payrollBatch.create({
          data: {
            company_id: companyBId,
            batch_no: 'PRB-B-0001',
            period_year: 2026,
            period_month: 11,
            department_id: deptB.id,
            title: 'Tenant B Payroll',
            status: 'DRAFT',
            currency_code: 'USD',
            exchange_rate_to_base: new Prisma.Decimal('1.000000'),
            base_currency_code: 'USD',
            total_base_salary: new Prisma.Decimal('5000.0000'),
            total_net_amount: new Prisma.Decimal('5000.0000'),
            base_amount: new Prisma.Decimal('5000.0000'),
            lines: {
              create: [
                {
                  company_id: companyBId,
                  employee_id: empB.id,
                  base_salary: new Prisma.Decimal('5000.0000'),
                  net_amount: new Prisma.Decimal('5000.0000'),
                  currency_code: 'USD',
                  exchange_rate_to_base: new Prisma.Decimal('1.000000'),
                  base_currency_code: 'USD',
                  base_net_amount: new Prisma.Decimal('5000.0000'),
                },
              ],
            },
          },
        });
        companyBBatchId = batchB.id;

        const claimB = await tx.expenseClaim.create({
          data: {
            company_id: companyBId,
            claim_no: 'CLM-B-0001',
            employee_id: empB.id,
            department_id: deptB.id,
            title: 'Tenant B Travel Claim',
            claim_date: new Date('2026-11-10T00:00:00.000Z'),
            amount: new Prisma.Decimal('120.0000'),
            currency_code: 'USD',
            exchange_rate_to_base: new Prisma.Decimal('1.000000'),
            base_currency_code: 'USD',
            base_amount: new Prisma.Decimal('120.0000'),
          },
        });
        companyBClaimId = claimB.id;

        const advB = await tx.cashAdvance.create({
          data: {
            company_id: companyBId,
            advance_no: 'ADV-B-0001',
            employee_id: empB.id,
            department_id: deptB.id,
            title: 'Tenant B Advance',
            amount: new Prisma.Decimal('300.0000'),
            currency_code: 'USD',
            exchange_rate_to_base: new Prisma.Decimal('1.000000'),
            base_currency_code: 'USD',
            base_amount: new Prisma.Decimal('300.0000'),
          },
        });
        companyBAdvanceId = advB.id;

        const leaveB = await tx.leaveRequest.create({
          data: {
            company_id: companyBId,
            request_no: 'LVE-B-0001',
            employee_id: empB.id,
            department_id: deptB.id,
            leave_type: 'ANNUAL',
            start_date: new Date('2026-11-18T00:00:00.000Z'),
            end_date: new Date('2026-11-19T00:00:00.000Z'),
            days_count: new Prisma.Decimal('2.00'),
            status: 'APPROVED',
          },
        });
        companyBLeaveId = leaveB.id;

        const holB = await tx.holiday.create({
          data: {
            company_id: companyBId,
            date: new Date('2026-11-25T00:00:00.000Z'),
            name: 'Tenant B Secret Holiday',
            is_custom: true,
          },
        });
        companyBHolidayId = holB.id;
      },
      companyBId,
    );

    managerCookie = await loginAs(
      app,
      SEED_DEFAULTS.managerEmail,
      SEED_DEFAULTS.defaultPassword,
      SEED_DEFAULTS.managerTotpSecret,
    );
    hrCookie = await loginAs(app, 'hr-lead@jl.local', SEED_DEFAULTS.defaultPassword);
    financeCookie = await loginAs(app, 'finance-officer@jl.local', SEED_DEFAULTS.defaultPassword);
    memberCookie = await loginAs(app, 'ops-member@jl.local', SEED_DEFAULTS.defaultPassword);
  });

  afterAll(async () => {
    await db.close();
  });

  it('enforces Double-Defence FORCE RLS on all 7 M2 tables across tenants', async () => {
    await runWithTenantContext(
      {
        companyId: seedResult.companyId,
        userId: seedResult.managerUserId,
        sessionId: 'rls-m2-test',
        role: 'COMPANY_OWNER',
        departmentId: seedResult.departmentIds['FIN']!,
        approvalLimitBase: '500000.0000',
        ipAddress: '127.0.0.1',
      },
      async () => {
        await expect(
          db.tenantPrisma.employee.findMany({ where: { company_id: companyBId } }),
        ).rejects.toBeInstanceOf(AppError);

        const [bEmp, bBatch, bClaim, bAdv, bLeave, bHol] = await Promise.all([
          db.tenantPrisma.employee.findUnique({ where: { id: companyBEmployeeId } }),
          db.tenantPrisma.payrollBatch.findUnique({ where: { id: companyBBatchId } }),
          db.tenantPrisma.expenseClaim.findUnique({ where: { id: companyBClaimId } }),
          db.tenantPrisma.cashAdvance.findUnique({ where: { id: companyBAdvanceId } }),
          db.tenantPrisma.leaveRequest.findUnique({ where: { id: companyBLeaveId } }),
          db.tenantPrisma.holiday.findUnique({ where: { id: companyBHolidayId } }),
        ]);
        expect(bEmp).toBeNull();
        expect(bBatch).toBeNull();
        expect(bClaim).toBeNull();
        expect(bAdv).toBeNull();
        expect(bLeave).toBeNull();
        expect(bHol).toBeNull();
      },
    );

    // Layer 2: Raw SQL under SET LOCAL ROLE jl_app + FORCE ROW LEVEL SECURITY
    const rawCounts = await runWithTenantDb(
      db.basePrisma,
      async (tx) => {
        const [emps, batches, lines, claims, advs, leaves, hols] = await Promise.all([
          tx.$queryRaw<Array<{ cnt: bigint }>>`SELECT count(*)::bigint AS cnt FROM "employees" WHERE id = ${companyBEmployeeId}::uuid`,
          tx.$queryRaw<Array<{ cnt: bigint }>>`SELECT count(*)::bigint AS cnt FROM "payroll_batches" WHERE id = ${companyBBatchId}::uuid`,
          tx.$queryRaw<Array<{ cnt: bigint }>>`SELECT count(*)::bigint AS cnt FROM "payroll_lines" WHERE payroll_batch_id = ${companyBBatchId}::uuid`,
          tx.$queryRaw<Array<{ cnt: bigint }>>`SELECT count(*)::bigint AS cnt FROM "expense_claims" WHERE id = ${companyBClaimId}::uuid`,
          tx.$queryRaw<Array<{ cnt: bigint }>>`SELECT count(*)::bigint AS cnt FROM "cash_advances" WHERE id = ${companyBAdvanceId}::uuid`,
          tx.$queryRaw<Array<{ cnt: bigint }>>`SELECT count(*)::bigint AS cnt FROM "leave_requests" WHERE id = ${companyBLeaveId}::uuid`,
          tx.$queryRaw<Array<{ cnt: bigint }>>`SELECT count(*)::bigint AS cnt FROM "holidays" WHERE id = ${companyBHolidayId}::uuid`,
        ]);
        return {
          emps: Number(emps[0]?.cnt ?? 0),
          batches: Number(batches[0]?.cnt ?? 0),
          lines: Number(lines[0]?.cnt ?? 0),
          claims: Number(claims[0]?.cnt ?? 0),
          advs: Number(advs[0]?.cnt ?? 0),
          leaves: Number(leaves[0]?.cnt ?? 0),
          hols: Number(hols[0]?.cnt ?? 0),
        };
      },
      seedResult.companyId,
    );

    expect(rawCounts).toEqual({
      emps: 0,
      batches: 0,
      lines: 0,
      claims: 0,
      advs: 0,
      leaves: 0,
      hols: 0,
    });
  });

  it('supports HR Employee Directory with R2 docs and strict Salary-Line Privacy RBAC', async () => {
    // Non-HR Finance Officer cannot create employees
    const forbiddenCreate = await app.request('/api/v1/hr/employees', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${financeCookie}` },
      body: JSON.stringify({
        department_id: seedResult.departmentIds['OPS']!,
        employee_code: 'EMP-FORBID',
        name: 'Forbidden',
        job_title: 'Tester',
        base_salary: '500.0000',
      }),
    });
    expect(forbiddenCreate.status).toBe(403);

    // HR Lead creates two employees (Khmer + English single-field names)
    const createEmp1 = await app.request('/api/v1/hr/employees', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${hrCookie}` },
      body: JSON.stringify({
        department_id: seedResult.departmentIds['OPS']!,
        employee_code: 'EMP-001',
        name: 'សុខ សំណាង (Sok Samnang)',
        job_title: 'Production Supervisor',
        base_salary: '1200.0000',
        currency_code: 'USD',
        bank_name: 'ABA Bank',
        bank_account_no: '001-234-567',
      }),
    });
    expect(createEmp1.status).toBe(201);
    const emp1 = ((await createEmp1.json()) as { data: { id: string; base_salary: string | null } }).data;
    expect(emp1.base_salary).toBe('1200.0000');

    const createEmp2 = await app.request('/api/v1/hr/employees', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${hrCookie}` },
      body: JSON.stringify({
        department_id: seedResult.departmentIds['FIN']!,
        employee_code: 'EMP-002',
        name: 'ចាន់ ដារ៉ា (Chan Dara)',
        job_title: 'Accountant',
        base_salary: '4065000.0000',
        currency_code: 'KHR',
        bank_name: 'ACLEDA',
        bank_account_no: '888-000-111',
      }),
    });
    expect(createEmp2.status).toBe(201);

    // Presign and download R2 contract & ID docs for EMP-001
    const presignContract = await app.request(`/api/v1/hr/employees/${emp1.id}/documents/presign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${hrCookie}` },
      body: JSON.stringify({
        doc_type: 'CONTRACT',
        file_name: 'employment-contract-emp001.pdf',
        mime_type: 'application/pdf',
        size_bytes: 2048,
        mark_uploaded: true,
      }),
    });
    expect(presignContract.status).toBe(201);
    const presignBody = (await presignContract.json()) as {
      data: { uploadUrl: string; attachment: { storage_key: string } };
    };
    expect(presignBody.data.attachment.storage_key).toContain('/employee/');

    const dlContract = await app.request(
      `/api/v1/hr/employees/${emp1.id}/documents/CONTRACT/download`,
      { headers: { Cookie: `jl_session=${hrCookie}` } },
    );
    expect(dlContract.status).toBe(200);
    const dlBody = (await dlContract.json()) as { data: { downloadUrl: string } };
    expect(dlBody.data.downloadUrl).toContain('local-get');

    // Backend-driven search in Khmer
    const hrSearch = await app.request('/api/v1/hr/employees?q=សំណាង', {
      headers: { Cookie: `jl_session=${hrCookie}` },
    });
    expect(hrSearch.status).toBe(200);
    const hrList = (await hrSearch.json()) as {
      data: Array<{ base_salary: string | null; bank_account_no: string | null; salary_redacted: boolean }>;
      meta: { total: number };
    };
    expect(hrList.meta.total).toBe(1);
    expect(hrList.data[0]?.base_salary).toBe('1200.0000');
    expect(hrList.data[0]?.bank_account_no).toBe('001-234-567');
    expect(hrList.data[0]?.salary_redacted).toBe(false);

    // Finance Officer & Regular Member MUST NOT see base_salary or bank_account_no
    for (const nonHrCookie of [financeCookie, memberCookie]) {
      const listRes = await app.request('/api/v1/hr/employees', {
        headers: { Cookie: `jl_session=${nonHrCookie}` },
      });
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as {
        data: Array<{
          base_salary: string | null;
          bank_name: string | null;
          bank_account_no: string | null;
          salary_redacted: boolean;
        }>;
      };
      expect(listJson.data.length).toBeGreaterThanOrEqual(2);
      for (const row of listJson.data) {
        expect(row.base_salary).toBeNull();
        expect(row.bank_name).toBeNull();
        expect(row.bank_account_no).toBeNull();
        expect(row.salary_redacted).toBe(true);
      }

      const detailRes = await app.request(`/api/v1/hr/employees/${emp1.id}`, {
        headers: { Cookie: `jl_session=${nonHrCookie}` },
      });
      expect(detailRes.status).toBe(200);
      const detailJson = (await detailRes.json()) as {
        data: { base_salary: string | null; bank_account_no: string | null; salary_redacted: boolean };
      };
      expect(detailJson.data.base_salary).toBeNull();
      expect(detailJson.data.bank_account_no).toBeNull();
      expect(detailJson.data.salary_redacted).toBe(true);
    }
  });

  it('compiles Payroll Batch, deducts Cash Advance, locks FX, generates Finance PaymentRequest, and restricts Payroll PDF/XLSX', async () => {
    const empRes = await app.request('/api/v1/hr/employees?q=EMP-001', {
      headers: { Cookie: `jl_session=${hrCookie}` },
    });
    const emp1Id = ((await empRes.json()) as { data: Array<{ id: string }> }).data[0]!.id;

    // Create & approve a CashAdvance for EMP-001 ($200)
    const advCreate = await app.request('/api/v1/hr/cash-advances', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${hrCookie}` },
      body: JSON.stringify({
        employee_id: emp1Id,
        title: 'Salary Advance Nov 2026',
        amount: '200.0000',
        currency_code: 'USD',
      }),
    });
    expect(advCreate.status).toBe(201);
    const advId = ((await advCreate.json()) as { data: { id: string } }).data.id;

    const advApprove = await app.request(`/api/v1/hr/cash-advances/${advId}/approve`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${managerCookie}` },
    });
    expect(advApprove.status).toBe(200);

    // Get EMP-002 (KHR salary 4,065,000 -> 1000.0000 USD at 4065)
    const emp2Res = await app.request('/api/v1/hr/employees?q=EMP-002', {
      headers: { Cookie: `jl_session=${hrCookie}` },
    });
    const emp2Id = ((await emp2Res.json()) as { data: Array<{ id: string }> }).data[0]!.id;

    // HR creates Payroll Batch in USD with allowances & cash advance deduction
    const batchCreate = await app.request('/api/v1/hr/payroll-batches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${hrCookie}` },
      body: JSON.stringify({
        period_year: 2026,
        period_month: 11,
        title: 'បើកប្រាក់ខែ វិច្ឆិកា ២០២៦ / Nov 2026 Payroll',
        currency_code: 'USD',
        lines: [
          {
            employee_id: emp1Id,
            cash_advance_id: advId,
            allowances: '100.0000',
            advance_deductions: '200.0000',
            other_deductions: '0',
          },
          {
            employee_id: emp2Id,
            allowances: '50.0000',
            advance_deductions: '0',
            other_deductions: '25.0000',
          },
        ],
      }),
    });
    expect(batchCreate.status).toBe(201);
    const batch = (
      (await batchCreate.json()) as {
        data: {
          id: string;
          total_base_salary: string;
          total_allowances: string;
          total_deductions: string;
          total_net_amount: string;
          lines: Array<{ net_amount: string }>;
        };
      }
    ).data;

    // EMP-001: 1200 + 100 - 200 = 1100; EMP-002: 1000 + 50 - 25 = 1025; Total = 2125.0000
    expect(batch.total_base_salary).toBe('2200.0000');
    expect(batch.total_allowances).toBe('150.0000');
    expect(batch.total_deductions).toBe('225.0000');
    expect(batch.total_net_amount).toBe('2125.0000');
    expect(batch.lines).toHaveLength(2);

    // Finance Officer CANNOT see payroll lines (403 on /lines, redacted on batch detail)
    const finLinesRes = await app.request(`/api/v1/hr/payroll-batches/${batch.id}/lines`, {
      headers: { Cookie: `jl_session=${financeCookie}` },
    });
    expect(finLinesRes.status).toBe(403);

    const finBatchDetail = await app.request(`/api/v1/hr/payroll-batches/${batch.id}`, {
      headers: { Cookie: `jl_session=${financeCookie}` },
    });
    expect(finBatchDetail.status).toBe(200);
    const finBatchJson = (await finBatchDetail.json()) as {
      data: { total_net_amount: string; lines_redacted: boolean; lines?: unknown[] };
    };
    expect(finBatchJson.data.total_net_amount).toBe('2125.0000');
    expect(finBatchJson.data.lines_redacted).toBe(true);
    expect(finBatchJson.data.lines).toBeUndefined();

    // Regular member cannot view payroll batches at all
    const memberBatchRes = await app.request(`/api/v1/hr/payroll-batches/${batch.id}`, {
      headers: { Cookie: `jl_session=${memberCookie}` },
    });
    expect(memberBatchRes.status).toBe(403);

    // Submit Payroll Batch -> creates consolidated Finance PaymentRequest for Company Manager
    const submitRes = await app.request(`/api/v1/hr/payroll-batches/${batch.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${hrCookie}` },
      body: JSON.stringify({}),
    });
    expect(submitRes.status).toBe(200);
    const submittedBatch = (
      (await submitRes.json()) as {
        data: { status: string; payment_request_id: string | null; base_amount: string };
      }
    ).data;
    expect(submittedBatch.status).toBe('SUBMITTED');
    expect(submittedBatch.payment_request_id).toBeTruthy();
    expect(submittedBatch.base_amount).toBe('2125.0000');

    // Verify linked Finance PaymentRequest is routed to COMPANY_OWNER
    const prRes = await app.request(`/api/v1/requests/${submittedBatch.payment_request_id!}`, {
      headers: { Cookie: `jl_session=${managerCookie}` },
    });
    expect(prRes.status).toBe(200);
    const pr = (
      (await prRes.json()) as {
        data: {
          status: string;
          total_amount: string;
          base_amount: string;
          approval_steps: Array<{ required_role: string; status: string }>;
        };
      }
    ).data;
    expect(pr.status).toBe('PENDING_APPROVAL');
    expect(pr.total_amount).toBe('2125.0000');
    expect(pr.base_amount).toBe('2125.0000');
    expect(pr.approval_steps[0]?.required_role).toBe('COMPANY_OWNER');

    // Verify CashAdvance was automatically settled by payroll deduction
    const advCheck = await app.request('/api/v1/hr/cash-advances?status=SETTLED', {
      headers: { Cookie: `jl_session=${hrCookie}` },
    });
    expect(advCheck.status).toBe(200);
    const advList = (await advCheck.json()) as {
      data: Array<{ id: string; status: string; settled_amount: string; settlement_method: string }>;
    };
    expect(advList.data.some((a) => a.id === advId && a.settled_amount === '200.0000')).toBe(true);

    // Finance Officer CANNOT export Payroll PDF or Excel (403)
    const finPdf = await app.request(`/api/v1/exports/payroll/${batch.id}/pdf`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${financeCookie}` },
    });
    expect(finPdf.status).toBe(403);

    const finXlsx = await app.request(`/api/v1/exports/payroll/${batch.id}/xlsx`, {
      headers: { Cookie: `jl_session=${financeCookie}` },
    });
    expect(finXlsx.status).toBe(403);

    // HR Lead CAN export Payroll Khmer PDF (with embedded NotoSansKhmer & Inter) & ExcelJS
    const hrPdfRes = await app.request(`/api/v1/exports/payroll/${batch.id}/pdf`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${hrCookie}` },
    });
    expect(hrPdfRes.status).toBe(200);
    expect(hrPdfRes.headers.get('content-type')).toBe('application/pdf');
    const pdfBytes = new Uint8Array(await hrPdfRes.arrayBuffer());
    expect(new TextDecoder().decode(pdfBytes.slice(0, 5))).toBe('%PDF-');
    const pdfDoc = await PDFDocument.load(pdfBytes);
    const fontNames = Array.from(pdfDoc.context.enumerateIndirectObjects())
      .map(([, obj]) => obj)
      .filter((obj): obj is PDFDict => obj instanceof PDFDict)
      .map((obj) => String(obj.get(PDFName.of('BaseFont')) ?? ''));
    expect(fontNames.some((n) => n.includes('NotoSansKhmer'))).toBe(true);
    expect(fontNames.some((n) => n.includes('Inter'))).toBe(true);

    const hrXlsxRes = await app.request(`/api/v1/exports/payroll/${batch.id}/xlsx`, {
      headers: { Cookie: `jl_session=${hrCookie}` },
    });
    expect(hrXlsxRes.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await hrXlsxRes.arrayBuffer());
    expect(wb.worksheets.map((s) => s.name)).toEqual(['Payroll Summary', 'Payroll Lines']);
    expect(wb.getWorksheet('Payroll Lines')?.rowCount).toBe(3); // 1 header + 2 staff
  });

  it('handles Expense Claims (FX locking + approval), partial Cash Advances, Leave, Holidays sync, Schedule events & rotatable .ics feed', async () => {
    const empRes = await app.request('/api/v1/hr/employees?q=EMP-001', {
      headers: { Cookie: `jl_session=${hrCookie}` },
    });
    const emp1Id = ((await empRes.json()) as { data: Array<{ id: string }> }).data[0]!.id;

    // 1. Expense Claim in KHR (406,500 KHR -> 100.0000 USD locked)
    const claimRes = await app.request('/api/v1/hr/expense-claims', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${memberCookie}` },
      body: JSON.stringify({
        employee_id: emp1Id,
        title: 'ថ្លៃធ្វើដំណើរ / Site Transport',
        amount: '406500.0000',
        currency_code: 'KHR',
        receipt_doc_key: 'companies/demo/receipts/taxi.jpg',
      }),
    });
    expect(claimRes.status).toBe(201);
    const claim = (
      (await claimRes.json()) as {
        data: { id: string; base_amount: string; exchange_rate_to_base: string };
      }
    ).data;
    expect(claim.exchange_rate_to_base).toBe('4065.000000');
    expect(claim.base_amount).toBe('100.0000');

    const claimApprove = await app.request(`/api/v1/hr/expense-claims/${claim.id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${hrCookie}` },
      body: JSON.stringify({ create_payment_request: true }),
    });
    expect(claimApprove.status).toBe(200);
    const approvedClaim = (
      (await claimApprove.json()) as { data: { status: string; payment_request_id: string | null } }
    ).data;
    expect(approvedClaim.status).toBe('APPROVED');
    expect(approvedClaim.payment_request_id).toBeTruthy();

    // 2. Cash Advance partial + full settlement
    const adv2Create = await app.request('/api/v1/hr/cash-advances', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${memberCookie}` },
      body: JSON.stringify({
        employee_id: emp1Id,
        title: 'Field Trip Advance',
        amount: '150.0000',
        currency_code: 'USD',
      }),
    });
    expect(adv2Create.status).toBe(201);
    const adv2Id = ((await adv2Create.json()) as { data: { id: string } }).data.id;

    await app.request(`/api/v1/hr/cash-advances/${adv2Id}/approve`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${hrCookie}` },
    });

    const partialSettle = await app.request(`/api/v1/hr/cash-advances/${adv2Id}/settle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${financeCookie}` },
      body: JSON.stringify({
        settled_amount: '100.0000',
        settlement_method: 'RECEIPT',
        settlement_note: 'Hotel receipt',
      }),
    });
    expect(partialSettle.status).toBe(200);
    expect(((await partialSettle.json()) as { data: { status: string } }).data.status).toBe(
      'PARTIALLY_SETTLED',
    );

    const finalSettle = await app.request(`/api/v1/hr/cash-advances/${adv2Id}/settle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${financeCookie}` },
      body: JSON.stringify({
        settled_amount: '50.0000',
        settlement_method: 'CASH_RETURN',
      }),
    });
    expect(finalSettle.status).toBe(200);
    expect(((await finalSettle.json()) as { data: { status: string } }).data.status).toBe('SETTLED');

    // 3. Leave Request -> Approve -> feeds into Schedule
    const leaveCreate = await app.request('/api/v1/hr/leave-requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${memberCookie}` },
      body: JSON.stringify({
        employee_id: emp1Id,
        leave_type: 'ANNUAL',
        start_date: '2026-11-20',
        end_date: '2026-11-21',
        reason: 'Family trip',
      }),
    });
    expect(leaveCreate.status).toBe(201);
    const leaveId = ((await leaveCreate.json()) as { data: { id: string } }).data.id;

    const leaveApprove = await app.request(`/api/v1/hr/leave-requests/${leaveId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${hrCookie}` },
      body: JSON.stringify({ note: 'Approved' }),
    });
    expect(leaveApprove.status).toBe(200);

    // 4. Create an Installment due in Nov 2026 so Schedule aggregates all 3 event types
    await runWithTenantDb(
      db.basePrisma,
      async (tx) => {
        const payee = await tx.payee.create({
          data: {
            company_id: seedResult.companyId,
            code: 'SUP-SCHED-01',
            name: 'Schedule Supplier',
            payee_type: 'SUPPLIER',
          },
        });
        await tx.commitment.create({
          data: {
            company_id: seedResult.companyId,
            commitment_no: 'PO-SCHED-001',
            department_id: seedResult.departmentIds['OPS']!,
            payee_id: payee.id,
            title: 'Generator Maintenance',
            subtotal_amount: new Prisma.Decimal('500.0000'),
            total_amount: new Prisma.Decimal('500.0000'),
            currency_code: 'USD',
            exchange_rate_to_base: new Prisma.Decimal('1.000000'),
            base_currency_code: 'USD',
            base_amount: new Prisma.Decimal('500.0000'),
            installments: {
              create: [
                {
                  company_id: seedResult.companyId,
                  sequence_no: 1,
                  title: 'Final Inspection Payment',
                  due_date: new Date('2026-11-22T00:00:00.000Z'),
                  amount: new Prisma.Decimal('500.0000'),
                  base_amount: new Prisma.Decimal('500.0000'),
                  status: 'SCHEDULED',
                },
              ],
            },
          },
        });
      },
      seedResult.companyId,
    );

    // 5. Sync Cambodia Public Holidays + Add Custom Company Holiday
    const syncRes = await app.request('/api/v1/holidays/sync-cambodia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${hrCookie}` },
      body: JSON.stringify({ year: 2026 }),
    });
    expect(syncRes.status).toBe(200);
    const syncJson = (await syncRes.json()) as {
      data: { syncedCount: number; skippedCount: number };
    };
    expect(syncJson.data.syncedCount).toBeGreaterThanOrEqual(10);

    // Idempotent second sync skips already-inserted holidays
    const syncRes2 = await app.request('/api/v1/holidays/sync-cambodia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${hrCookie}` },
      body: JSON.stringify({ year: 2026 }),
    });
    expect(syncRes2.status).toBe(200);
    expect(((await syncRes2.json()) as { data: { syncedCount: number } }).data.syncedCount).toBe(0);

    const customHol = await app.request('/api/v1/holidays', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${hrCookie}` },
      body: JSON.stringify({
        date: '2026-11-26',
        name: 'សិប្បកម្ម JL Annual Founder Day',
        is_public_holiday: false,
        country_code: 'KH',
        is_custom: true,
      }),
    });
    expect(customHol.status).toBe(201);

    // 6. Unified Schedule Events Range Query
    const schedRes = await app.request(
      '/api/v1/schedule/events?start=2026-11-01&end=2026-11-30',
      { headers: { Cookie: `jl_session=${memberCookie}` } },
    );
    expect(schedRes.status).toBe(200);
    const schedJson = (await schedRes.json()) as {
      data: Array<{ event_type: string; title: string }>;
      meta: { counts: { installments: number; leaves: number; holidays: number; total: number } };
    };
    expect(schedJson.meta.counts.installments).toBeGreaterThanOrEqual(1);
    expect(schedJson.meta.counts.leaves).toBeGreaterThanOrEqual(1);
    expect(schedJson.meta.counts.holidays).toBeGreaterThanOrEqual(2); // Nov 9 Independence Day + Nov 26 Custom
    expect(schedJson.data.some((e) => e.title.includes('Final Inspection Payment'))).toBe(true);
    expect(schedJson.data.some((e) => e.title.includes('Sok Samnang'))).toBe(true);
    expect(schedJson.data.some((e) => e.title.includes('Independence Day'))).toBe(true);
    expect(schedJson.data.some((e) => e.title.includes('Tenant B'))).toBe(false);

    // 7. Signed iCal (.ics) Feed & Token Rotation
    const tokenRes = await app.request('/api/v1/schedule/ics-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${memberCookie}` },
      body: JSON.stringify({ rotate: false }),
    });
    expect(tokenRes.status).toBe(200);
    const token1 = ((await tokenRes.json()) as { data: { token: string; version: number } }).data
      .token;

    const icsRes = await app.request(`/api/v1/schedule/feed.ics?token=${encodeURIComponent(token1)}`);
    expect(icsRes.status).toBe(200);
    expect(icsRes.headers.get('content-type')).toContain('text/calendar');
    const icsText = await icsRes.text();
    expect(icsText).toContain('BEGIN:VCALENDAR');
    expect(icsText).toContain('VERSION:2.0');
    expect(icsText).toContain('BEGIN:VEVENT');
    expect(icsText).toContain('Final Inspection Payment');
    expect(icsText).toContain('Independence Day');
    expect(icsText).toContain('END:VCALENDAR');

    // Rotate token -> old token fails (401), new token succeeds (200)
    const rotateRes = await app.request('/api/v1/schedule/ics-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${memberCookie}` },
      body: JSON.stringify({ rotate: true }),
    });
    expect(rotateRes.status).toBe(200);
    const rotated = ((await rotateRes.json()) as { data: { token: string; version: number } }).data;
    expect(rotated.version).toBe(2);

    const oldIcsRes = await app.request(
      `/api/v1/schedule/feed.ics?token=${encodeURIComponent(token1)}`,
    );
    expect(oldIcsRes.status).toBe(401);

    const newIcsRes = await app.request(
      `/api/v1/schedule/feed.ics?token=${encodeURIComponent(rotated.token)}`,
    );
    expect(newIcsRes.status).toBe(200);
  });
});
