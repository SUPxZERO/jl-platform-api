import { randomUUID } from 'node:crypto';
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
  companyId?: string,
): Promise<string> {
  const res = await app.request('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, ...(companyId ? { companyId } : {}) }),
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

describe('M3-API IT, Projects/WBS, Gantt/Kanban & Schema-Driven Admin Studio', () => {
  let db!: TestDbContext;
  let app: ReturnType<typeof createApp>;
  let seedResult: SeedOutput;

  let adminCookie: string;
  let managerCookie: string;
  let memberCookie: string;

  let companyBId: string;
  let companyBSaasId: string;
  let companyBDomainId: string;
  let companyBHardwareId: string;
  let companyBTicketId: string;
  let companyBProjectId: string;
  let companyBApprovalRuleId: string;
  let companyBSeqId: string;

  beforeAll(async () => {
    db = await createPgliteTestDb();
    app = createApp(db.basePrisma);
    seedResult = await seedCleanSlate(db.basePrisma);

    const pwHash = await hashPassword(SEED_DEFAULTS.defaultPassword);
    const memberUser = await db.basePrisma.user.create({
      data: {
        email: 'ops-member@jl.local',
        name: 'Ops Member',
        password_hash: pwHash,
        totp_enabled: false,
        preferred_locale: 'km',
      },
    });

    await runWithTenantDb(
      db.basePrisma,
      async (tx) => {
        await tx.companyMember.create({
          data: {
            company_id: seedResult.companyId,
            user_id: memberUser.id,
            department_id: seedResult.departmentIds['OPS']!,
            role: 'MEMBER',
            approval_limit_base: new Prisma.Decimal('0.0000'),
            is_active: true,
          },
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
    memberCookie = await loginAs(app, 'ops-member@jl.local', SEED_DEFAULTS.defaultPassword);

    // Seed isolated Company B rows directly for RLS verification
    companyBId = randomUUID();
    await runWithTenantDb(
      db.basePrisma,
      async (tx) => {
        await tx.company.create({
          data: {
            id: companyBId,
            name: 'Company B Isolation Test',
            legal_name: 'COMPANY B ISOLATION CO., LTD.',
            accent_color: '#0F172A',
          },
        });
        const deptB = await tx.department.create({
          data: {
            company_id: companyBId,
            code: 'IT',
            name: 'IT B',
          },
        });
        const saasB = await tx.saasSubscription.create({
          data: {
            company_id: companyBId,
            department_id: deptB.id,
            name: 'Secret SaaS B',
            vendor: 'Vendor B',
            cost: new Prisma.Decimal('99.0000'),
            currency_code: 'USD',
            exchange_rate_to_base: new Prisma.Decimal('1.000000'),
            base_currency_code: 'USD',
            base_cost: new Prisma.Decimal('99.0000'),
            renewal_date: new Date('2026-12-15T00:00:00.000Z'),
          },
        });
        companyBSaasId = saasB.id;

        const domainB = await tx.domainSslAsset.create({
          data: {
            company_id: companyBId,
            department_id: deptB.id,
            domain_name: 'secret-company-b.com',
            registrar: 'Cloudflare',
            domain_expiry_date: new Date('2026-12-20T00:00:00.000Z'),
            cost: new Prisma.Decimal('15.0000'),
            base_cost: new Prisma.Decimal('15.0000'),
          },
        });
        companyBDomainId = domainB.id;

        const hwB = await tx.hardwareAsset.create({
          data: {
            company_id: companyBId,
            department_id: deptB.id,
            asset_tag: 'B-LAP-001',
            category: 'LAPTOP',
            model_name: 'ThinkPad B',
          },
        });
        companyBHardwareId = hwB.id;

        const ticketB = await tx.itTicketRequest.create({
          data: {
            company_id: companyBId,
            ticket_no: 'IT-B-0001',
            department_id: deptB.id,
            requester_user_id: seedResult.adminUserId,
            title: 'Secret Ticket B',
            request_kind: 'SUPPORT',
          },
        });
        companyBTicketId = ticketB.id;

        await tx.inAppNotification.create({
          data: {
            company_id: companyBId,
            category: 'IT_RENEWAL_ALERT',
            entity_type: 'SaasSubscription',
            entity_id: saasB.id,
            dedupe_key: `b:${saasB.id}`,
            title: 'Secret Alert B',
            message: 'Secret Alert B',
          },
        });

        const prjB = await tx.project.create({
          data: {
            company_id: companyBId,
            project_no: 'PRJ-B-0001',
            department_id: deptB.id,
            name: 'Secret Project B',
          },
        });
        companyBProjectId = prjB.id;

        const phaseB = await tx.projectPhase.create({
          data: {
            company_id: companyBId,
            project_id: prjB.id,
            name: 'Phase B',
          },
        });
        await tx.projectActivity.create({
          data: {
            company_id: companyBId,
            project_id: prjB.id,
            phase_id: phaseB.id,
            name: 'Activity B',
          },
        });
        await tx.riskItem.create({
          data: {
            company_id: companyBId,
            project_id: prjB.id,
            title: 'Risk B',
          },
        });

        const ruleB = await tx.approvalRule.create({
          data: {
            company_id: companyBId,
            name: 'Rule B',
            steps_json: [{ step_order: 1, required_role: 'COMPANY_OWNER' }],
          },
        });
        companyBApprovalRuleId = ruleB.id;

        const seqB = await tx.numberingSequence.create({
          data: {
            company_id: companyBId,
            entity_type: 'PROJECT',
            prefix: 'PRJB',
          },
        });
        companyBSeqId = seqB.id;

        await tx.rolePolicy.create({
          data: {
            company_id: companyBId,
            role: 'MEMBER',
            display_name: 'Member B',
          },
        });
      },
      companyBId,
    );
  });

  afterAll(async () => {
    await db.close();
  });

  it('enforces FORCE ROW LEVEL SECURITY and Layer-1 Prisma isolation on all M3 tables', async () => {
    await runWithTenantDb(
      db.basePrisma,
      async (tx) => {
        const [
          saas,
          domains,
          hw,
          tickets,
          alerts,
          projects,
          phases,
          activities,
          risks,
          rules,
          seqs,
          policies,
        ] = await Promise.all([
          tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM saas_subscriptions`,
          tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM domain_ssl_assets`,
          tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM hardware_assets`,
          tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM it_ticket_requests`,
          tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM in_app_notifications`,
          tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM projects`,
          tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM project_phases`,
          tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM project_activities`,
          tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM risk_items`,
          tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM approval_rules`,
          tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM numbering_sequences`,
          tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM role_policies`,
        ]);

        expect(saas.some((r) => r.id === companyBSaasId)).toBe(false);
        expect(domains.some((r) => r.id === companyBDomainId)).toBe(false);
        expect(hw.some((r) => r.id === companyBHardwareId)).toBe(false);
        expect(tickets.some((r) => r.id === companyBTicketId)).toBe(false);
        expect(alerts.length).toBe(0);
        expect(projects.some((r) => r.id === companyBProjectId)).toBe(false);
        expect(phases.length).toBe(0);
        expect(activities.length).toBe(0);
        expect(risks.length).toBe(0);
        expect(rules.some((r) => r.id === companyBApprovalRuleId)).toBe(false);
        expect(seqs.some((r) => r.id === companyBSeqId)).toBe(false);
        expect(policies.length).toBe(0);
      },
      seedResult.companyId,
    );

    await runWithTenantContext(
      {
        companyId: seedResult.companyId,
        userId: seedResult.adminUserId,
        sessionId: 'rls-test',
        role: 'DEVELOPER_ADMIN',
        departmentId: seedResult.departmentIds['IT']!,
        approvalLimitBase: '1000000.0000',
        ipAddress: '127.0.0.1',
      },
      async () => {
        await expect(
          db.tenantPrisma.project.findMany({ where: { company_id: companyBId } }),
        ).rejects.toThrowError(AppError);
      },
    );
  });

  it('manages IT SaaS, Domains/SSL, Hardware linked to Employee & PO, IT Ticket -> Finance routing, Schedule sync & 30/14/7/1-day alerts without spam', async () => {
    // 1. Create SaaS subscription expiring on 2026-12-27
    const saasRes = await app.request('/api/v1/it/subscriptions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${adminCookie}`,
      },
      body: JSON.stringify({
        name: 'Figma Enterprise / គណនី Figma',
        vendor: 'Figma',
        billing_cycle: 'ANNUAL',
        seat_count: 15,
        cost: '1200.0000',
        currency_code: 'USD',
        renewal_date: '2026-12-27T00:00:00.000Z',
        auto_renew: true,
      }),
    });
    expect(saasRes.status).toBe(201);
    const saasBody = (await saasRes.json()) as { data: { id: string; base_cost: string } };
    expect(saasBody.data.base_cost).toBe('1200.0000');

    // 2. Create Domain/SSL expiring on 2026-12-10 (domain) & 2026-12-03 (SSL)
    const domainRes = await app.request('/api/v1/it/domains', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${adminCookie}`,
      },
      body: JSON.stringify({
        domain_name: 'sepakam-jl.com',
        registrar: 'Cloudflare Registrar',
        domain_expiry_date: '2026-12-10T00:00:00.000Z',
        ssl_expiry_date: '2026-12-03T00:00:00.000Z',
        cost: '25.0000',
        currency_code: 'USD',
      }),
    });
    expect(domainRes.status).toBe(201);

    // 3. Verify GET /api/v1/schedule/events includes SAAS_RENEWAL, DOMAIN_EXPIRY, and SSL_EXPIRY
    const schedRes = await app.request(
      '/api/v1/schedule/events?start=2026-12-01&end=2026-12-31',
      {
        headers: { Cookie: `jl_session=${adminCookie}` },
      },
    );
    expect(schedRes.status).toBe(200);
    const schedBody = (await schedRes.json()) as {
      data: Array<{ event_type: string; title: string }>;
      meta: {
        counts: { saas_renewals: number; domain_expiries: number; ssl_expiries: number };
      };
    };
    expect(schedBody.meta.counts.saas_renewals).toBe(1);
    expect(schedBody.meta.counts.domain_expiries).toBe(1);
    expect(schedBody.meta.counts.ssl_expiries).toBe(1);
    expect(schedBody.data.some((e) => e.event_type === 'SAAS_RENEWAL')).toBe(true);
    expect(schedBody.data.some((e) => e.event_type === 'DOMAIN_EXPIRY')).toBe(true);
    expect(schedBody.data.some((e) => e.event_type === 'SSL_EXPIRY')).toBe(true);

    // 4. Test 30 / 14 / 7 / 1-day Renewal Alert Worker & zero duplicate spam
    // On 2026-12-02:
    // - SSL (2026-12-03) -> 1 day -> 1d bucket
    // - Domain (2026-12-10) -> 8 days -> 14d bucket
    // - SaaS (2026-12-27) -> 25 days -> 30d bucket
    const check1 = await app.request('/api/v1/it/alerts/check-renewals', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${adminCookie}`,
      },
      body: JSON.stringify({ reference_date: '2026-12-02' }),
    });
    expect(check1.status).toBe(200);
    const c1Body = (await check1.json()) as {
      data: {
        dispatched_count: number;
        skipped_duplicates: number;
        alerts: Array<{ id: string; alert_threshold_days: number; entity_type: string }>;
      };
    };
    expect(c1Body.data.dispatched_count).toBe(3);
    expect(c1Body.data.skipped_duplicates).toBe(0);
    const thresholds1 = c1Body.data.alerts.map((a) => a.alert_threshold_days).sort((a, b) => a - b);
    expect(thresholds1).toEqual([1, 14, 30]);

    // Re-run on same day -> 0 dispatched, 3 skipped_duplicates (no spam!)
    const checkDup = await app.request('/api/v1/it/alerts/check-renewals', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${adminCookie}`,
      },
      body: JSON.stringify({ reference_date: '2026-12-02' }),
    });
    expect(checkDup.status).toBe(200);
    const cDupBody = (await checkDup.json()) as {
      data: { dispatched_count: number; skipped_duplicates: number };
    };
    expect(cDupBody.data.dispatched_count).toBe(0);
    expect(cDupBody.data.skipped_duplicates).toBe(3);

    // Advance to 2026-12-03: Domain is now 7 days away -> triggers 7d alert!
    const check7d = await app.request('/api/v1/it/alerts/check-renewals', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${adminCookie}`,
      },
      body: JSON.stringify({ reference_date: '2026-12-03' }),
    });
    expect(check7d.status).toBe(200);
    const c7Body = (await check7d.json()) as {
      data: {
        dispatched_count: number;
        alerts: Array<{ alert_threshold_days: number }>;
      };
    };
    expect(c7Body.data.dispatched_count).toBe(1);
    expect(c7Body.data.alerts[0]?.alert_threshold_days).toBe(7);

    // Mark first alert read & verify list
    const alertId = c1Body.data.alerts[0]!.id;
    const readRes = await app.request(`/api/v1/it/alerts/${alertId}/read`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(readRes.status).toBe(200);
    expect(((await readRes.json()) as { data: { is_read: boolean } }).data.is_read).toBe(true);

    // 5. Hardware Asset linked to Employee & Commitment (PO)
    const empRes = await app.request('/api/v1/hr/employees', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${managerCookie}`,
      },
      body: JSON.stringify({
        department_id: seedResult.departmentIds['IT']!,
        employee_code: 'EMP-IT-01',
        name: 'Sokha IT',
        job_title: 'Systems Engineer',
        base_salary: '900.0000',
        currency_code: 'USD',
      }),
    });
    expect(empRes.status).toBe(201);
    const empId = ((await empRes.json()) as { data: { id: string } }).data.id;

    const payeeRes = await app.request('/api/v1/payees', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${managerCookie}`,
      },
      body: JSON.stringify({
        code: 'SUP-IT-01',
        name: 'Phnom Penh Tech Store',
        payee_type: 'SUPPLIER',
      }),
    });
    expect(payeeRes.status).toBe(201);
    const payeeId = ((await payeeRes.json()) as { data: { id: string } }).data.id;

    const poRes = await app.request('/api/v1/commitments', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${managerCookie}`,
      },
      body: JSON.stringify({
        department_id: seedResult.departmentIds['IT']!,
        payee_id: payeeId,
        title: 'MacBook Pro PO',
        subtotal_amount: '2400.0000',
        tax_amount: '0.0000',
        currency_code: 'USD',
        installments: [
          {
            title: 'Full Delivery',
            due_date: '2026-12-15',
            amount: '2400.0000',
          },
        ],
      }),
    });
    expect(poRes.status).toBe(201);
    const poId = ((await poRes.json()) as { data: { id: string } }).data.id;

    const hwRes = await app.request('/api/v1/it/hardware', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${adminCookie}`,
      },
      body: JSON.stringify({
        department_id: seedResult.departmentIds['IT']!,
        asset_tag: 'JL-LAP-001',
        category: 'LAPTOP',
        model_name: 'MacBook Pro 14 M4',
        serial_number: 'SN-MBP-8899',
        warranty_expiry: '2029-01-01',
        purchase_cost: '2400.0000',
        purchase_commitment_id: poId,
        assigned_employee_id: empId,
      }),
    });
    expect(hwRes.status).toBe(201);
    const hwBody = (await hwRes.json()) as {
      data: { status: string; assigned_employee_name: string; purchase_commitment_id: string };
    };
    expect(hwBody.data.status).toBe('ASSIGNED');
    expect(hwBody.data.assigned_employee_name).toBe('Sokha IT');
    expect(hwBody.data.purchase_commitment_id).toBe(poId);

    // 6. IT Purchase Ticket -> Route to Finance PaymentRequest
    const ticketRes = await app.request('/api/v1/it/tickets', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${memberCookie}`,
      },
      body: JSON.stringify({
        title: 'Purchase FortiGate Firewall',
        description: 'Replace core office router',
        request_kind: 'PURCHASE',
        priority: 'HIGH',
        estimated_cost: '1500.0000',
        currency_code: 'USD',
        route_to_finance: true,
      }),
    });
    expect(ticketRes.status).toBe(201);
    const ticketBody = (await ticketRes.json()) as {
      data: { status: string; linked_payment_request_id: string | null };
    };
    expect(ticketBody.data.status).toBe('PENDING_FINANCE');
    expect(ticketBody.data.linked_payment_request_id).toBeTruthy();
  });

  it('computes WBS Weighted Progress Σ(weight × % complete), Gantt slippage, Risks & server-paginated Kanban', async () => {
    const createRes = await app.request('/api/v1/projects', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${adminCookie}`,
      },
      body: JSON.stringify({
        department_id: seedResult.departmentIds['OPS']!,
        name: 'Factory Line 2 Expansion / ពង្រីកខ្សែសង្វាក់ផលិតកម្ម',
        status: 'ACTIVE',
        start_date: '2026-11-01',
        target_end_date: '2026-12-30',
        phases: [
          {
            name: 'Civil & Foundation',
            weight: '30.0000',
            activities: [
              {
                name: 'Site Prep',
                weight: '20.0000',
                percent_complete: '100.00',
                status: 'DONE',
                baseline_start: '2026-11-01',
                baseline_end: '2026-11-10',
                actual_start: '2026-11-01',
                actual_end: '2026-11-10',
              },
              {
                name: 'Concrete Pouring',
                weight: '80.0000',
                percent_complete: '50.00',
                status: 'IN_PROGRESS',
                baseline_start: '2026-11-11',
                baseline_end: '2026-11-20',
                actual_start: '2026-11-11',
                actual_end: '2026-11-25',
              },
            ],
          },
          {
            name: 'Equipment Installation',
            weight: '70.0000',
            activities: [
              {
                name: 'Conveyor Assembly',
                weight: '10.0000',
                percent_complete: '20.00',
                status: 'TODO',
                baseline_start: '2026-11-21',
                baseline_end: '2026-12-15',
              },
              {
                name: 'Electrical Calibration',
                weight: '10.0000',
                percent_complete: '0.00',
                status: 'TODO',
                baseline_start: '2026-12-16',
                baseline_end: '2026-12-30',
              },
            ],
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: {
        id: string;
        weighted_progress: string;
        phases: Array<{
          id: string;
          weighted_progress: string;
          activities: Array<{ id: string; name: string }>;
        }>;
      };
    };

    // Phase 1: (20*100 + 80*50) / 100 = 60.00
    // Phase 2: (10*20 + 10*0) / 20 = 10.00
    // Project: (30*60 + 70*10) / 100 = (1800 + 700) / 100 = 25.00
    expect(created.data.phases[0]?.weighted_progress).toBe('60.00');
    expect(created.data.phases[1]?.weighted_progress).toBe('10.00');
    expect(created.data.weighted_progress).toBe('25.00');

    // Update Conveyor Assembly to 100% -> Phase 2 becomes (10*100 + 10*0)/20 = 50.00
    // Project becomes (30*60 + 70*50)/100 = (1800 + 3500)/100 = 53.00
    const conveyorId = created.data.phases[1]!.activities[0]!.id;
    const actUpdateRes = await app.request(
      `/api/v1/projects/${created.data.id}/activities/${conveyorId}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `jl_session=${adminCookie}`,
        },
        body: JSON.stringify({ status: 'DONE', percent_complete: '100.00' }),
      },
    );
    expect(actUpdateRes.status).toBe(200);

    // Gantt payload verifies recalculated progress & slippage (Nov 25 vs Nov 20 = 5 days)
    const ganttRes = await app.request(`/api/v1/projects/${created.data.id}/gantt`, {
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(ganttRes.status).toBe(200);
    const ganttBody = (await ganttRes.json()) as {
      data: {
        weighted_progress: string;
        phases: Array<{
          activities: Array<{ name: string; slippage_days: number; is_delayed: boolean }>;
        }>;
        summary: { total_activities: number; completed_activities: number; delayed_activities: number };
      };
    };
    expect(ganttBody.data.weighted_progress).toBe('53.00');
    expect(ganttBody.data.summary.total_activities).toBe(4);
    expect(ganttBody.data.summary.completed_activities).toBe(2);
    const concrete = ganttBody.data.phases[0]!.activities.find((a) => a.name === 'Concrete Pouring');
    expect(concrete?.slippage_days).toBe(5);
    expect(concrete?.is_delayed).toBe(true);

    // Risk Register
    const riskRes = await app.request(`/api/v1/projects/${created.data.id}/risks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${adminCookie}`,
      },
      body: JSON.stringify({
        title: 'Generator delivery delay',
        likelihood: 'HIGH',
        impact: 'CRITICAL',
        mitigation_plan: 'Pre-book backup unit',
      }),
    });
    expect(riskRes.status).toBe(201);

    // Server-paginated Kanban for Projects (2 DONE activities -> pageSize=1 returns 1 item, total=2, totalPages=2)
    const projKanbanRes = await app.request(
      `/api/v1/projects/kanban?project_id=${created.data.id}&column=DONE&page=1&pageSize=1`,
      { headers: { Cookie: `jl_session=${adminCookie}` } },
    );
    expect(projKanbanRes.status).toBe(200);
    const projKanban = (await projKanbanRes.json()) as {
      data: {
        columns: Array<{ status: string; total: number; totalPages: number; items: unknown[] }>;
      };
    };
    expect(projKanban.data.columns).toHaveLength(1);
    expect(projKanban.data.columns[0]?.total).toBe(2);
    expect(projKanban.data.columns[0]?.totalPages).toBe(2);
    expect(projKanban.data.columns[0]?.items).toHaveLength(1);

    // Server-paginated Kanban for Requests
    const reqKanbanRes = await app.request('/api/v1/requests/kanban?page=1&pageSize=5', {
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(reqKanbanRes.status).toBe(200);
    const reqKanban = (await reqKanbanRes.json()) as {
      data: { columns: Array<{ status: string; total: number }> };
    };
    expect(reqKanban.data.columns.length).toBe(6);
    const draftCol = reqKanban.data.columns.find((c) => c.status === 'DRAFT');
    expect(draftCol?.total).toBeGreaterThanOrEqual(1);
  });

  it('enforces dynamic CustomFieldDefinition Zod schemas on publish, evaluates ApprovalRules, configures branding/sequences/roles, and provisions isolated Company 2', async () => {
    // 1. Create DRAFT custom field on PAYMENT_REQUEST
    const cf1Res = await app.request('/api/v1/admin/custom-fields', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${adminCookie}`,
      },
      body: JSON.stringify({
        entity_type: 'PAYMENT_REQUEST',
        field_key: 'cost_center',
        label: 'Cost Center',
        field_type: 'SELECT',
        is_required: true,
        options_json: ['CC-01', 'CC-02'],
        status: 'DRAFT',
      }),
    });
    expect(cf1Res.status).toBe(201);
    const cf1Id = ((await cf1Res.json()) as { data: { id: string } }).data.id;

    const cf2Res = await app.request('/api/v1/admin/custom-fields', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${adminCookie}`,
      },
      body: JSON.stringify({
        entity_type: 'PAYMENT_REQUEST',
        field_key: 'urgency_note',
        label: 'Urgency Note',
        field_type: 'TEXT',
        is_required: false,
        validation_rules_json: { maxLength: 50 },
        status: 'DRAFT',
      }),
    });
    expect(cf2Res.status).toBe(201);
    const cf2Id = ((await cf2Res.json()) as { data: { id: string } }).data.id;

    // Reorder
    const reorderRes = await app.request('/api/v1/admin/custom-fields/reorder', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${adminCookie}`,
      },
      body: JSON.stringify({
        entity_type: 'PAYMENT_REQUEST',
        ordered_ids: [cf2Id, cf1Id],
      }),
    });
    expect(reorderRes.status).toBe(200);

    // While DRAFT, creating a PaymentRequest without cost_center succeeds
    const draftPrRes = await app.request('/api/v1/requests', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${adminCookie}`,
      },
      body: JSON.stringify({
        department_id: seedResult.departmentIds['IT']!,
        title: 'Draft-mode request',
        subtotal_amount: '100.0000',
        currency_code: 'USD',
      }),
    });
    expect(draftPrRes.status).toBe(201);

    // Publish both custom fields -> runtime Zod enforcement activates!
    const pub1 = await app.request(`/api/v1/admin/custom-fields/${cf1Id}/publish`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(pub1.status).toBe(200);
    const pub2 = await app.request(`/api/v1/admin/custom-fields/${cf2Id}/publish`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(pub2.status).toBe(200);

    // Missing required published custom field -> 400 VALIDATION_ERROR
    const invalidPrRes = await app.request('/api/v1/requests', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${adminCookie}`,
      },
      body: JSON.stringify({
        department_id: seedResult.departmentIds['IT']!,
        title: 'Missing custom field',
        subtotal_amount: '600.0000',
        currency_code: 'USD',
        custom_fields: { cost_center: 'INVALID-OPTION' },
      }),
    });
    expect(invalidPrRes.status).toBe(400);

    // Configure ApprovalRule for IT dept >= $500 -> Step 1: FINANCE_OFFICER, Step 2: COMPANY_OWNER
    const ruleRes = await app.request('/api/v1/admin/approval-rules', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${adminCookie}`,
      },
      body: JSON.stringify({
        name: 'IT Spend >= $500',
        department_id: seedResult.departmentIds['IT']!,
        min_amount_base: '500.0000',
        steps_json: [
          { step_order: 1, required_role: 'FINANCE_OFFICER' },
          { step_order: 2, required_role: 'COMPANY_OWNER' },
        ],
        priority: 100,
      }),
    });
    expect(ruleRes.status).toBe(201);

    // Configure NumberingSequence for PAYMENT_REQUEST
    const seqRes = await app.request('/api/v1/admin/numbering-sequences', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${adminCookie}`,
      },
      body: JSON.stringify({
        entity_type: 'PAYMENT_REQUEST',
        prefix: 'JLPAY',
        include_year: true,
        padding: 4,
      }),
    });
    expect(seqRes.status).toBe(200);

    // Valid custom_fields + submits with ApprovalRule steps + NumberingSequence prefix
    const validPrRes = await app.request('/api/v1/requests', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${adminCookie}`,
      },
      body: JSON.stringify({
        department_id: seedResult.departmentIds['IT']!,
        title: 'Server Rack Upgrade',
        subtotal_amount: '600.0000',
        currency_code: 'USD',
        custom_fields: { cost_center: 'CC-01', urgency_note: 'Q4 Core Infra' },
      }),
    });
    expect(validPrRes.status).toBe(201);
    const validPr = (await validPrRes.json()) as { data: { id: string; request_no: string } };
    expect(validPr.data.request_no.startsWith('JLPAY-')).toBe(true);

    const submitPrRes = await app.request(`/api/v1/requests/${validPr.data.id}/submit`, {
      method: 'POST',
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(submitPrRes.status).toBe(200);
    const submittedPr = (await submitPrRes.json()) as {
      data: { approval_steps: Array<{ step_order: number; required_role: string }> };
    };
    expect(submittedPr.data.approval_steps.map((s) => s.required_role)).toEqual([
      'FINANCE_OFFICER',
      'COMPANY_OWNER',
    ]);

    // Branding & Logo Presign & Role Policy
    const logoRes = await app.request('/api/v1/admin/branding/logo-presign', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${adminCookie}`,
      },
      body: JSON.stringify({
        file_name: 'jl-logo.png',
        mime_type: 'image/png',
        size_bytes: 12000,
      }),
    });
    expect(logoRes.status).toBe(201);

    const brandPatchRes = await app.request('/api/v1/admin/branding', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${adminCookie}`,
      },
      body: JSON.stringify({ accent_color: '#991B1B' }),
    });
    expect(brandPatchRes.status).toBe(200);

    const rolesRes = await app.request('/api/v1/admin/roles', {
      headers: { Cookie: `jl_session=${adminCookie}` },
    });
    expect(rolesRes.status).toBe(200);
    expect(((await rolesRes.json()) as { data: unknown[] }).data).toHaveLength(5);

    const rolePatchRes = await app.request('/api/v1/admin/roles/DEPARTMENT_LEAD', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${adminCookie}`,
      },
      body: JSON.stringify({
        default_approval_limit_base: '8000.0000',
        can_approve_over_budget: true,
      }),
    });
    expect(rolePatchRes.status).toBe(200);

    // 2. 1-Click Isolated Company 2 Provisioning
    const provRes = await app.request('/api/v1/admin/companies', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jl_session=${adminCookie}`,
      },
      body: JSON.stringify({
        name: 'JL Logistics',
        legal_name: 'JL LOGISTICS & DISTRIBUTION CO., LTD.',
        accent_color: '#0F172A',
        owner_email: 'owner2@jllogistics.local',
        owner_name: 'Company 2 Owner',
        owner_password: 'Company2Secret!2026',
      }),
    });
    expect(provRes.status).toBe(201);
    const provBody = (await provRes.json()) as {
      data: {
        company: { id: string; name: string };
        departments: Array<{ code: string }>;
        currencies: Array<{ code: string; is_base: boolean }>;
        numbering_sequences: Array<{ entity_type: string }>;
        role_policies: Array<{ role: string }>;
      };
    };
    expect(provBody.data.company.name).toBe('JL Logistics');
    expect(provBody.data.departments.map((d) => d.code)).toEqual(['FIN', 'HR', 'IT', 'OPS']);
    expect(provBody.data.currencies.find((c) => c.code === 'USD')?.is_base).toBe(true);
    expect(provBody.data.currencies.some((c) => c.code === 'KHR')).toBe(true);
    expect(provBody.data.numbering_sequences.length).toBe(5);
    expect(provBody.data.role_policies.length).toBe(5);

    // Login as Company 2 owner -> verify complete clean-slate isolation from Company 1
    const company2Cookie = await loginAs(
      app,
      'owner2@jllogistics.local',
      'Company2Secret!2026',
      undefined,
      provBody.data.company.id,
    );

    const [c2Reqs, c2Projs, c2Saas, c2CustomFields] = await Promise.all([
      app.request('/api/v1/requests', { headers: { Cookie: `jl_session=${company2Cookie}` } }),
      app.request('/api/v1/projects', { headers: { Cookie: `jl_session=${company2Cookie}` } }),
      app.request('/api/v1/it/subscriptions', {
        headers: { Cookie: `jl_session=${company2Cookie}` },
      }),
      app.request('/api/v1/admin/custom-fields', {
        headers: { Cookie: `jl_session=${company2Cookie}` },
      }),
    ]);

    expect(((await c2Reqs.json()) as { meta: { total: number } }).meta.total).toBe(0);
    expect(((await c2Projs.json()) as { meta: { total: number } }).meta.total).toBe(0);
    expect(((await c2Saas.json()) as { meta: { total: number } }).meta.total).toBe(0);
    expect(((await c2CustomFields.json()) as { meta: { total: number } }).meta.total).toBe(0);
  });
});
