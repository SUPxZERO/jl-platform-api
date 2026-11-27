import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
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

describe('M4-API Controls & Integrations', () => {
  let db!: TestDbContext;
  let app: ReturnType<typeof createApp>;
  let seedResult: SeedOutput;

  let adminCookie: string;
  let managerCookie: string;
  let leadCookie: string;
  let memberCookie: string;

  let leadUserId: string;
  let memberUserId: string;

  let companyBId: string;
  let companyBTelegramId: string;
  let companyBImportJobId: string;
  let companyBBatchId: string;
  let companyBLineId: string;
  let companyBChangeOrderId: string;
  let companyBPresetId: string;

  beforeAll(async () => {
    db = await createPgliteTestDb();
    app = createApp(db.basePrisma);
    seedResult = await seedCleanSlate(db.basePrisma);

    const pwHash = await hashPassword(SEED_DEFAULTS.defaultPassword);
    const [leadUser, memberUser] = await Promise.all([
      db.basePrisma.user.create({
        data: {
          email: 'dept-lead@jl.local',
          name: 'Finance Dept Lead',
          password_hash: pwHash,
          totp_enabled: false,
          preferred_locale: 'en',
        },
      }),
      db.basePrisma.user.create({
        data: {
          email: 'staff-member@jl.local',
          name: 'Regular Staff Member',
          password_hash: pwHash,
          totp_enabled: false,
          preferred_locale: 'km',
        },
      }),
    ]);

    leadUserId = leadUser.id;
    memberUserId = memberUser.id;

    await runWithTenantDb(
      db.basePrisma,
      async (tx) => {
        await tx.companyMember.createMany({
          data: [
            {
              company_id: seedResult.companyId,
              user_id: leadUserId,
              department_id: seedResult.departmentIds['FIN']!,
              role: 'DEPARTMENT_LEAD',
              approval_limit_base: new Prisma.Decimal('500.0000'),
              is_active: true,
            },
            {
              company_id: seedResult.companyId,
              user_id: memberUserId,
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

    adminCookie = await loginAs(app, SEED_DEFAULTS.adminEmail, SEED_DEFAULTS.defaultPassword);
    managerCookie = await loginAs(
      app,
      SEED_DEFAULTS.managerEmail,
      SEED_DEFAULTS.defaultPassword,
      SEED_DEFAULTS.managerTotpSecret,
    );
    leadCookie = await loginAs(app, 'dept-lead@jl.local', SEED_DEFAULTS.defaultPassword);
    memberCookie = await loginAs(app, 'staff-member@jl.local', SEED_DEFAULTS.defaultPassword);

    // Seed isolated Company B rows for FORCE ROW LEVEL SECURITY verification
    companyBId = randomUUID();
    await runWithTenantDb(
      db.basePrisma,
      async (tx) => {
        await tx.company.create({
          data: {
            id: companyBId,
            name: 'Company B M4 Isolation',
            legal_name: 'COMPANY B M4 ISOLATION CO., LTD.',
            accent_color: '#111827',
          },
        });
        const deptB = await tx.department.create({
          data: { company_id: companyBId, code: 'FIN', name: 'Finance B' },
        });
        const payeeB = await tx.payee.create({
          data: { company_id: companyBId, code: 'PAY-B1', name: 'Secret Payee B' },
        });
        const commB = await tx.commitment.create({
          data: {
            company_id: companyBId,
            commitment_no: 'PO-B-001',
            department_id: deptB.id,
            payee_id: payeeB.id,
            title: 'Secret Commitment B',
            subtotal_amount: new Prisma.Decimal('1000.0000'),
            tax_amount: new Prisma.Decimal('0.0000'),
            total_amount: new Prisma.Decimal('1000.0000'),
            currency_code: 'USD',
            exchange_rate_to_base: new Prisma.Decimal('1.000000'),
            base_currency_code: 'USD',
            base_amount: new Prisma.Decimal('1000.0000'),
          },
        });

        const tgB = await tx.telegramLink.create({
          data: {
            company_id: companyBId,
            user_id: seedResult.adminUserId,
            telegram_chat_id: '999888777',
            verified_at: new Date(),
          },
        });
        companyBTelegramId = tgB.id;

        const jobB = await tx.importJob.create({
          data: {
            company_id: companyBId,
            entity_type: 'PAYEE',
            filename: 'secret-company-b.csv',
            status: 'PREVIEWED',
          },
        });
        companyBImportJobId = jobB.id;

        const batchB = await tx.bankStatementBatch.create({
          data: {
            company_id: companyBId,
            batch_no: 'BSB-B-001',
            bank_name: 'Secret Bank B',
            filename: 'b.csv',
            total_lines: 1,
            total_amount: new Prisma.Decimal('250.0000'),
          },
        });
        companyBBatchId = batchB.id;

        const lineB = await tx.bankStatementLine.create({
          data: {
            company_id: companyBId,
            batch_id: batchB.id,
            line_no: 1,
            statement_date: new Date('2026-11-20T00:00:00Z'),
            description: 'Secret Company B Transfer',
            amount: new Prisma.Decimal('250.0000'),
            currency_code: 'USD',
          },
        });
        companyBLineId = lineB.id;

        const coB = await tx.changeOrder.create({
          data: {
            company_id: companyBId,
            change_order_no: 'CO-B-001',
            commitment_id: commB.id,
            delta_amount: new Prisma.Decimal('100.0000'),
            delta_base_amount: new Prisma.Decimal('100.0000'),
            currency_code: 'USD',
            exchange_rate_to_base: new Prisma.Decimal('1.000000'),
            base_currency_code: 'USD',
            reason: 'Secret CO B',
          },
        });
        companyBChangeOrderId = coB.id;

        const presetB = await tx.savedFilterPreset.create({
          data: {
            company_id: companyBId,
            user_id: seedResult.adminUserId,
            page_key: 'requests',
            name: 'Secret Preset B',
            query_params_json: { status: 'PENDING_APPROVAL' },
            is_shared: true,
          },
        });
        companyBPresetId = presetB.id;
      },
      companyBId,
    );
  });

  afterAll(async () => {
    await db.close();
  });

  it('enforces Double-Defence FORCE ROW LEVEL SECURITY across all M4 tables', async () => {
    // Layer 2: Database FORCE RLS with jl_app role scoped to Company A cannot see Company B rows
    await runWithTenantDb(
      db.basePrisma,
      async (tx) => {
        expect(await tx.telegramLink.findMany()).toHaveLength(0);
        expect(await tx.importJob.findMany()).toHaveLength(0);
        expect(await tx.bankStatementBatch.findMany()).toHaveLength(0);
        expect(await tx.bankStatementLine.findMany()).toHaveLength(0);
        expect(await tx.changeOrder.findMany()).toHaveLength(0);
        expect(await tx.savedFilterPreset.findMany()).toHaveLength(0);
      },
      seedResult.companyId,
    );

    // Layer 1: tenantPrisma rejects missing context and cross-tenant writes
    await expect(db.tenantPrisma.changeOrder.findMany()).rejects.toThrow(AppError);

    await runWithTenantContext(
      {
        companyId: seedResult.companyId,
        userId: seedResult.adminUserId,
        sessionId: randomUUID(),
        role: 'DEVELOPER_ADMIN',
        departmentId: null,
        approvalLimitBase: '999999.0000',
        ipAddress: null,
      },
      async () => {
        const resImport = await app.request(`/api/v1/imports/${companyBImportJobId}`, {
          headers: { Cookie: `jl_session=${adminCookie}` },
        });
        expect(resImport.status).toBe(404);

        const resCo = await app.request(`/api/v1/change-orders/${companyBChangeOrderId}/approve`, {
          method: 'POST',
          headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        expect(resCo.status).toBe(404);

        const resPreset = await app.request(`/api/v1/filter-presets/${companyBPresetId}`, {
          method: 'DELETE',
          headers: { Cookie: `jl_session=${adminCookie}` },
        });
        expect(resPreset.status).toBe(404);
      },
    );

    // Confirm Company B rows remain intact
    await runWithTenantDb(
      db.basePrisma,
      async (tx) => {
        expect(await tx.telegramLink.findFirst({ where: { id: companyBTelegramId } })).not.toBeNull();
        expect(await tx.bankStatementBatch.findFirst({ where: { id: companyBBatchId } })).not.toBeNull();
        expect(await tx.bankStatementLine.findFirst({ where: { id: companyBLineId } })).not.toBeNull();
      },
      companyBId,
    );
  });

  it('links Telegram accounts via /start token and enforces RBAC + approval_limit_base on inline callbacks with AuditLog', async () => {
    // 1. Check initial status
    const statusBefore = await app.request('/api/v1/telegram/status', {
      headers: { Cookie: `jl_session=${leadCookie}` },
    });
    expect(statusBefore.status).toBe(200);
    const statusJson = (await statusBefore.json()) as { data: { linked: boolean } };
    expect(statusJson.data.linked).toBe(false);

    // 2. Generate link tokens for Dept Lead, Member, and Company Manager
    const [leadTokRes, memberTokRes, mgrTokRes] = await Promise.all([
      app.request('/api/v1/telegram/link-token', {
        method: 'POST',
        headers: { Cookie: `jl_session=${leadCookie}` },
      }),
      app.request('/api/v1/telegram/link-token', {
        method: 'POST',
        headers: { Cookie: `jl_session=${memberCookie}` },
      }),
      app.request('/api/v1/telegram/link-token', {
        method: 'POST',
        headers: { Cookie: `jl_session=${managerCookie}` },
      }),
    ]);
    expect(leadTokRes.status).toBe(200);
    const leadToken = ((await leadTokRes.json()) as { data: { link_token: string } }).data.link_token;
    const memberToken = ((await memberTokRes.json()) as { data: { link_token: string } }).data.link_token;
    const mgrToken = ((await mgrTokRes.json()) as { data: { link_token: string } }).data.link_token;

    // 3. Simulate Telegram /start <token> webhook verification for all three
    const linkWebhook = async (token: string, chatId: number, username: string) =>
      app.request('/api/v1/telegram/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: {
            text: `/start ${token}`,
            chat: { id: chatId, username },
            from: { id: chatId, username },
          },
        }),
      });

    const [link1, link2, link3] = await Promise.all([
      linkWebhook(leadToken, 100101, 'fin_lead'),
      linkWebhook(memberToken, 100102, 'staff_member'),
      linkWebhook(mgrToken, 100103, 'jl_owner'),
    ]);
    expect(((await link1.json()) as { ok: boolean; status: string }).status).toBe('VERIFIED');
    expect(((await link2.json()) as { ok: boolean }).ok).toBe(true);
    expect(((await link3.json()) as { ok: boolean }).ok).toBe(true);

    // 4. Create & submit a $1,200 PaymentRequest (exceeds lead's $500 approval_limit_base)
    const createReqRes = await app.request('/api/v1/requests', {
      method: 'POST',
      headers: {
        Cookie: `jl_session=${adminCookie}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        department_id: seedResult.departmentIds['FIN'],
        title: 'Industrial Packaging Equipment',
        subtotal_amount: '1200.0000',
        tax_amount: '0.0000',
        total_amount: '1200.0000',
        currency_code: 'USD',
      }),
    });
    expect(createReqRes.status).toBe(201);
    const reqId = ((await createReqRes.json()) as { data: { id: string } }).data.id;

    const submitRes = await app.request(`/api/v1/requests/${reqId}/submit`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(submitRes.status).toBe(200);

    // 5a. Member (RBAC forbidden) tries inline approve -> DENIED
    const memberCb = await app.request('/api/v1/telegram/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callback_query: {
          id: 'cb-member-1',
          data: `approve:${reqId}`,
          from: { id: 100102, username: 'staff_member' },
          message: { chat: { id: 100102 } },
        },
      }),
    });
    const memberCbBody = (await memberCb.json()) as { ok: boolean; status: string; reason: string };
    expect(memberCbBody.ok).toBe(false);
    expect(memberCbBody.status).toBe('DENIED');

    // 5b. Dept Lead ($500 limit) tries inline approve on $1,200 request -> DENIED by approval_limit_base
    const leadCb = await app.request('/api/v1/telegram/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callback_query: {
          id: 'cb-lead-1',
          data: `approve:${reqId}`,
          from: { id: 100101, username: 'fin_lead' },
          message: { chat: { id: 100101 } },
        },
      }),
    });
    const leadCbBody = (await leadCb.json()) as { ok: boolean; status: string; reason: string };
    expect(leadCbBody.ok).toBe(false);
    expect(leadCbBody.status).toBe('DENIED');
    expect(leadCbBody.reason).toContain('approval limit');

    // 5c. Company Manager approves step 1 and step 2 via Telegram inline callback
    const mgrCb1 = await app.request('/api/v1/telegram/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callback_query: {
          id: 'cb-mgr-1',
          data: `approve:${reqId}`,
          from: { id: 100103, username: 'jl_owner' },
          message: { chat: { id: 100103 } },
        },
      }),
    });
    expect(((await mgrCb1.json()) as { ok: boolean }).ok).toBe(true);

    const mgrCb2 = await app.request('/api/v1/telegram/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callback_query: {
          id: 'cb-mgr-2',
          data: `approve:${reqId}`,
          from: { id: 100103, username: 'jl_owner' },
          message: { chat: { id: 100103 } },
        },
      }),
    });
    const mgrCb2Body = (await mgrCb2.json()) as { ok: boolean; status: string };
    expect(mgrCb2Body.ok).toBe(true);
    expect(mgrCb2Body.status).toBe('APPROVED');

    // 6. Create another request and test inline Reject callback
    const req2Res = await app.request('/api/v1/requests', {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        department_id: seedResult.departmentIds['FIN'],
        title: 'Test Reject via Telegram',
        subtotal_amount: '250.0000',
        tax_amount: '0.0000',
        total_amount: '250.0000',
        currency_code: 'USD',
      }),
    });
    const req2Id = ((await req2Res.json()) as { data: { id: string } }).data.id;
    await app.request(`/api/v1/requests/${req2Id}/submit`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    const rejectCb = await app.request('/api/v1/telegram/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callback_query: {
          id: 'cb-mgr-reject',
          data: `reject:${req2Id}`,
          from: { id: 100103, username: 'jl_owner' },
          message: { chat: { id: 100103 } },
        },
      }),
    });
    const rejectBody = (await rejectCb.json()) as { ok: boolean; status: string };
    expect(rejectBody.ok).toBe(true);
    expect(rejectBody.status).toBe('REJECTED');

    // Verify AuditLog recorded telegram_callback source
    await runWithTenantDb(
      db.basePrisma,
      async (tx) => {
        const logs = await tx.auditLog.findMany({
          where: { entity_id: reqId, action: 'payment_request.approve' },
        });
        expect(logs.length).toBeGreaterThanOrEqual(1);
        expect((logs[0]!.after_json as Record<string, unknown>)['source']).toBe('telegram_callback');
      },
      seedResult.companyId,
    );

    // 7. Unlink Dept Lead account
    const unlinkRes = await app.request('/api/v1/telegram/unlink', {
      method: 'POST',
      headers: { Cookie: `jl_session=${leadCookie}` },
    });
    expect(((await unlinkRes.json()) as { data: { unlinked: boolean } }).data.unlinked).toBe(true);
  });

  it('previews CSV/XLSX/JSON imports without writing ledger rows, detects duplicates, and commits atomically with FX snapshot', async () => {
    // 1. Preview CSV with duplicate payee code -> zero Payees written, commit blocked
    const dupCsv = [
      'Vendor Code,Vendor Name,Type',
      'VND-100,Khmer Spice Co.,SUPPLIER',
      'VND-100,Duplicate Spice Co.,SUPPLIER',
    ].join('\n');

    const dupPreviewRes = await app.request('/api/v1/imports/preview', {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entity_type: 'PAYEE',
        filename: 'payees-dup.csv',
        source_format: 'CSV',
        csv_text: dupCsv,
        column_mapping: {
          'Vendor Code': 'code',
          'Vendor Name': 'name',
          Type: 'payee_type',
        },
      }),
    });
    expect(dupPreviewRes.status).toBe(201);
    const dupJob = (await dupPreviewRes.json()) as {
      data: { id: string; summary_json: { duplicate_rows: number; error_rows: number } };
    };
    expect(dupJob.data.summary_json.duplicate_rows).toBe(1);
    expect(dupJob.data.summary_json.error_rows).toBe(1);

    // Commit with errors must fail atomically without writing VND-100
    const badCommitRes = await app.request(`/api/v1/imports/${dupJob.data.id}/commit`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(badCommitRes.status).toBe(400);

    await runWithTenantDb(
      db.basePrisma,
      async (tx) => {
        expect(await tx.payee.count()).toBe(0);
      },
      seedResult.companyId,
    );

    // 2. Valid Payees CSV preview -> dry-run creates 0 payees, commit creates 2 payees
    const validPayeeCsv = [
      'Vendor Code,Vendor Name,Type,Bank',
      'VND-001,Phnom Penh Logistics,SUPPLIER,ABA',
      'VND-002,Mekong Packaging,CONTRACTOR,ACLEDA',
    ].join('\n');

    const payeePreviewRes = await app.request('/api/v1/imports/preview', {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entity_type: 'PAYEE',
        filename: 'payees-valid.csv',
        source_format: 'CSV',
        csv_text: validPayeeCsv,
        column_mapping: {
          'Vendor Code': 'code',
          'Vendor Name': 'name',
          Type: 'payee_type',
          Bank: 'bank_name',
        },
      }),
    });
    expect(payeePreviewRes.status).toBe(201);
    const payeeJobId = ((await payeePreviewRes.json()) as { data: { id: string } }).data.id;

    // Still 0 payees before commit
    await runWithTenantDb(
      db.basePrisma,
      async (tx) => {
        expect(await tx.payee.count()).toBe(0);
      },
      seedResult.companyId,
    );

    const payeeCommitRes = await app.request(`/api/v1/imports/${payeeJobId}/commit`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(payeeCommitRes.status).toBe(200);
    const payeeCommitBody = (await payeeCommitRes.json()) as {
      data: { status: string };
      committed_ids: string[];
    };
    expect(payeeCommitBody.data.status).toBe('COMMITTED');
    expect(payeeCommitBody.committed_ids).toHaveLength(2);

    // 3. Create Budget and import BudgetLines via XLSX base64 with KHR FX snapshot
    const budgetRes = await app.request('/api/v1/budgets', {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        department_id: seedResult.departmentIds['OPS'],
        fiscal_year: 2026,
        period_start: '2026-01-01T00:00:00Z',
        period_end: '2026-12-31T23:59:59Z',
        code: 'BUD-OPS-2026',
        name: 'OPS 2026 Budget',
        currency_code: 'USD',
        status: 'APPROVED',
        guardrail_mode: 'HARD_BLOCK',
      }),
    });
    expect(budgetRes.status).toBe(201);
    const budgetId = ((await budgetRes.json()) as { data: { id: string } }).data.id;

    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('BudgetLines');
    sheet.addRow(['category_code', 'name', 'currency_code', 'approved_amount', 'department_code']);
    sheet.addRow(['OPS-PKG', 'Packaging Materials', 'USD', '1000.00', 'OPS']);
    sheet.addRow(['OPS-KHR', 'Local Transport KHR', 'KHR', '4065000.00', 'OPS']);
    const xlsxBytes = new Uint8Array(await wb.xlsx.writeBuffer());
    const xlsxBase64 = Buffer.from(xlsxBytes).toString('base64');

    const blPreviewRes = await app.request('/api/v1/imports/preview', {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entity_type: 'BUDGET_LINE',
        filename: 'ops-lines.xlsx',
        source_format: 'XLSX',
        budget_id: budgetId,
        content_base64: xlsxBase64,
      }),
    });
    expect(blPreviewRes.status).toBe(201);
    const blPreviewBody = (await blPreviewRes.json()) as {
      data: { id: string; summary_json: { total_base_amount: string; valid_rows: number } };
    };
    expect(blPreviewBody.data.summary_json.valid_rows).toBe(2);
    // 1000 USD + (4,065,000 / 4065 = 1000 USD) = 2000.0000 USD
    expect(blPreviewBody.data.summary_json.total_base_amount).toBe('2000.0000');

    const blCommitRes = await app.request(`/api/v1/imports/${blPreviewBody.data.id}/commit`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(blCommitRes.status).toBe(200);

    // List import jobs pagination check
    const listImportsRes = await app.request('/api/v1/imports?page=1&pageSize=10', {
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(listImportsRes.status).toBe(200);
    const listImportsBody = (await listImportsRes.json()) as {
      meta: { tabCounts: { COMMITTED: number; PREVIEWED: number } };
    };
    expect(listImportsBody.meta.tabCounts.COMMITTED).toBe(2);
    expect(listImportsBody.meta.tabCounts.PREVIEWED).toBe(1);
  });

  it('handles Change Orders with budget guardrail re-evaluation and Bank Statement reconciliation matching', async () => {
    // Locate OPS-PKG budget line and VND-001 payee
    let opsPkgLineId = '';
    let payeeId = '';
    await runWithTenantDb(
      db.basePrisma,
      async (tx) => {
        const line = await tx.budgetLine.findFirst({ where: { category_code: 'OPS-PKG' } });
        const payee = await tx.payee.findFirst({ where: { code: 'VND-001' } });
        opsPkgLineId = line!.id;
        payeeId = payee!.id;
      },
      seedResult.companyId,
    );

    // Create commitment for $600 on HARD_BLOCK $1,000 budget line (leaves $400 available)
    const commRes = await app.request('/api/v1/commitments', {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        department_id: seedResult.departmentIds['OPS'],
        budget_line_id: opsPkgLineId,
        payee_id: payeeId,
        title: 'Packaging Supply Contract',
        subtotal_amount: '600.0000',
        tax_amount: '0.0000',
        total_amount: '600.0000',
        currency_code: 'USD',
        installments: [
          {
            title: 'Milestone 1',
            due_date: new Date(Date.now() + 20 * 24 * 3600 * 1000).toISOString(),
            amount: '300.0000',
          },
          {
            title: 'Milestone 2',
            due_date: new Date(Date.now() + 50 * 24 * 3600 * 1000).toISOString(),
            amount: '300.0000',
          },
        ],
      }),
    });
    expect(commRes.status).toBe(201);
    const commitment = (await commRes.json()) as {
      data: { id: string; installments: Array<{ id: string }> };
    };
    const commitmentId = commitment.data.id;
    const installment1Id = commitment.data.installments[0]!.id;

    // 1. Change Order exceeding remaining $400 HARD_BLOCK budget ($450) -> blocked on approve
    const coOverRes = await app.request('/api/v1/change-orders', {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        commitment_id: commitmentId,
        delta_amount: '450.0000',
        reason: 'Extra pallets exceeding budget',
      }),
    });
    expect(coOverRes.status).toBe(201);
    const coOverId = ((await coOverRes.json()) as { data: { id: string } }).data.id;

    const approveOverRes = await app.request(`/api/v1/change-orders/${coOverId}/approve`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(approveOverRes.status).toBe(409);
    const errBody = (await approveOverRes.json()) as { error: { code: string } };
    expect(errBody.error.code).toBe('BUDGET_HARD_BLOCK');

    // 2. Change Order within budget ($200) -> succeeds and updates commitment total to $800
    const coValidRes = await app.request('/api/v1/change-orders', {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        commitment_id: commitmentId,
        delta_amount: '200.0000',
        reason: 'Add additional cartons',
      }),
    });
    expect(coValidRes.status).toBe(201);
    const coValidId = ((await coValidRes.json()) as { data: { id: string } }).data.id;

    const approveValidRes = await app.request(`/api/v1/change-orders/${coValidId}/approve`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(approveValidRes.status).toBe(200);

    const updatedCommRes = await app.request(`/api/v1/commitments/${commitmentId}`, {
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    const updatedComm = (await updatedCommRes.json()) as {
      data: { total_amount: string; base_amount: string };
    };
    expect(updatedComm.data.total_amount).toBe('800.0000');
    expect(updatedComm.data.base_amount).toBe('800.0000');

    // 3. Record a Payment of $300 for Milestone 1, then reconcile via Bank Statement
    const payRes = await app.request('/api/v1/payments', {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        department_id: seedResult.departmentIds['OPS'],
        commitment_id: commitmentId,
        installment_id: installment1Id,
        payee_id: payeeId,
        payment_method: 'ABA',
        paid_at: '2026-11-26T08:00:00Z',
        subtotal_amount: '300.0000',
        tax_amount: '0.0000',
        total_amount: '300.0000',
        currency_code: 'USD',
      }),
    });
    expect(payRes.status).toBe(201);
    const payment = (await payRes.json()) as { data: { id: string; voucher_no: string } };

    const bankCsv = [
      'statement_date,reference,description,amount,currency_code',
      `2026-11-27,ABA-REF-991,"ABA Transfer ${payment.data.voucher_no} Phnom Penh Logistics",300.00,USD`,
      '2026-11-27,BANK-FEE-01,"Monthly Bank Maintenance Fee",12.50,USD',
    ].join('\n');

    const batchRes = await app.request('/api/v1/reconciliation/batches', {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bank_name: 'ABA Bank',
        account_no: '000-123-456',
        filename: 'aba-nov-2026.csv',
        currency_code: 'USD',
        source_format: 'CSV',
        csv_text: bankCsv,
      }),
    });
    expect(batchRes.status).toBe(201);
    const batchBody = (await batchRes.json()) as {
      data: { id: string; total_lines: number };
      lines: Array<{ id: string; amount: string }>;
    };
    expect(batchBody.data.total_lines).toBe(2);
    const line300Id = batchBody.lines[0]!.id;

    // Auto-suggest matching
    const suggestRes = await app.request('/api/v1/reconciliation/suggest', {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ batch_id: batchBody.data.id }),
    });
    expect(suggestRes.status).toBe(200);
    const suggestBody = (await suggestRes.json()) as {
      data: { suggested: number; suggestions: Array<{ line_id: string; suggested_payment_id: string }> };
    };
    expect(suggestBody.data.suggested).toBe(1);
    expect(suggestBody.data.suggestions[0]!.suggested_payment_id).toBe(payment.data.id);

    // Confirm match
    const matchRes = await app.request(`/api/v1/reconciliation/lines/${line300Id}/match`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ payment_id: payment.data.id }),
    });
    expect(matchRes.status).toBe(200);
    const matchBody = (await matchRes.json()) as {
      data: { match_status: string; matched_payment: { bank_reference: string | null } };
    };
    expect(matchBody.data.match_status).toBe('MATCHED');

    // Verify bank_reference was populated on Payment
    await runWithTenantDb(
      db.basePrisma,
      async (tx) => {
        const p = await tx.payment.findUnique({ where: { id: payment.data.id } });
        expect(p?.bank_reference).toBe('ABA-REF-991');
      },
      seedResult.companyId,
    );

    // Verify server-driven pagination & tabCounts
    const linesRes = await app.request(`/api/v1/reconciliation/lines?batch_id=${batchBody.data.id}`, {
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(linesRes.status).toBe(200);
    const linesBody = (await linesRes.json()) as {
      meta: { tabCounts: { MATCHED: number; UNMATCHED: number }; aggregates: { matchedAmount: string } };
    };
    expect(linesBody.meta.tabCounts.MATCHED).toBe(1);
    expect(linesBody.meta.tabCounts.UNMATCHED).toBe(1);
    expect(linesBody.meta.aggregates.matchedAmount).toBe('300.0000');

    // Unmatch works cleanly
    const unmatchRes = await app.request(`/api/v1/reconciliation/lines/${line300Id}/unmatch`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(unmatchRes.status).toBe(200);
    expect(((await unmatchRes.json()) as { data: { match_status: string } }).data.match_status).toBe('UNMATCHED');
  });

  it('computes 3-6 month Cash-Flow Forecast, SavedFilterPresets, and unified Cmd+K Global Search', async () => {
    const now = new Date();
    const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 15));

    // Seed SaaS subscription, Employee + PayrollBatch, Project, and HardwareAsset
    const saasRes = await app.request('/api/v1/it/subscriptions', {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        department_id: seedResult.departmentIds['IT'],
        name: 'Google Workspace Enterprise',
        vendor: 'Google Cloud',
        billing_cycle: 'MONTHLY',
        seat_count: 10,
        cost: '100.0000',
        currency_code: 'USD',
        renewal_date: now.toISOString(),
        auto_renew: true,
        status: 'ACTIVE',
      }),
    });
    expect(saasRes.status).toBe(201);

    const empRes = await app.request('/api/v1/hr/employees', {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        department_id: seedResult.departmentIds['OPS'],
        employee_code: 'EMP-SEARCH-01',
        name: 'Sokha Packaging Supervisor',
        job_title: 'Packaging Lead',
        base_salary: '900.0000',
        currency_code: 'USD',
      }),
    });
    expect(empRes.status).toBe(201);
    const empId = ((await empRes.json()) as { data: { id: string } }).data.id;

    const payrollRes = await app.request('/api/v1/hr/payroll-batches', {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        period_year: nextMonth.getUTCFullYear(),
        period_month: nextMonth.getUTCMonth() + 1,
        department_id: seedResult.departmentIds['OPS'],
        title: 'Next Month Ops Payroll',
        currency_code: 'USD',
        lines: [{ employee_id: empId, allowances: '100.0000' }],
      }),
    });
    expect(payrollRes.status).toBe(201);

    const projRes = await app.request('/api/v1/projects', {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        department_id: seedResult.departmentIds['OPS'],
        name: 'Packaging Line Upgrade',
      }),
    });
    expect(projRes.status).toBe(201);

    const hwRes = await app.request('/api/v1/it/hardware', {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        department_id: seedResult.departmentIds['IT'],
        asset_tag: 'HW-PKG-001',
        category: 'Scanner',
        model_name: 'Zebra Packaging Barcode Scanner',
      }),
    });
    expect(hwRes.status).toBe(201);

    // 1. Forecast in USD (6 months)
    const forecastUsdRes = await app.request('/api/v1/forecast/cash-flow?months=6&currency=USD', {
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(forecastUsdRes.status).toBe(200);
    const forecastUsd = (await forecastUsdRes.json()) as {
      data: {
        months: number;
        display_currency_code: string;
        buckets: Array<{ month: string; total_projected_amount: string }>;
        totals: {
          installments_amount: string;
          saas_renewals_amount: string;
          payroll_amount: string;
          commitments_amount: string;
          total_projected_amount: string;
        };
      };
    };
    expect(forecastUsd.data.months).toBe(6);
    expect(forecastUsd.data.buckets).toHaveLength(6);
    // 6 monthly SaaS renewals * 100 = 600.0000
    expect(forecastUsd.data.totals.saas_renewals_amount).toBe('600.0000');
    // Unpaid installment Milestone 2 = 300.0000
    expect(forecastUsd.data.totals.installments_amount).toBe('300.0000');
    // Unscheduled commitment remainder from +200 CO: (800 - 300 paid) - 300 milestone 2 = 200.0000
    expect(forecastUsd.data.totals.commitments_amount).toBe('200.0000');
    // Planned PayrollBatch = 900 + 100 = 1000.0000
    expect(forecastUsd.data.totals.payroll_amount).toBe('1000.0000');
    // Grand total = 600 + 300 + 200 + 1000 = 2100.0000
    expect(forecastUsd.data.totals.total_projected_amount).toBe('2100.0000');

    // Forecast converted to KHR (rate 4065)
    const forecastKhrRes = await app.request('/api/v1/forecast/cash-flow?months=6&currency=KHR', {
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(forecastKhrRes.status).toBe(200);
    const forecastKhr = (await forecastKhrRes.json()) as {
      data: { display_currency_code: string; totals: { total_projected_amount: string } };
    };
    expect(forecastKhr.data.display_currency_code).toBe('KHR');
    expect(forecastKhr.data.totals.total_projected_amount).toBe('8536500.0000');

    // 2. Saved Filter Presets (personal vs shared & delete permissions)
    const privatePresetRes = await app.request('/api/v1/filter-presets', {
      method: 'POST',
      headers: { Cookie: `jl_session=${leadCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        page_key: 'requests',
        name: 'My Pending Requests',
        query_params_json: { status: 'PENDING_APPROVAL', sortBy: 'created_at' },
        is_shared: false,
      }),
    });
    expect(privatePresetRes.status).toBe(201);
    const privatePresetId = ((await privatePresetRes.json()) as { data: { id: string } }).data.id;

    const sharedPresetRes = await app.request('/api/v1/filter-presets', {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        page_key: 'requests',
        name: 'This Month Paid',
        query_params_json: { status: 'PAID' },
        is_shared: true,
      }),
    });
    expect(sharedPresetRes.status).toBe(201);
    const sharedPresetId = ((await sharedPresetRes.json()) as { data: { id: string } }).data.id;

    // Member sees shared preset but NOT lead's private preset
    const memberPresetsRes = await app.request('/api/v1/filter-presets?page_key=requests', {
      headers: { Cookie: `jl_session=${memberCookie}` },
    });
    expect(memberPresetsRes.status).toBe(200);
    const memberPresetNames = ((await memberPresetsRes.json()) as { data: Array<{ name: string }> }).data.map(
      (p) => p.name,
    );
    expect(memberPresetNames).toContain('This Month Paid');
    expect(memberPresetNames).not.toContain('My Pending Requests');

    // Member cannot delete admin's shared preset
    const forbiddenDel = await app.request(`/api/v1/filter-presets/${sharedPresetId}`, {
      method: 'DELETE',
      headers: { Cookie: `jl_session=${memberCookie}` },
    });
    expect(forbiddenDel.status).toBe(403);

    // Lead can delete their own private preset
    const okDel = await app.request(`/api/v1/filter-presets/${privatePresetId}`, {
      method: 'DELETE',
      headers: { Cookie: `jl_session=${leadCookie}` },
    });
    expect(okDel.status).toBe(200);

    // 3. Unified Cmd+K Global Search across entities
    const searchPkgRes = await app.request('/api/v1/search?q=Packaging', {
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(searchPkgRes.status).toBe(200);
    const searchPkg = (await searchPkgRes.json()) as {
      data: {
        total: number;
        groups: {
          payment_requests: Array<{ title: string }>;
          payees: Array<{ title: string }>;
          employees: Array<{ title: string }>;
          projects: Array<{ title: string }>;
          hardware_assets: Array<{ title: string }>;
          saas_subscriptions: Array<{ title: string }>;
        };
      };
    };
    expect(searchPkg.data.groups.payment_requests.length).toBeGreaterThanOrEqual(1);
    expect(searchPkg.data.groups.payees.length).toBeGreaterThanOrEqual(1);
    expect(searchPkg.data.groups.employees.length).toBeGreaterThanOrEqual(1);
    expect(searchPkg.data.groups.projects.length).toBeGreaterThanOrEqual(1);
    expect(searchPkg.data.groups.hardware_assets.length).toBeGreaterThanOrEqual(1);

    const searchSaasRes = await app.request('/api/v1/search?q=Google', {
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(searchSaasRes.status).toBe(200);
    const searchSaas = (await searchSaasRes.json()) as {
      data: { groups: { saas_subscriptions: Array<{ title: string }> } };
    };
    expect(searchSaas.data.groups.saas_subscriptions).toHaveLength(1);
  });
});
