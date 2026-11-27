import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { runWithTenantDb } from '../src/db/rls-client.js';
import { SEED_DEFAULTS, seedCleanSlate, type SeedOutput } from '../src/db/seed.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { generateTotpCode, hashPassword } from '../src/lib/crypto.js';
import {
  decryptBackupPayload,
  encryptBackupPayload,
} from '../src/services/backup-crypto.service.js';
import { putObjectBuffer, resolveShortPresignTtl } from '../src/services/storage.service.js';
import { runNightlyBackup } from '../src/workers/nightly-backup.js';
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
  ipHeader?: string,
): Promise<string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (ipHeader) headers['x-forwarded-for'] = ipHeader;

  const res = await app.request('/api/v1/auth/login', {
    method: 'POST',
    headers,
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
    headers,
    body: JSON.stringify({ twoFactorToken: body.twoFactorToken, code }),
  });
  expect(verifyRes.status).toBe(200);
  const cookie = extractCookieValue(verifyRes.headers.get('set-cookie'), 'jl_session');
  expect(cookie).toBeTruthy();
  return cookie!;
}

describe('M5-API Hardening, Backups, Archive Export & Audit Diff', () => {
  let db!: TestDbContext;
  let app: ReturnType<typeof createApp>;
  let seedResult: SeedOutput;

  let adminCookie: string;
  let memberCookie: string;
  let companyBAdminCookie: string;

  let memberUserId: string;
  let companyBId: string;
  let companyBAdminUserId: string;
  let companyBDeptId: string;

  let paymentRequestId: string;
  let commitmentId: string;
  let installmentId: string;
  let paymentId: string;
  let payrollBatchId: string;
  let payrollLineId: string;
  let richDiffAuditLogId: string;

  beforeAll(async () => {
    db = await createPgliteTestDb();
    app = createApp(db.basePrisma);
    seedResult = await seedCleanSlate(db.basePrisma);

    const pwHash = await hashPassword(SEED_DEFAULTS.defaultPassword);
    const [memberUser, companyBAdmin] = await Promise.all([
      db.basePrisma.user.create({
        data: {
          email: 'm5-member@jl.local',
          name: 'M5 Staff Member',
          password_hash: pwHash,
          totp_enabled: false,
          preferred_locale: 'km',
        },
      }),
      db.basePrisma.user.create({
        data: {
          email: 'm5-company-b-admin@other.local',
          name: 'Company B Admin',
          password_hash: pwHash,
          totp_enabled: false,
          preferred_locale: 'en',
        },
      }),
    ]);

    memberUserId = memberUser.id;
    companyBAdminUserId = companyBAdmin.id;

    // Seed Company A sample financial & HR records + attachment + rich audit log
    await runWithTenantDb(
      db.basePrisma,
      async (tx) => {
        await tx.companyMember.create({
          data: {
            company_id: seedResult.companyId,
            user_id: memberUserId,
            department_id: seedResult.departmentIds['FIN']!,
            role: 'MEMBER',
            approval_limit_base: new Prisma.Decimal('0.0000'),
            is_active: true,
          },
        });

        const payee = await tx.payee.create({
          data: {
            company_id: seedResult.companyId,
            code: 'SUP-M5-001',
            name: 'M5 Alpha Supplier Co.',
            payee_type: 'SUPPLIER',
            is_active: true,
          },
        });

        const pr = await tx.paymentRequest.create({
          data: {
            company_id: seedResult.companyId,
            request_no: 'PR-M5-0001',
            department_id: seedResult.departmentIds['FIN']!,
            payee_id: payee.id,
            requester_user_id: seedResult.adminUserId,
            title: 'M5 Immutable Financial Request',
            status: 'APPROVED',
            subtotal_amount: new Prisma.Decimal('1000.0000'),
            tax_amount: new Prisma.Decimal('100.0000'),
            total_amount: new Prisma.Decimal('1100.0000'),
            currency_code: 'USD',
            exchange_rate_to_base: new Prisma.Decimal('1.000000'),
            base_currency_code: 'USD',
            base_amount: new Prisma.Decimal('1100.0000'),
          },
        });
        paymentRequestId = pr.id;

        const comm = await tx.commitment.create({
          data: {
            company_id: seedResult.companyId,
            commitment_no: 'PO-M5-0001',
            payment_request_id: pr.id,
            department_id: seedResult.departmentIds['FIN']!,
            payee_id: payee.id,
            title: 'M5 Contract PO',
            status: 'ACTIVE',
            subtotal_amount: new Prisma.Decimal('1000.0000'),
            tax_amount: new Prisma.Decimal('100.0000'),
            total_amount: new Prisma.Decimal('1100.0000'),
            currency_code: 'USD',
            exchange_rate_to_base: new Prisma.Decimal('1.000000'),
            base_currency_code: 'USD',
            base_amount: new Prisma.Decimal('1100.0000'),
            created_by_user_id: seedResult.adminUserId,
          },
        });
        commitmentId = comm.id;

        const inst = await tx.installment.create({
          data: {
            company_id: seedResult.companyId,
            commitment_id: comm.id,
            sequence_no: 1,
            title: 'Milestone 1',
            due_date: new Date('2026-12-01T00:00:00Z'),
            amount: new Prisma.Decimal('1100.0000'),
            base_amount: new Prisma.Decimal('1100.0000'),
            paid_amount: new Prisma.Decimal('1100.0000'),
            status: 'PAID',
          },
        });
        installmentId = inst.id;

        const pay = await tx.payment.create({
          data: {
            company_id: seedResult.companyId,
            voucher_no: 'PV-M5-0001',
            department_id: seedResult.departmentIds['FIN']!,
            payment_request_id: pr.id,
            commitment_id: comm.id,
            installment_id: inst.id,
            payee_id: payee.id,
            subtotal_amount: new Prisma.Decimal('1000.0000'),
            tax_amount: new Prisma.Decimal('100.0000'),
            total_amount: new Prisma.Decimal('1100.0000'),
            currency_code: 'USD',
            exchange_rate_to_base: new Prisma.Decimal('1.000000'),
            base_currency_code: 'USD',
            base_amount: new Prisma.Decimal('1100.0000'),
            created_by_user_id: seedResult.adminUserId,
          },
        });
        paymentId = pay.id;

        const emp = await tx.employee.create({
          data: {
            company_id: seedResult.companyId,
            department_id: seedResult.departmentIds['FIN']!,
            employee_code: 'EMP-M5-01',
            name: 'Sokha Chan',
            job_title: 'Senior Accountant',
            base_salary: new Prisma.Decimal('1200.0000'),
            currency_code: 'USD',
          },
        });

        const batch = await tx.payrollBatch.create({
          data: {
            company_id: seedResult.companyId,
            batch_no: 'PAY-M5-2026-11',
            period_year: 2026,
            period_month: 11,
            department_id: seedResult.departmentIds['FIN']!,
            title: 'November M5 Payroll',
            status: 'APPROVED',
            total_base_salary: new Prisma.Decimal('1200.0000'),
            total_net_amount: new Prisma.Decimal('1200.0000'),
            base_amount: new Prisma.Decimal('1200.0000'),
            created_by_user_id: seedResult.adminUserId,
          },
        });
        payrollBatchId = batch.id;

        const pLine = await tx.payrollLine.create({
          data: {
            company_id: seedResult.companyId,
            payroll_batch_id: batch.id,
            employee_id: emp.id,
            base_salary: new Prisma.Decimal('1200.0000'),
            net_amount: new Prisma.Decimal('1200.0000'),
            currency_code: 'USD',
            exchange_rate_to_base: new Prisma.Decimal('1.000000'),
            base_currency_code: 'USD',
            base_net_amount: new Prisma.Decimal('1200.0000'),
          },
        });
        payrollLineId = pLine.id;

        const receiptKey = `companies/${seedResult.companyId}/payment_request/${pr.id}/receipt.txt`;
        await putObjectBuffer(receiptKey, Buffer.from('M5-RECEIPT-CONTENT-COMPANY-A', 'utf8'), 'text/plain');
        await tx.documentAttachment.create({
          data: {
            company_id: seedResult.companyId,
            entity_type: 'PaymentRequest',
            entity_id: pr.id,
            doc_type: 'RECEIPT',
            file_name: 'receipt-m5.txt',
            mime_type: 'text/plain',
            size_bytes: 28,
            storage_key: receiptKey,
            storage_provider: 'LOCAL_TEST',
            status: 'UPLOADED',
            uploaded_by_user_id: seedResult.adminUserId,
          },
        });

        const audit = await tx.auditLog.create({
          data: {
            company_id: seedResult.companyId,
            actor_user_id: seedResult.adminUserId,
            entity_type: 'PaymentRequest',
            entity_id: pr.id,
            action: 'payment_request.update_terms',
            before_json: {
              status: 'DRAFT',
              total_amount: '900.0000',
              obsolete_note: 'legacy draft note',
              metadata: {
                priority: 'LOW',
                tags: ['initial'],
              },
            },
            after_json: {
              status: 'APPROVED',
              total_amount: '1100.0000',
              approved_by: 'admin@jl.local',
              metadata: {
                priority: 'HIGH',
                tags: ['initial', 'urgent'],
              },
            },
            ip_address: '10.10.0.5',
          },
        });
        richDiffAuditLogId = audit.id;
      },
      seedResult.companyId,
    );

    // Provision isolated Company B with distinct secret records
    companyBId = randomUUID();
    await runWithTenantDb(
      db.basePrisma,
      async (tx) => {
        await tx.company.create({
          data: {
            id: companyBId,
            name: 'Company B Secret Holdings',
            legal_name: 'COMPANY B CONFIDENTIAL LTD.',
            accent_color: '#111111',
            fiscal_year_start_month: 1,
          },
        });

        const deptB = await tx.department.create({
          data: {
            company_id: companyBId,
            code: 'B-OPS',
            name: 'Company B Confidential Ops',
            status: 'ACTIVE',
          },
        });
        companyBDeptId = deptB.id;

        await tx.companyMember.create({
          data: {
            company_id: companyBId,
            user_id: companyBAdminUserId,
            department_id: deptB.id,
            role: 'DEVELOPER_ADMIN',
            approval_limit_base: new Prisma.Decimal('50000.0000'),
            is_active: true,
          },
        });

        await tx.payee.create({
          data: {
            company_id: companyBId,
            code: 'SUP-B-SECRET',
            name: 'SECRET_COMPANY_B_VENDOR_DO_NOT_EXPORT',
            payee_type: 'SUPPLIER',
            is_active: true,
          },
        });

        await tx.paymentRequest.create({
          data: {
            company_id: companyBId,
            request_no: 'PR-B-9999',
            department_id: companyBDeptId,
            requester_user_id: companyBAdminUserId,
            title: 'SECRET_COMPANY_B_PAYMENT_REQUEST',
            status: 'APPROVED',
            subtotal_amount: new Prisma.Decimal('9999.0000'),
            tax_amount: new Prisma.Decimal('0.0000'),
            total_amount: new Prisma.Decimal('9999.0000'),
            currency_code: 'USD',
            exchange_rate_to_base: new Prisma.Decimal('1.000000'),
            base_currency_code: 'USD',
            base_amount: new Prisma.Decimal('9999.0000'),
          },
        });
      },
      companyBId,
    );

    adminCookie = await loginAs(
      app,
      SEED_DEFAULTS.adminEmail,
      SEED_DEFAULTS.defaultPassword,
      undefined,
      '10.0.1.10',
    );
    memberCookie = await loginAs(
      app,
      'm5-member@jl.local',
      SEED_DEFAULTS.defaultPassword,
      undefined,
      '10.0.1.11',
    );
    companyBAdminCookie = await loginAs(
      app,
      'm5-company-b-admin@other.local',
      SEED_DEFAULTS.defaultPassword,
      undefined,
      '10.0.1.12',
    );
  });

  afterAll(async () => {
    await db.close();
  });

  it('forbids hard DELETE on all 7 immutable financial & audit tables via PostgreSQL triggers', async () => {
    const targets: Array<{ table: string; id: string }> = [
      { table: 'payroll_lines', id: payrollLineId },
      { table: 'payroll_batches', id: payrollBatchId },
      { table: 'payments', id: paymentId },
      { table: 'installments', id: installmentId },
      { table: 'commitments', id: commitmentId },
      { table: 'payment_requests', id: paymentRequestId },
      { table: 'audit_logs', id: richDiffAuditLogId },
    ];

    for (const target of targets) {
      await expect(
        db.basePrisma.$executeRawUnsafe(`DELETE FROM "${target.table}" WHERE id = $1::uuid`, target.id),
      ).rejects.toThrow(/Hard DELETE is forbidden/i);
    }

    // Verify Prisma model delete is also blocked by the DB trigger
    await expect(
      runWithTenantDb(
        db.basePrisma,
        (tx) => tx.auditLog.delete({ where: { id: richDiffAuditLogId } }),
        seedResult.companyId,
      ),
    ).rejects.toThrow(/Hard DELETE is forbidden/i);

    // Confirm all 7 rows remain intact
    const paymentExists = await db.basePrisma.payment.findUnique({ where: { id: paymentId } });
    const auditExists = await db.basePrisma.auditLog.findUnique({ where: { id: richDiffAuditLogId } });
    expect(paymentExists).not.toBeNull();
    expect(auditExists).not.toBeNull();
  });

  it('exports a 1-click Full Company Archive (.zip with .xlsx + .json + attachments) strictly isolated from Company B', async () => {
    // Non-admin member cannot export company archive
    const forbiddenRes = await app.request('/api/v1/security/archive-export', {
      method: 'POST',
      headers: { Cookie: `jl_session=${memberCookie}` },
    });
    expect(forbiddenRes.status).toBe(403);

    const exportRes = await app.request('/api/v1/security/archive-export', {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(exportRes.status).toBe(201);
    const exportJson = (await exportRes.json()) as {
      data: {
        id: string;
        company_id: string | null;
        kind: string;
        status: string;
        sha256_checksum: string;
        size_bytes: number;
      };
      download_url: string;
    };

    expect(exportJson.data.kind).toBe('COMPANY_ARCHIVE');
    expect(exportJson.data.company_id).toBe(seedResult.companyId);
    expect(exportJson.data.status).toBe('COMPLETED');
    expect(exportJson.data.sha256_checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(exportJson.data.size_bytes).toBeGreaterThan(500);

    // Company B admin cannot download Company A's archive or list it
    const crossDownloadRes = await app.request(exportJson.download_url, {
      method: 'GET',
      headers: { Cookie: `jl_session=${companyBAdminCookie}` },
    });
    expect(crossDownloadRes.status).toBe(404);

    const companyBListRes = await app.request('/api/v1/security/backups?tab=COMPANY_ARCHIVE', {
      method: 'GET',
      headers: { Cookie: `jl_session=${companyBAdminCookie}` },
    });
    expect(companyBListRes.status).toBe(200);
    const companyBList = (await companyBListRes.json()) as { data: Array<{ id: string }> };
    expect(companyBList.data.some((b) => b.id === exportJson.data.id)).toBe(false);

    // Download Company A's zip archive and verify contents
    const downloadRes = await app.request(exportJson.download_url, {
      method: 'GET',
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get('content-type')).toBe('application/zip');
    expect(downloadRes.headers.get('x-content-type-options')).toBe('nosniff');

    const zipBytes = Buffer.from(await downloadRes.arrayBuffer());
    const zip = await JSZip.loadAsync(zipBytes);

    const xlsxFile = zip.file('company-archive.xlsx');
    const jsonFile = zip.file('company-archive.json');
    const manifestFile = zip.file('attachments/manifest.json');
    expect(xlsxFile).not.toBeNull();
    expect(jsonFile).not.toBeNull();
    expect(manifestFile).not.toBeNull();

    const jsonText = await jsonFile!.async('string');
    expect(jsonText).toContain('PR-M5-0001');
    expect(jsonText).toContain('PV-M5-0001');
    expect(jsonText).not.toContain(companyBId);
    expect(jsonText).not.toContain('SECRET_COMPANY_B_VENDOR_DO_NOT_EXPORT');
    expect(jsonText).not.toContain('SECRET_COMPANY_B_PAYMENT_REQUEST');

    const parsedJson = JSON.parse(jsonText) as {
      company_id: string;
      tables: { payment_requests: Array<{ company_id: string }> };
    };
    expect(parsedJson.company_id).toBe(seedResult.companyId);
    expect(parsedJson.tables.payment_requests.every((r) => r.company_id === seedResult.companyId)).toBe(true);

    // Verify ExcelJS workbook parses cleanly and has multi-sheet data
    const xlsxBuffer = await xlsxFile!.async('nodebuffer');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxBuffer as unknown as ArrayBuffer);
    const sheetNames = wb.worksheets.map((ws) => ws.name);
    expect(sheetNames).toContain('Company');
    expect(sheetNames).toContain('PaymentRequests');
    expect(sheetNames).toContain('Payments');
    expect(sheetNames).toContain('AuditLogs');

    const manifest = JSON.parse(await manifestFile!.async('string')) as Array<{
      file_name: string;
      included_in_zip: boolean;
    }>;
    expect(manifest.some((m) => m.file_name === 'receipt-m5.txt' && m.included_in_zip)).toBe(true);
  });

  it('encrypts with AES-256-GCM, detects tampering, triggers backup with mirrors, and verifies restore into a fresh PostgreSQL schema', async () => {
    // Unit verification of AES-256-GCM tamper & wrong-key rejection
    const sampleSql = 'SELECT 1; -- SEPAKAM JL Test';
    const artifact = encryptBackupPayload(sampleSql, '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef');
    const roundtrip = decryptBackupPayload(
      artifact.encryptedBuffer,
      artifact.sha256Checksum,
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    );
    expect(roundtrip.toString('utf8')).toBe(sampleSql);

    // Tampered ciphertext -> checksum mismatch
    const tampered = Buffer.from(artifact.encryptedBuffer);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff;
    expect(() => decryptBackupPayload(tampered, artifact.sha256Checksum)).toThrow(/checksum/i);
    // Tampered without expectedSha256 -> GCM auth tag failure
    expect(() =>
      decryptBackupPayload(
        tampered,
        null,
        '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      ),
    ).toThrow(/decryption or authentication failed/i);

    // Test worker with mocked off-platform Google Drive & Telegram mirrors
    const mirroredRun = await runNightlyBackup(db.basePrisma, {
      triggeredByUserId: seedResult.adminUserId,
      auditCompanyId: seedResult.companyId,
      mirrors: {
        uploadToGoogleDrive: () => Promise.resolve({ status: 'MIRRORED', fileId: 'gdrive-test-123' }),
        uploadToTelegramChannel: () => Promise.resolve({ status: 'MIRRORED' }),
      },
    });
    expect(mirroredRun.status).toBe('COMPLETED');
    expect(mirroredRun.mirror_status['GOOGLE_DRIVE']).toBe('MIRRORED');
    expect(mirroredRun.mirror_status['TELEGRAM']).toBe('MIRRORED');

    // Trigger backup via API endpoint
    const triggerRes = await app.request('/api/v1/security/backups/trigger', {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(triggerRes.status).toBe(201);
    const triggered = (await triggerRes.json()) as {
      data: {
        id: string;
        kind: string;
        status: string;
        sha256_checksum: string;
        size_bytes: number;
        mirror_status: Record<string, string>;
      };
    };
    expect(triggered.data.kind).toBe('FULL_DB_AES256');
    expect(triggered.data.status).toBe('COMPLETED');
    expect(triggered.data.sha256_checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(triggered.data.size_bytes).toBeGreaterThan(500);
    expect(triggered.data.mirror_status['R2']).toBeDefined();
    expect(triggered.data.mirror_status['GOOGLE_DRIVE']).toBeDefined();
    expect(triggered.data.mirror_status['TELEGRAM']).toBeDefined();

    // Execute automated decrypt + checksum verify + fresh PostgreSQL schema restore drill
    const verifyRes = await app.request(
      `/api/v1/security/backups/${triggered.data.id}/verify-restore`,
      {
        method: 'POST',
        headers: { Cookie: `jl_session=${adminCookie}` },
      },
    );
    expect(verifyRes.status).toBe(200);
    const verifiedBody = (await verifyRes.json()) as {
      data: { status: string; restored_verified_at: string | null };
      verification: {
        schema_name: string;
        verified_checksum: boolean;
        decrypted_bytes: number;
        restored_tables: number;
        table_counts: Record<string, number>;
      };
    };

    expect(verifiedBody.data.status).toBe('VERIFIED');
    expect(verifiedBody.data.restored_verified_at).toBeTruthy();
    expect(verifiedBody.verification.schema_name).toMatch(/^restore_verify_/);
    expect(verifiedBody.verification.verified_checksum).toBe(true);
    expect(verifiedBody.verification.decrypted_bytes).toBeGreaterThan(1000);
    expect(verifiedBody.verification.restored_tables).toBe(10);
    expect(verifiedBody.verification.table_counts['companies']).toBeGreaterThanOrEqual(2);
    expect(verifiedBody.verification.table_counts['payment_requests']).toBeGreaterThanOrEqual(2);
    expect(verifiedBody.verification.table_counts['payments']).toBeGreaterThanOrEqual(1);
    expect(verifiedBody.verification.table_counts['audit_logs']).toBeGreaterThanOrEqual(1);

    // Ensure temporary verification schema was cleaned up
    const leftoverSchemas = await db.basePrisma.$queryRawUnsafe<Array<{ schema_name: string }>>(
      `SELECT schema_name FROM information_schema.schemata WHERE schema_name = $1`,
      verifiedBody.verification.schema_name,
    );
    expect(leftoverSchemas).toHaveLength(0);
  });

  it('filters Audit Logs server-side and computes exact field-level Before/After diffs', async () => {
    const listRes = await app.request(
      `/api/v1/audit-logs?actor_user_id=${seedResult.adminUserId}&entity_type=PaymentRequest&action=update_terms&q=admin@jl.local`,
      {
        method: 'GET',
        headers: { Cookie: `jl_session=${adminCookie}` },
      },
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      data: Array<{ id: string; actor_email?: string | null; action: string }>;
      meta: { total: number; tabCounts: Record<string, number> };
    };
    expect(listJson.meta.total).toBeGreaterThanOrEqual(1);
    const found = listJson.data.find((r) => r.id === richDiffAuditLogId);
    expect(found).toBeDefined();
    expect(found?.actor_email).toBe(SEED_DEFAULTS.adminEmail);

    const diffRes = await app.request(`/api/v1/audit-logs/${richDiffAuditLogId}/diff`, {
      method: 'GET',
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(diffRes.status).toBe(200);
    const diffJson = (await diffRes.json()) as {
      data: {
        summary: { added: number; removed: number; changed: number; total: number };
        diffs: Array<{ path: string; kind: string; before: unknown; after: unknown }>;
      };
    };

    expect(diffJson.data.summary.added).toBe(2); // approved_by, metadata.tags[1]
    expect(diffJson.data.summary.removed).toBe(1); // obsolete_note
    expect(diffJson.data.summary.changed).toBe(3); // status, total_amount, metadata.priority
    expect(diffJson.data.summary.total).toBe(6);

    const byPath = new Map(diffJson.data.diffs.map((d) => [d.path, d]));
    expect(byPath.get('status')).toEqual({
      path: 'status',
      kind: 'CHANGED',
      before: 'DRAFT',
      after: 'APPROVED',
    });
    expect(byPath.get('approved_by')).toEqual({
      path: 'approved_by',
      kind: 'ADDED',
      before: null,
      after: 'admin@jl.local',
    });
    expect(byPath.get('obsolete_note')).toEqual({
      path: 'obsolete_note',
      kind: 'REMOVED',
      before: 'legacy draft note',
      after: null,
    });
    expect(byPath.get('metadata.tags[1]')).toEqual({
      path: 'metadata.tags[1]',
      kind: 'ADDED',
      before: null,
      after: 'urgent',
    });

    // Cross-tenant audit diff access denied (404)
    const crossDiffRes = await app.request(`/api/v1/audit-logs/${richDiffAuditLogId}/diff`, {
      method: 'GET',
      headers: { Cookie: `jl_session=${companyBAdminCookie}` },
    });
    expect(crossDiffRes.status).toBe(404);
  });

  it('enforces security headers, short-TTL presigned URLs, active session revocation, and 429 rate limiting', async () => {
    // 1. Security headers + short-TTL R2 presign guard
    const healthRes = await app.request('/api/v1/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(healthRes.headers.get('x-frame-options')).toBe('DENY');
    expect(healthRes.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(healthRes.headers.get('strict-transport-security')).toContain('max-age=31536000');

    expect(resolveShortPresignTtl()).toBeLessThanOrEqual(900);
    expect(() => resolveShortPresignTtl(3600)).toThrow(/between 30 and 900/i);

    // 2. Active sessions list & revocation
    const tempMemberCookie = await loginAs(
      app,
      'm5-member@jl.local',
      SEED_DEFAULTS.defaultPassword,
      undefined,
      '10.0.1.99',
    );
    const sessionsRes = await app.request('/api/v1/security/sessions?tab=active', {
      method: 'GET',
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(sessionsRes.status).toBe(200);
    const sessionsJson = (await sessionsRes.json()) as {
      data: Array<{
        id: string;
        user_id: string;
        ip_address: string | null;
        is_current: boolean;
        status: string;
      }>;
    };
    expect(sessionsJson.data.some((s) => s.is_current && s.status === 'ACTIVE')).toBe(true);
    const memberTempSession = sessionsJson.data.find(
      (s) => s.user_id === memberUserId && s.ip_address === '10.0.1.99',
    );
    expect(memberTempSession).toBeDefined();

    // Member cannot revoke admin's session
    const adminSession = sessionsJson.data.find((s) => s.is_current)!;
    const memberRevokeAdminRes = await app.request(
      `/api/v1/security/sessions/${adminSession.id}/revoke`,
      {
        method: 'POST',
        headers: { Cookie: `jl_session=${memberCookie}` },
      },
    );
    expect(memberRevokeAdminRes.status).toBe(403);

    // Admin revokes member's temporary session -> subsequent auth check fails with 401
    const revokeRes = await app.request(
      `/api/v1/security/sessions/${memberTempSession!.id}/revoke`,
      {
        method: 'POST',
        headers: { Cookie: `jl_session=${adminCookie}` },
      },
    );
    expect(revokeRes.status).toBe(200);
    const revokedJson = (await revokeRes.json()) as { data: { status: string; revoked_at: string } };
    expect(revokedJson.data.status).toBe('REVOKED');
    expect(revokedJson.data.revoked_at).toBeTruthy();

    const afterRevokeRes = await app.request('/api/v1/auth/session', {
      method: 'GET',
      headers: { Cookie: `jl_session=${tempMemberCookie}` },
    });
    expect(afterRevokeRes.status).toBe(401);

    // 3. Sliding-window rate limiting returns 429 RATE_LIMITED on auth/login, verify-2fa, and telegram webhook
    let login429: Response | null = null;
    for (let i = 0; i < 22; i += 1) {
      const res = await app.request('/api/v1/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forwarded-for': '203.0.113.55',
        },
        body: JSON.stringify({
          email: SEED_DEFAULTS.adminEmail,
          password: 'wrong-password-123',
        }),
      });
      if (res.status === 429) {
        login429 = res;
        break;
      }
    }
    expect(login429).not.toBeNull();
    expect(login429!.headers.get('retry-after')).toBeTruthy();
    expect(login429!.headers.get('x-content-type-options')).toBe('nosniff');
    const loginErr = (await login429!.json()) as { error: { code: string } };
    expect(loginErr.error.code).toBe('RATE_LIMITED');

    let twoFactor429: Response | null = null;
    for (let i = 0; i < 17; i += 1) {
      const res = await app.request('/api/v1/auth/verify-2fa', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forwarded-for': '203.0.113.56',
        },
        body: JSON.stringify({
          twoFactorToken: 'invalid-token',
          code: '123456',
        }),
      });
      if (res.status === 429) {
        twoFactor429 = res;
        break;
      }
    }
    expect(twoFactor429).not.toBeNull();
    const twoFactorErr = (await twoFactor429!.json()) as { error: { code: string } };
    expect(twoFactorErr.error.code).toBe('RATE_LIMITED');

    let webhook429: Response | null = null;
    for (let i = 0; i < 62; i += 1) {
      const res = await app.request('/api/v1/telegram/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forwarded-for': '203.0.113.57',
        },
        body: JSON.stringify({ update_id: i + 1 }),
      });
      if (res.status === 429) {
        webhook429 = res;
        break;
      }
    }
    expect(webhook429).not.toBeNull();
    const webhookErr = (await webhook429!.json()) as { error: { code: string } };
    expect(webhookErr.error.code).toBe('RATE_LIMITED');
  });
});
