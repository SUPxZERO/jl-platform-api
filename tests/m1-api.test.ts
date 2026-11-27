import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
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

describe('M1-API Core & Finance (FX Locking, Budgets, Guardrails, Spend Lifecycle, Exports, RLS)', () => {
  let db!: TestDbContext;
  let app: ReturnType<typeof createApp>;
  let seedResult: SeedOutput;

  let adminCookie: string;
  let managerCookie: string;
  let leadCookie: string;
  let leadUserId: string;

  let companyBId: string;
  let companyBPayeeId: string;
  let companyBRequestId: string;

  beforeAll(async () => {
    db = await createPgliteTestDb();
    app = createApp(db.basePrisma);
    seedResult = await seedCleanSlate(db.basePrisma);

    const pwHash = await hashPassword(SEED_DEFAULTS.defaultPassword);

    // Create a Department Lead in Company A with a $500 approval limit
    const leadUser = await db.basePrisma.user.create({
      data: {
        email: 'lead@jl.local',
        name: 'Finance Dept Lead',
        password_hash: pwHash,
        totp_enabled: false,
        preferred_locale: 'km',
      },
    });
    leadUserId = leadUser.id;

    await runWithTenantDb(
      db.basePrisma,
      async (tx) => {
        await tx.companyMember.create({
          data: {
            company_id: seedResult.companyId,
            user_id: leadUser.id,
            department_id: seedResult.departmentIds['FIN']!,
            role: 'DEPARTMENT_LEAD',
            approval_limit_base: new Prisma.Decimal('500.0000'),
            is_active: true,
          },
        });
      },
      seedResult.companyId,
    );

    // Create isolated Company B with M1 records for RLS verification
    companyBId = randomUUID();
    const userB = await db.basePrisma.user.create({
      data: {
        email: 'owner-b@m1.local',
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
            name: 'Beta Co.',
            legal_name: 'BETA CO., LTD.',
            accent_color: '#1E293B',
            fiscal_year_start_month: 1,
          },
        });
        const deptB = await tx.department.create({
          data: { company_id: companyBId, code: 'B-FIN', name: 'Beta Finance', status: 'ACTIVE' },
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
            approval_limit_base: new Prisma.Decimal('100000.0000'),
            is_active: true,
          },
        });

        const payeeB = await tx.payee.create({
          data: { company_id: companyBId, code: 'SUP-B1', name: 'Secret Vendor B' },
        });
        companyBPayeeId = payeeB.id;

        const reqB = await tx.paymentRequest.create({
          data: {
            company_id: companyBId,
            request_no: 'REQ-B-0001',
            department_id: deptB.id,
            payee_id: payeeB.id,
            requester_user_id: userB.id,
            title: 'Secret Request B',
            status: 'DRAFT',
            subtotal_amount: new Prisma.Decimal('100.0000'),
            tax_amount: new Prisma.Decimal('0.0000'),
            total_amount: new Prisma.Decimal('100.0000'),
            currency_code: 'USD',
            exchange_rate_to_base: new Prisma.Decimal('1.000000'),
            base_currency_code: 'USD',
            base_amount: new Prisma.Decimal('100.0000'),
          },
        });
        companyBRequestId = reqB.id;
      },
      companyBId,
    );

    adminCookie = await loginAs(app, SEED_DEFAULTS.adminEmail, SEED_DEFAULTS.defaultPassword);
    managerCookie = await loginAs(
      app,
      SEED_DEFAULTS.managerEmail,
      SEED_DEFAULTS.defaultPassword,
      SEED_DEFAULTS.managerTotpSecret,
    );
    leadCookie = await loginAs(app, 'lead@jl.local', SEED_DEFAULTS.defaultPassword);
  });

  afterAll(async () => {
    await (db as TestDbContext | undefined)?.close();
  });

  it('enforces Double-Defence RLS on all 13 new M1 tables (Prisma Extension + raw FORCE RLS + API)', async () => {
    // 1. API probe of Company B payee & request returns 404
    const payeeProbe = await app.request(`/api/v1/payees/${companyBPayeeId}`, {
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(payeeProbe.status).toBe(404);

    const reqProbe = await app.request(`/api/v1/requests/${companyBRequestId}`, {
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(reqProbe.status).toBe(404);

    // 2. Layer 1 Prisma Client Extension blocks missing context & cross-tenant access on M1 models
    await expect(db.tenantPrisma.paymentRequest.findMany()).rejects.toThrow(AppError);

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
          db.tenantPrisma.payee.findMany({ where: { company_id: companyBId } }),
        ).rejects.toThrow(/Cross-tenant access denied/);
        await expect(
          db.tenantPrisma.budget.findMany({ where: { company_id: companyBId } }),
        ).rejects.toThrow(/Cross-tenant access denied/);
      },
    );

    // 3. Layer 2 Raw PostgreSQL FORCE RLS under jl_app blocks reads & inserts across all 13 M1 tables
    const m1Tables = [
      'exchange_rate_history',
      'budgets',
      'budget_lines',
      'plan_items',
      'budget_transfers',
      'request_types',
      'payees',
      'payment_requests',
      'approval_steps',
      'commitments',
      'installments',
      'payments',
      'document_attachments',
    ];

    for (const table of m1Tables) {
      const rows = await runWithTenantDb(
        db.basePrisma,
        async (tx) =>
          tx.$queryRawUnsafe<Array<{ id: string }>>(
            `SELECT id FROM "${table}" WHERE company_id = $1::uuid`,
            companyBId,
          ),
        seedResult.companyId,
      );
      expect(rows, `Table ${table} leaked Company B rows`).toHaveLength(0);
    }

    await expect(
      runWithTenantDb(
        db.basePrisma,
        async (tx) => {
          await tx.$executeRaw`
            INSERT INTO "payees" ("company_id", "code", "name")
            VALUES (${companyBId}::uuid, 'HACK-P', 'Cross-Tenant Payee')
          `;
        },
        seedResult.companyId,
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it('supports Dynamic Currency Engine, FX sync with fallback, and immutable FX snapshots on is_base switch', async () => {
    // 1. Add EUR currency & sync FX with manual override
    const createEurRes = await app.request('/api/v1/currencies', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${adminCookie}` },
      body: JSON.stringify({
        code: 'EUR',
        name: 'Euro',
        symbol: '€',
        decimal_places: 2,
        is_base: false,
        is_active: true,
        rate_to_base: '0.920000',
      }),
    });
    expect(createEurRes.status).toBe(201);

    const syncRes = await app.request('/api/v1/currencies/sync-fx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${adminCookie}` },
      body: JSON.stringify({
        manualOverrides: { KHR: '4065.000000' },
        note: 'Daily sync test',
      }),
    });
    expect(syncRes.status).toBe(200);
    const syncBody = (await syncRes.json()) as {
      data: { baseCurrencyCode: string; usedFallback: boolean };
    };
    expect(syncBody.data.baseCurrencyCode).toBe('USD');
    expect(syncBody.data.usedFallback).toBe(true);

    // 2. Create a PaymentRequest in KHR (406,500 KHR @ 4065 = 100.0000 USD)
    const finDeptId = seedResult.departmentIds['FIN']!;
    const reqCreateRes = await app.request('/api/v1/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${adminCookie}` },
      body: JSON.stringify({
        department_id: finDeptId,
        title: 'ការទិញសម្ភារៈការិយាល័យ (FX Lock Test)',
        subtotal_amount: '406500.0000',
        tax_amount: '0.0000',
        total_amount: '406500.0000',
        currency_code: 'KHR',
      }),
    });
    expect(reqCreateRes.status).toBe(201);
    const reqCreated = (await reqCreateRes.json()) as {
      data: {
        id: string;
        currency_code: string;
        exchange_rate_to_base: string;
        base_currency_code: string;
        base_amount: string;
      };
    };
    expect(reqCreated.data.currency_code).toBe('KHR');
    expect(reqCreated.data.exchange_rate_to_base).toBe('4065.000000');
    expect(reqCreated.data.base_currency_code).toBe('USD');
    expect(reqCreated.data.base_amount).toBe('100.0000');

    // 3. Find KHR & USD currency IDs, switch is_base to KHR, then switch back to USD
    const listCurrRes = await app.request('/api/v1/currencies', {
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    const listCurr = (await listCurrRes.json()) as {
      data: Array<{ id: string; code: string; is_base: boolean; rate_to_base: string }>;
    };
    const khrRow = listCurr.data.find((c) => c.code === 'KHR')!;
    const usdRow = listCurr.data.find((c) => c.code === 'USD')!;

    const setKhrBaseRes = await app.request(`/api/v1/currencies/${khrRow.id}/set-base`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(setKhrBaseRes.status).toBe(200);
    const khrBaseBody = (await setKhrBaseRes.json()) as {
      data: { code: string; is_base: boolean; rate_to_base: string };
    };
    expect(khrBaseBody.data.is_base).toBe(true);
    expect(khrBaseBody.data.rate_to_base).toBe('1.000000');

    // Historical PaymentRequest snapshot MUST remain unchanged (USD base, 4065 rate, 100.0000 base_amount)
    const getLockedReqRes = await app.request(`/api/v1/requests/${reqCreated.data.id}`, {
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(getLockedReqRes.status).toBe(200);
    const lockedReq = (await getLockedReqRes.json()) as {
      data: {
        currency_code: string;
        exchange_rate_to_base: string;
        base_currency_code: string;
        base_amount: string;
      };
    };
    expect(lockedReq.data.currency_code).toBe('KHR');
    expect(lockedReq.data.exchange_rate_to_base).toBe('4065.000000');
    expect(lockedReq.data.base_currency_code).toBe('USD');
    expect(lockedReq.data.base_amount).toBe('100.0000');

    // Restore USD as base and restore exact KHR rate 4065 for subsequent tests
    await app.request(`/api/v1/currencies/${usdRow.id}/set-base`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    await app.request(`/api/v1/currencies/${khrRow.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${adminCookie}` },
      body: JSON.stringify({ rate_to_base: '4065.000000', note: 'Restore test rate' }),
    });

    // History endpoint records all changes
    const historyRes = await app.request('/api/v1/currencies/history?currency=KHR', {
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(historyRes.status).toBe(200);
    const historyBody = (await historyRes.json()) as {
      data: Array<{ currency_code: string; source: string }>;
    };
    expect(historyBody.data.some((h) => h.source === 'BASE_SWITCH')).toBe(true);
  });

  it('enforces Budget Guardrails (SOFT_WARNING vs HARD_BLOCK + Emergency Override + BudgetTransfer) and Plan conversion', async () => {
    const finDeptId = seedResult.departmentIds['FIN']!;
    const year = new Date().getUTCFullYear();

    // Create budget with 2 lines: SOFT ($500) and HARD ($1000)
    const budgetRes = await app.request('/api/v1/budgets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${managerCookie}` },
      body: JSON.stringify({
        department_id: finDeptId,
        fiscal_year: year,
        period_start: `${year}-01-01T00:00:00Z`,
        period_end: `${year}-12-31T23:59:59Z`,
        code: `FIN-${year}`,
        name: 'Finance Annual Operating Budget',
        currency_code: 'USD',
        status: 'APPROVED',
        guardrail_mode: 'SOFT_WARNING',
        lines: [
          {
            category_code: 'OFFICE-SOFT',
            name: 'Office Supplies (Soft)',
            approved_amount: '500.0000',
            guardrail_mode: 'SOFT_WARNING',
          },
          {
            category_code: 'EQUIP-HARD',
            name: 'Equipment (Hard)',
            approved_amount: '1000.0000',
            guardrail_mode: 'HARD_BLOCK',
          },
        ],
      }),
    });
    expect(budgetRes.status).toBe(201);
    const budgetBody = (await budgetRes.json()) as {
      data: { id: string; total_approved_amount: string };
    };
    expect(budgetBody.data.total_approved_amount).toBe('1500.0000');

    const linesRes = await app.request(`/api/v1/budget-lines?budget_id=${budgetBody.data.id}`, {
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    const linesBody = (await linesRes.json()) as {
      data: Array<{ id: string; category_code: string; available_base: string }>;
    };
    const softLine = linesBody.data.find((l) => l.category_code === 'OFFICE-SOFT')!;
    const hardLine = linesBody.data.find((l) => l.category_code === 'EQUIP-HARD')!;

    // 1. SOFT_WARNING overrun without justification -> 400; with justification -> 200
    const softReqRes = await app.request('/api/v1/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${leadCookie}` },
      body: JSON.stringify({
        department_id: finDeptId,
        budget_line_id: softLine.id,
        title: 'Urgent Printer Toner Overrun',
        subtotal_amount: '600.0000',
      }),
    });
    expect(softReqRes.status).toBe(201);
    const softReqId = ((await softReqRes.json()) as { data: { id: string } }).data.id;

    const softSubmitFail = await app.request(`/api/v1/requests/${softReqId}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${leadCookie}` },
      body: JSON.stringify({}),
    });
    expect(softSubmitFail.status).toBe(400);

    const softSubmitOk = await app.request(`/api/v1/requests/${softReqId}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${leadCookie}` },
      body: JSON.stringify({ over_budget_justification: 'Quarter-end audit printing surge' }),
    });
    expect(softSubmitOk.status).toBe(200);

    // 2. HARD_BLOCK overrun -> 409 BUDGET_HARD_BLOCK; Lead cannot override (403); Manager overrides -> submit succeeds
    const hardReqRes = await app.request('/api/v1/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${leadCookie}` },
      body: JSON.stringify({
        department_id: finDeptId,
        budget_line_id: hardLine.id,
        title: 'Industrial Packaging Sealer',
        subtotal_amount: '1500.0000',
      }),
    });
    const hardReqId = ((await hardReqRes.json()) as { data: { id: string } }).data.id;

    const hardSubmitBlock = await app.request(`/api/v1/requests/${hardReqId}/submit`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${leadCookie}` },
    });
    expect(hardSubmitBlock.status).toBe(409);
    const hardBlockBody = (await hardSubmitBlock.json()) as { error: { code: string } };
    expect(hardBlockBody.error.code).toBe('BUDGET_HARD_BLOCK');

    // Non-owner override attempt -> 403
    const leadOverrideAttempt = await app.request(
      `/api/v1/requests/${hardReqId}/emergency-override`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${leadCookie}` },
        body: JSON.stringify({ reason: 'Trying to override myself' }),
      },
    );
    expect(leadOverrideAttempt.status).toBe(403);

    // Company Owner grants Emergency Override -> logged & submission succeeds
    const ownerOverrideRes = await app.request(
      `/api/v1/requests/${hardReqId}/emergency-override`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${managerCookie}` },
        body: JSON.stringify({ reason: 'Production line emergency replacement' }),
      },
    );
    expect(ownerOverrideRes.status).toBe(200);

    const hardSubmitAfterOverride = await app.request(`/api/v1/requests/${hardReqId}/submit`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${leadCookie}` },
    });
    expect(hardSubmitAfterOverride.status).toBe(200);

    // 3. Budget Transfer ($200 from SOFT line to HARD line)
    const transferRes = await app.request('/api/v1/budget-transfers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${managerCookie}` },
      body: JSON.stringify({
        from_budget_line_id: softLine.id,
        to_budget_line_id: hardLine.id,
        amount: '200.0000',
        reason: 'Reallocate unused office budget to equipment',
      }),
    });
    expect(transferRes.status).toBe(201);

    // 4. Plan Item -> Convert to Draft Payment Request
    const planRes = await app.request('/api/v1/plan-items', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${leadCookie}` },
      body: JSON.stringify({
        department_id: finDeptId,
        budget_line_id: softLine.id,
        title: 'Q3 Stationary Restock',
        planned_quarter: '2026-Q3',
        estimated_amount: '150.0000',
      }),
    });
    expect(planRes.status).toBe(201);
    const planId = ((await planRes.json()) as { data: { id: string } }).data.id;

    const convertRes = await app.request(`/api/v1/plan-items/${planId}/convert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${leadCookie}` },
      body: JSON.stringify({ tax_invoice_no: 'INV-PLAN-001' }),
    });
    expect(convertRes.status).toBe(201);
    const convertBody = (await convertRes.json()) as {
      data: { planItem: { status: string }; requestId: string };
    };
    expect(convertBody.data.planItem.status).toBe('CONVERTED');
    expect(convertBody.data.requestId).toBeTruthy();
  });

  it('executes full Spend Lifecycle (Required Docs, Approval Limit, Commitment Retention %, Partial/Void/Refund Payments, Dashboard SQL, Khmer PDFs & ExcelJS)', async () => {
    const finDeptId = seedResult.departmentIds['FIN']!;
    const year = new Date().getUTCFullYear();

    // 1. Create RequestType requiring INVOICE attachment + Payee + dedicated BudgetLine ($5,000)
    const rtRes = await app.request('/api/v1/request-types', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${adminCookie}` },
      body: JSON.stringify({
        department_id: finDeptId,
        code: 'CAPEX-PROC',
        name: 'Capital Equipment Procurement',
        requires_attachment: true,
        required_doc_types: ['INVOICE'],
      }),
    });
    expect(rtRes.status).toBe(201);
    const rtId = ((await rtRes.json()) as { data: { id: string } }).data.id;

    const payeeRes = await app.request('/api/v1/payees', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${adminCookie}` },
      body: JSON.stringify({
        code: 'VND-KH-01',
        name: 'ក្រុមហ៊ុន ម៉ាស៊ីនឧស្សាហកម្ម ភ្នំពេញ',
        payee_type: 'SUPPLIER',
        tax_id: 'K001-90123456',
      }),
    });
    expect(payeeRes.status).toBe(201);
    const payeeId = ((await payeeRes.json()) as { data: { id: string } }).data.id;

    const budgetRes = await app.request('/api/v1/budgets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${managerCookie}` },
      body: JSON.stringify({
        department_id: finDeptId,
        fiscal_year: year,
        period_start: `${year}-01-01T00:00:00Z`,
        period_end: `${year}-12-31T23:59:59Z`,
        code: `CAPEX-${year}`,
        name: 'Capex Machinery Budget',
        status: 'APPROVED',
        guardrail_mode: 'HARD_BLOCK',
        lines: [
          {
            category_code: 'MACHINERY',
            name: 'Production Machinery',
            approved_amount: '5000.0000',
          },
        ],
      }),
    });
    expect(budgetRes.status).toBe(201);
    const budgetId = ((await budgetRes.json()) as { data: { id: string } }).data.id;
    const linesRes = await app.request(`/api/v1/budget-lines?budget_id=${budgetId}`, {
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    const machineryLineId = (
      (await linesRes.json()) as { data: Array<{ id: string }> }
    ).data[0]!.id;

    // 2. Create Request with manual tax ($1800 subtotal + $200 tax = $2000 total)
    const reqRes = await app.request('/api/v1/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${leadCookie}` },
      body: JSON.stringify({
        department_id: finDeptId,
        budget_line_id: machineryLineId,
        request_type_id: rtId,
        payee_id: payeeId,
        title: 'ម៉ាស៊ីនវេចខ្ចប់ស្វ័យប្រវត្តិ (Auto Packaging Machine)',
        subtotal_amount: '1800.0000',
        tax_amount: '200.0000',
        total_amount: '2000.0000',
        tax_invoice_no: 'KH-VAT-2026-88',
        currency_code: 'USD',
      }),
    });
    expect(reqRes.status).toBe(201);
    const reqId = ((await reqRes.json()) as { data: { id: string } }).data.id;

    // Submit fails because INVOICE document is not uploaded yet
    const submitNoDoc = await app.request(`/api/v1/requests/${reqId}/submit`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${leadCookie}` },
    });
    expect(submitNoDoc.status).toBe(400);

    // Presign + confirm R2 (LOCAL_TEST fallback) INVOICE attachment
    const presignRes = await app.request('/api/v1/documents/presign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${leadCookie}` },
      body: JSON.stringify({
        entity_type: 'PaymentRequest',
        entity_id: reqId,
        doc_type: 'INVOICE',
        file_name: 'supplier-invoice-88.pdf',
        mime_type: 'application/pdf',
        size_bytes: 24500,
      }),
    });
    expect(presignRes.status).toBe(201);
    const presignBody = (await presignRes.json()) as {
      data: { attachment: { id: string }; uploadUrl: string; storageProvider: string };
    };
    expect(presignBody.data.uploadUrl).toContain('key=');

    const confirmDocRes = await app.request(
      `/api/v1/documents/${presignBody.data.attachment.id}/confirm`,
      { method: 'POST', headers: { Cookie: `jl_session=${leadCookie}` } },
    );
    expect(confirmDocRes.status).toBe(200);

    // Now submit succeeds!
    const submitOk = await app.request(`/api/v1/requests/${reqId}/submit`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${leadCookie}` },
    });
    expect(submitOk.status).toBe(200);

    // 3. Server-enforced approval limit: Lead ($500 limit) blocked from approving $2000 request (403)
    const leadApproveAttempt = await app.request(`/api/v1/requests/${reqId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${leadCookie}` },
      body: JSON.stringify({ note: 'Over my limit' }),
    });
    expect(leadApproveAttempt.status).toBe(403);

    // Manager ($500k limit) approves Step 1 & Step 2 -> APPROVED
    const mgrStep1 = await app.request(`/api/v1/requests/${reqId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${managerCookie}` },
      body: JSON.stringify({ note: 'Step 1 OK' }),
    });
    expect(mgrStep1.status).toBe(200);
    const mgrStep2 = await app.request(`/api/v1/requests/${reqId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${managerCookie}` },
      body: JSON.stringify({ note: 'Final approval' }),
    });
    expect(mgrStep2.status).toBe(200);
    expect(((await mgrStep2.json()) as { data: { status: string } }).data.status).toBe('APPROVED');

    // Check status-aware Available before Commitment: 5000 - 0 committed - 2000 approvedNotCommitted = 3000
    const beforeCommitLine = (
      (await (
        await app.request(`/api/v1/budget-lines?budget_id=${budgetId}`, {
          headers: { Cookie: `jl_session=${adminCookie}` },
        })
      ).json()) as {
        data: Array<{
          approved_not_committed_base: string;
          committed_base: string;
          available_base: string;
        }>;
      }
    ).data[0]!;
    expect(beforeCommitLine.approved_not_committed_base).toBe('2000.0000');
    expect(beforeCommitLine.available_base).toBe('3000.0000');

    // 4. Create Commitment with 10% retention + 2 explicit installments (1 overdue, 1 retention release)
    const pastDue = new Date(Date.now() - 5 * 86400000).toISOString();
    const futureDue = new Date(Date.now() + 30 * 86400000).toISOString();

    const commitRes = await app.request('/api/v1/commitments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${managerCookie}` },
      body: JSON.stringify({
        payment_request_id: reqId,
        payee_id: payeeId,
        retention_percent: '10.00',
        installments: [
          {
            title: 'Delivery & Installation (90%)',
            due_date: pastDue,
            percentage: '90.00',
            amount: '1800.0000',
          },
          {
            title: 'Retention Release (10%)',
            due_date: futureDue,
            percentage: '10.00',
            amount: '200.0000',
            is_retention_release: true,
          },
        ],
      }),
    });
    expect(commitRes.status).toBe(201);
    const commitData = (
      await commitRes.json()
    ) as {
      data: {
        id: string;
        retention_amount: string;
        installments: Array<{ id: string; status: string }>;
      };
    };
    expect(commitData.data.retention_amount).toBe('200.0000');
    expect(commitData.data.installments[0]!.status).toBe('OVERDUE');

    // After commitment: approved_not_committed = 0, committed = 2000, available = 3000, remainingToPay = 2000
    const afterCommitLine = (
      (await (
        await app.request(`/api/v1/budget-lines?budget_id=${budgetId}`, {
          headers: { Cookie: `jl_session=${adminCookie}` },
        })
      ).json()) as {
        data: Array<{
          approved_not_committed_base: string;
          committed_base: string;
          available_base: string;
          remaining_to_pay_base: string;
        }>;
      }
    ).data[0]!;
    expect(afterCommitLine.approved_not_committed_base).toBe('0.0000');
    expect(afterCommitLine.committed_base).toBe('2000.0000');
    expect(afterCommitLine.available_base).toBe('3000.0000');
    expect(afterCommitLine.remaining_to_pay_base).toBe('2000.0000');

    // 5. Partial payment ($800) + mistake payment ($500) -> Void mistake -> Refund ($100)
    const pay1Res = await app.request('/api/v1/payments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${managerCookie}` },
      body: JSON.stringify({
        commitment_id: commitData.data.id,
        installment_id: commitData.data.installments[0]!.id,
        payment_method: 'ABA',
        bank_reference: 'ABA-TXN-1001',
        subtotal_amount: '800.0000',
        tax_invoice_no: 'KH-VAT-2026-88',
      }),
    });
    expect(pay1Res.status).toBe(201);
    const pay1Id = ((await pay1Res.json()) as { data: { id: string } }).data.id;

    const payWrongRes = await app.request('/api/v1/payments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${managerCookie}` },
      body: JSON.stringify({
        commitment_id: commitData.data.id,
        installment_id: commitData.data.installments[0]!.id,
        subtotal_amount: '500.0000',
      }),
    });
    expect(payWrongRes.status).toBe(201);
    const payWrongId = ((await payWrongRes.json()) as { data: { id: string } }).data.id;

    const voidRes = await app.request(`/api/v1/payments/${payWrongId}/void`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${managerCookie}` },
      body: JSON.stringify({ reason: 'Duplicate bank transfer entry' }),
    });
    expect(voidRes.status).toBe(200);

    // Refund $100 against pay1
    const refundRes = await app.request('/api/v1/payments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `jl_session=${managerCookie}` },
      body: JSON.stringify({
        payment_type: 'REFUND',
        parent_payment_id: pay1Id,
        subtotal_amount: '100.0000',
        description: 'Supplier partial rebate',
      }),
    });
    expect(refundRes.status).toBe(201);

    // Net paid on commitment = 800 - 100 = 700 (voided $500 excluded); RemainingToPay = 2000 - 700 = 1300
    const commCheckRes = await app.request(`/api/v1/commitments/${commitData.data.id}`, {
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    const commCheck = (await commCheckRes.json()) as {
      data: { paid_base_amount: string; remaining_to_pay_base: string; status: string };
    };
    expect(commCheck.data.paid_base_amount).toBe('700.0000');
    expect(commCheck.data.remaining_to_pay_base).toBe('1300.0000');
    expect(commCheck.data.status).toBe('PARTIALLY_PAID');

    // 6. Dashboard Overview SQL Aggregations (All Departments & Display Currency KHR)
    const dashAllRes = await app.request(`/api/v1/dashboard/overview?dept=all&fiscalYear=${year}`, {
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(dashAllRes.status).toBe(200);
    const dashAll = (await dashAllRes.json()) as {
      data: {
        kpis: {
          totalBudget: string;
          committed: string;
          actualPaid: string;
          availableBalance: string;
        };
        monthlySeries: Array<{ month: number }>;
        spendByDepartment: Array<{ departmentCode: string }>;
        actionQueue: {
          pendingApprovals: Array<{ id: string }>;
          overdueInstallments: Array<{ id: string }>;
        };
      };
    };
    expect(dashAll.data.kpis.totalBudget).toBe('6500.0000');
    expect(dashAll.data.kpis.committed).toBe('2000.0000');
    expect(dashAll.data.kpis.actualPaid).toBe('700.0000');
    expect(dashAll.data.kpis.availableBalance).toBe('4500.0000');
    expect(dashAll.data.monthlySeries).toHaveLength(12);
    expect(dashAll.data.spendByDepartment.some((d) => d.departmentCode === 'FIN')).toBe(true);
    expect(dashAll.data.actionQueue.pendingApprovals.length).toBeGreaterThanOrEqual(1);
    expect(dashAll.data.actionQueue.overdueInstallments.length).toBeGreaterThanOrEqual(1);

    // KHR display currency toggle
    const dashKhrRes = await app.request(
      `/api/v1/dashboard/overview?dept=FIN&currency=KHR&fiscalYear=${year}`,
      { headers: { Cookie: `jl_session=${adminCookie}` } },
    );
    expect(dashKhrRes.status).toBe(200);
    const dashKhr = (await dashKhrRes.json()) as {
      data: { displayCurrencyCode: string; kpis: { committed: string } };
    };
    expect(dashKhr.data.displayCurrencyCode).toBe('KHR');
    expect(dashKhr.data.kpis.committed).toBe('8130000.0000'); // 2000 * 4065

    // 7. Khmer Payment Voucher PDF & Purchase Order PDF (embedded Noto Sans Khmer + Inter + QR)
    const voucherPdfRes = await app.request(`/api/v1/exports/vouchers/${pay1Id}/pdf`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(voucherPdfRes.status).toBe(200);
    expect(voucherPdfRes.headers.get('content-type')).toBe('application/pdf');
    const voucherBuf = Buffer.from(await voucherPdfRes.arrayBuffer());
    expect(voucherBuf.toString('latin1').startsWith('%PDF-')).toBe(true);
    const parsedVoucher = await PDFDocument.load(voucherBuf);
    const voucherObjs = Array.from(parsedVoucher.context.enumerateIndirectObjects())
      .map(([, o]) => o.toString())
      .join('\n');
    expect(voucherObjs).toContain(PDFName.of('NotoSansKhmer-Bold').toString());
    expect(voucherObjs).toContain(PDFName.of('Inter-Bold').toString());

    const poPdfRes = await app.request(
      `/api/v1/exports/commitments/${commitData.data.id}/pdf`,
      { method: 'POST', headers: { Cookie: `jl_session=${adminCookie}` } },
    );
    expect(poPdfRes.status).toBe(200);
    expect(Buffer.from(await poPdfRes.arrayBuffer()).toString('latin1').startsWith('%PDF-')).toBe(
      true,
    );

    // 8. ExcelJS Multi-Sheet .xlsx Workbook Export
    const xlsxRes = await app.request(`/api/v1/exports/finance.xlsx?fiscalYear=${year}`, {
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(xlsxRes.status).toBe(200);
    const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxBuf as unknown as ArrayBuffer);
    const sheetNames = wb.worksheets.map((ws) => ws.name);
    expect(sheetNames).toEqual(['Summary', 'Requests', 'Installments', 'Payments']);
    expect(wb.getWorksheet('Payments')!.rowCount).toBeGreaterThanOrEqual(4);

    // Prevent unused lint warning on leadUserId
    expect(leadUserId).toBeTruthy();
  });
});
