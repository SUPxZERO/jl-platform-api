import { pathToFileURL } from 'node:url';
import {
  ApprovalStepStatus,
  BillingCycle,
  BudgetGuardrailMode,
  BudgetStatus,
  BudgetTransferStatus,
  CashAdvanceStatus,
  ClaimStatus,
  CommitmentStatus,
  CompanyRole,
  DomainSslStatus,
  EmployeeStatus,
  HardwareAssetStatus,
  InstallmentStatus,
  ItRequestKind,
  ItTicketPriority,
  ItTicketStatus,
  LeaveRequestStatus,
  LeaveType,
  PayeeType,
  PaymentMethod,
  PaymentRequestStatus,
  PaymentStatus,
  PaymentType,
  PayrollBatchStatus,
  PlanItemStatus,
  Prisma,
  ProjectActivityStatus,
  ProjectStatus,
  RiskLevel,
  RiskStatus,
  SaasSubscriptionStatus,
} from '../generated/prisma/client.js';
import { hashPassword } from '../lib/crypto.js';
import { createPgDatabase } from './client.js';
import { runWithTenantDb, type BasePrismaClient } from './rls-client.js';
import { SEED_DEFAULTS, seedCleanSlate } from './seed.js';

export interface DevSeedCounts {
  users: number;
  companyMembers: number;
  budgets: number;
  budgetLines: number;
  planItems: number;
  budgetTransfers: number;
  requestTypes: number;
  payees: number;
  paymentRequests: number;
  approvalSteps: number;
  commitments: number;
  installments: number;
  payments: number;
  employees: number;
  payrollBatches: number;
  payrollLines: number;
  expenseClaims: number;
  cashAdvances: number;
  leaveRequests: number;
  holidays: number;
  saasSubscriptions: number;
  domainSslAssets: number;
  hardwareAssets: number;
  itTicketRequests: number;
  projects: number;
  projectPhases: number;
  projectActivities: number;
  riskItems: number;
  savedFilterPresets: number;
  auditLogs: number;
  rolePolicies: number;
  numberingSequences: number;
}

const dec = (value: string | number): Prisma.Decimal => new Prisma.Decimal(value);
const utcDate = (isoDate: string): Date => new Date(`${isoDate}T00:00:00.000Z`);

export async function seedDevData(basePrisma: BasePrismaClient): Promise<DevSeedCounts> {
  const clean = await seedCleanSlate(basePrisma);
  const { companyId, adminUserId, managerUserId, departmentIds } = clean;

  const passwordHash = await hashPassword(SEED_DEFAULTS.defaultPassword);

  const extraUsersSpec: Array<{
    email: string;
    name: string;
    role: CompanyRole;
    deptCode: string;
    approvalLimit: string;
    locale: string;
  }> = [
    {
      email: 'lead@jl.local',
      name: 'Sokha Operations Lead',
      role: 'DEPARTMENT_LEAD',
      deptCode: 'OPS',
      approvalLimit: '25000.0000',
      locale: 'en',
    },
    {
      email: 'finance@jl.local',
      name: 'Dara Finance Officer',
      role: 'FINANCE_OFFICER',
      deptCode: 'FIN',
      approvalLimit: '50000.0000',
      locale: 'en',
    },
    {
      email: 'member@jl.local',
      name: 'Bopha HR Coordinator',
      role: 'MEMBER',
      deptCode: 'HR',
      approvalLimit: '0.0000',
      locale: 'km',
    },
  ];

  const userIds: Record<string, string> = {
    'admin@jl.local': adminUserId,
    'manager@jl.local': managerUserId,
  };

  for (const spec of extraUsersSpec) {
    const user = await basePrisma.user.upsert({
      where: { email: spec.email },
      update: {},
      create: {
        email: spec.email,
        name: spec.name,
        password_hash: passwordHash,
        totp_enabled: false,
        preferred_locale: spec.locale,
      },
    });
    userIds[spec.email] = user.id;
  }

  const counts = await runWithTenantDb(
    basePrisma,
    async (tx) => {
      const finDeptId = departmentIds['FIN']!;
      const hrDeptId = departmentIds['HR']!;
      const itDeptId = departmentIds['IT']!;
      const opsDeptId = departmentIds['OPS']!;

      const leadUserId = userIds['lead@jl.local']!;
      const financeUserId = userIds['finance@jl.local']!;
      const memberUserId = userIds['member@jl.local']!;

      // Ensure CompanyMembers for all 5 roles
      for (const spec of extraUsersSpec) {
        const uid = userIds[spec.email]!;
        const existingMember = await tx.companyMember.findFirst({
          where: { company_id: companyId, user_id: uid },
        });
        if (!existingMember) {
          await tx.companyMember.create({
            data: {
              company_id: companyId,
              user_id: uid,
              department_id: departmentIds[spec.deptCode] ?? null,
              role: spec.role,
              approval_limit_base: dec(spec.approvalLimit),
              is_active: true,
            },
          });
        }
      }

      // Role Policies (all 5 roles)
      const rolePolicySpecs: Array<{
        role: CompanyRole;
        display_name: string;
        default_limit: string;
        max_limit: string | null;
        over_budget: boolean;
        studio: boolean;
      }> = [
        {
          role: 'DEVELOPER_ADMIN',
          display_name: 'Developer Admin',
          default_limit: '1000000.0000',
          max_limit: null,
          over_budget: true,
          studio: true,
        },
        {
          role: 'COMPANY_OWNER',
          display_name: 'Company Owner',
          default_limit: '500000.0000',
          max_limit: null,
          over_budget: true,
          studio: true,
        },
        {
          role: 'FINANCE_OFFICER',
          display_name: 'Finance Officer',
          default_limit: '50000.0000',
          max_limit: '100000.0000',
          over_budget: false,
          studio: false,
        },
        {
          role: 'DEPARTMENT_LEAD',
          display_name: 'Department Lead',
          default_limit: '25000.0000',
          max_limit: '50000.0000',
          over_budget: false,
          studio: false,
        },
        {
          role: 'MEMBER',
          display_name: 'Team Member',
          default_limit: '0.0000',
          max_limit: '0.0000',
          over_budget: false,
          studio: false,
        },
      ];

      for (const rp of rolePolicySpecs) {
        const existing = await tx.rolePolicy.findFirst({
          where: { company_id: companyId, role: rp.role },
        });
        if (!existing) {
          await tx.rolePolicy.create({
            data: {
              company_id: companyId,
              role: rp.role,
              display_name: rp.display_name,
              default_approval_limit_base: dec(rp.default_limit),
              max_approval_limit_base: rp.max_limit ? dec(rp.max_limit) : null,
              can_approve_over_budget: rp.over_budget,
              can_manage_studio: rp.studio,
              permissions_json: { seeded: true },
            },
          });
        }
      }

      // Numbering Sequences
      const seqSpecs = [
        { entity_type: 'PAYMENT_REQUEST', prefix: 'PRQ', current_seq: 10 },
        { entity_type: 'COMMITMENT', prefix: 'CMT', current_seq: 3 },
        { entity_type: 'PAYMENT', prefix: 'PAY', current_seq: 4 },
        { entity_type: 'PAYROLL_BATCH', prefix: 'PRL', current_seq: 2 },
        { entity_type: 'EXPENSE_CLAIM', prefix: 'EXP', current_seq: 4 },
        { entity_type: 'CASH_ADVANCE', prefix: 'ADV', current_seq: 4 },
        { entity_type: 'LEAVE_REQUEST', prefix: 'LVR', current_seq: 5 },
        { entity_type: 'IT_TICKET', prefix: 'ITK', current_seq: 4 },
        { entity_type: 'PROJECT', prefix: 'PRJ', current_seq: 3 },
      ];
      for (const sq of seqSpecs) {
        const existing = await tx.numberingSequence.findFirst({
          where: { company_id: companyId, entity_type: sq.entity_type },
        });
        if (!existing) {
          await tx.numberingSequence.create({
            data: {
              company_id: companyId,
              entity_type: sq.entity_type,
              prefix: sq.prefix,
              include_year: true,
              current_seq: sq.current_seq,
              padding: 4,
            },
          });
        }
      }

      // =========================================================================
      // M1 FINANCE: Budgets, BudgetLines, PlanItems, BudgetTransfers
      // =========================================================================
      const budgetsSpec = [
        {
          code: 'FY2026-OPS',
          name: 'FY2026 Operations & Production Budget',
          description: 'Annual operating budget for food manufacturing, packaging, and cold-chain logistics.',
          department_id: opsDeptId,
          status: BudgetStatus.APPROVED,
          guardrail_mode: BudgetGuardrailMode.SOFT_WARNING,
          total_approved_amount: dec('185000.0000'),
        },
        {
          code: 'FY2026-CORP',
          name: 'FY2026 Corporate IT, Finance & HR Budget',
          description: 'Shared corporate services, SaaS infrastructure, compliance, and staff welfare.',
          department_id: finDeptId,
          status: BudgetStatus.APPROVED,
          guardrail_mode: BudgetGuardrailMode.HARD_BLOCK,
          total_approved_amount: dec('95000.0000'),
        },
      ];

      const budgetIds: Record<string, string> = {};
      for (const b of budgetsSpec) {
        const existing = await tx.budget.findFirst({
          where: { company_id: companyId, code: b.code },
        });
        if (existing) {
          budgetIds[b.code] = existing.id;
        } else {
          const created = await tx.budget.create({
            data: {
              company_id: companyId,
              department_id: b.department_id,
              fiscal_year: 2026,
              period_start: utcDate('2026-01-01'),
              period_end: utcDate('2026-12-31'),
              code: b.code,
              name: b.name,
              description: b.description,
              currency_code: 'USD',
              status: b.status,
              guardrail_mode: b.guardrail_mode,
              total_approved_amount: b.total_approved_amount,
              created_by_user_id: financeUserId,
              approved_by_user_id: managerUserId,
              approved_at: utcDate('2026-01-05'),
            },
          });
          budgetIds[b.code] = created.id;
        }
      }

      const budgetLinesSpec = [
        {
          budgetCode: 'FY2026-OPS',
          category_code: 'OPS-RAW',
          name: 'Raw Ingredients & Packaging',
          department_id: opsDeptId,
          approved_amount: '120000.0000',
        },
        {
          budgetCode: 'FY2026-OPS',
          category_code: 'OPS-LOG',
          name: 'Cold-Chain Logistics & Utilities',
          department_id: opsDeptId,
          approved_amount: '65000.0000',
        },
        {
          budgetCode: 'FY2026-CORP',
          category_code: 'IT-SAAS',
          name: 'Cloud & SaaS Subscriptions',
          department_id: itDeptId,
          approved_amount: '24000.0000',
        },
        {
          budgetCode: 'FY2026-CORP',
          category_code: 'IT-HW',
          name: 'IT Hardware & Networking',
          department_id: itDeptId,
          approved_amount: '26000.0000',
        },
        {
          budgetCode: 'FY2026-CORP',
          category_code: 'FIN-PRO',
          name: 'Audit, Legal & Tax Advisory',
          department_id: finDeptId,
          approved_amount: '25000.0000',
        },
        {
          budgetCode: 'FY2026-CORP',
          category_code: 'HR-BEN',
          name: 'Staff Training & Welfare',
          department_id: hrDeptId,
          approved_amount: '20000.0000',
        },
      ];

      const budgetLineIds: Record<string, string> = {};
      for (const bl of budgetLinesSpec) {
        const budgetId = budgetIds[bl.budgetCode]!;
        const existing = await tx.budgetLine.findFirst({
          where: { company_id: companyId, budget_id: budgetId, category_code: bl.category_code },
        });
        if (existing) {
          budgetLineIds[bl.category_code] = existing.id;
        } else {
          const created = await tx.budgetLine.create({
            data: {
              company_id: companyId,
              budget_id: budgetId,
              department_id: bl.department_id,
              category_code: bl.category_code,
              name: bl.name,
              currency_code: 'USD',
              exchange_rate_to_base: dec('1.000000'),
              base_currency_code: 'USD',
              approved_amount: dec(bl.approved_amount),
              approved_base_amount: dec(bl.approved_amount),
            },
          });
          budgetLineIds[bl.category_code] = created.id;
        }
      }

      // Plan Items
      const planItemsSpec = [
        {
          title: 'Q2 Vacuum Packaging Film Restock',
          department_id: opsDeptId,
          budget_line_id: budgetLineIds['OPS-RAW']!,
          planned_quarter: '2026-Q2',
          target_date: utcDate('2026-04-15'),
          estimated_amount: '14500.0000',
          status: PlanItemStatus.CONVERTED,
        },
        {
          title: 'Q3 Refrigerated Truck Overhaul',
          department_id: opsDeptId,
          budget_line_id: budgetLineIds['OPS-LOG']!,
          planned_quarter: '2026-Q3',
          target_date: utcDate('2026-07-10'),
          estimated_amount: '8200.0000',
          status: PlanItemStatus.PLANNED,
        },
        {
          title: 'Warehouse Barcode Scanner Rollout',
          department_id: itDeptId,
          budget_line_id: budgetLineIds['IT-HW']!,
          planned_quarter: '2026-Q2',
          target_date: utcDate('2026-05-01'),
          estimated_amount: '4800.0000',
          status: PlanItemStatus.PLANNED,
        },
        {
          title: 'Annual Food Safety ISO Refresher',
          department_id: hrDeptId,
          budget_line_id: budgetLineIds['HR-BEN']!,
          planned_quarter: '2026-Q4',
          target_date: utcDate('2026-10-15'),
          estimated_amount: '3500.0000',
          status: PlanItemStatus.CANCELLED,
        },
      ];

      for (const pi of planItemsSpec) {
        const existing = await tx.planItem.findFirst({
          where: { company_id: companyId, title: pi.title },
        });
        if (!existing) {
          await tx.planItem.create({
            data: {
              company_id: companyId,
              department_id: pi.department_id,
              budget_line_id: pi.budget_line_id,
              title: pi.title,
              planned_quarter: pi.planned_quarter,
              target_date: pi.target_date,
              currency_code: 'USD',
              estimated_amount: dec(pi.estimated_amount),
              estimated_base_amount: dec(pi.estimated_amount),
              status: pi.status,
              created_by_user_id: leadUserId,
            },
          });
        }
      }

      // Budget Transfers
      const transfersSpec = [
        {
          from_budget_line_id: budgetLineIds['OPS-RAW']!,
          to_budget_line_id: budgetLineIds['OPS-LOG']!,
          amount: '5000.0000',
          reason: 'Reallocate Q1 packaging savings to cold-chain fuel surcharge.',
        },
        {
          from_budget_line_id: budgetLineIds['HR-BEN']!,
          to_budget_line_id: budgetLineIds['IT-SAAS']!,
          amount: '2000.0000',
          reason: 'Cover additional HRIS & cloud backup seats for 2026.',
        },
      ];

      for (const tr of transfersSpec) {
        const existing = await tx.budgetTransfer.findFirst({
          where: { company_id: companyId, reason: tr.reason },
        });
        if (!existing) {
          await tx.budgetTransfer.create({
            data: {
              company_id: companyId,
              from_budget_line_id: tr.from_budget_line_id,
              to_budget_line_id: tr.to_budget_line_id,
              currency_code: 'USD',
              amount: dec(tr.amount),
              base_amount: dec(tr.amount),
              reason: tr.reason,
              status: BudgetTransferStatus.APPROVED,
              approved_by_user_id: managerUserId,
            },
          });
        }
      }

      // Request Types
      const requestTypesSpec = [
        {
          code: 'SUPPLIER_PO',
          name: 'Supplier Purchase Order',
          description: 'Standard vendor procurement for raw materials, packaging, and equipment.',
          department_id: opsDeptId,
          requires_attachment: true,
          required_doc_types: ['INVOICE', 'QUOTATION'],
        },
        {
          code: 'UTILITY_BILL',
          name: 'Utility & Facility Bill',
          description: 'Monthly electricity, water, internet, and cold storage facility bills.',
          department_id: opsDeptId,
          requires_attachment: true,
          required_doc_types: ['INVOICE'],
        },
        {
          code: 'IT_PROCUREMENT',
          name: 'IT & SaaS Procurement',
          description: 'Software licenses, cloud hosting, and hardware purchases.',
          department_id: itDeptId,
          requires_attachment: false,
          required_doc_types: ['QUOTATION'],
        },
        {
          code: 'PRO_SERVICES',
          name: 'Professional & Advisory Services',
          description: 'Legal, tax, audit, and external consulting engagements.',
          department_id: finDeptId,
          requires_attachment: true,
          required_doc_types: ['CONTRACT', 'INVOICE'],
        },
      ];

      const requestTypeIds: Record<string, string> = {};
      for (const rt of requestTypesSpec) {
        const existing = await tx.requestType.findFirst({
          where: { company_id: companyId, code: rt.code },
        });
        if (existing) {
          requestTypeIds[rt.code] = existing.id;
        } else {
          const created = await tx.requestType.create({
            data: {
              company_id: companyId,
              department_id: rt.department_id,
              code: rt.code,
              name: rt.name,
              description: rt.description,
              requires_attachment: rt.requires_attachment,
              required_doc_types: rt.required_doc_types,
              is_active: true,
            },
          });
          requestTypeIds[rt.code] = created.id;
        }
      }

      // Payees
      const payeesSpec = [
        {
          code: 'PAY-ANGKOR-PKG',
          name: 'Angkor Packaging Co., Ltd.',
          payee_type: PayeeType.SUPPLIER,
          tax_id: 'K002-901823451',
          phone: '+855 23 881 200',
          email: 'billing@angkorpkg.com.kh',
          bank_name: 'ABA Bank',
          bank_account_no: '001245789',
          bank_account_name: 'ANGKOR PACKAGING CO LTD',
        },
        {
          code: 'PAY-EDC-KH',
          name: 'Electricite du Cambodge (EDC)',
          payee_type: PayeeType.UTILITY,
          tax_id: 'G001-100000012',
          phone: '+855 23 723 971',
          email: 'corporate@edc.com.kh',
          bank_name: 'ACLEDA Bank',
          bank_account_no: '0001-02993847',
          bank_account_name: 'ELECTRICITE DU CAMBODGE',
        },
        {
          code: 'PAY-MEKONG-COLD',
          name: 'Mekong Cold Chain Logistics',
          payee_type: PayeeType.CONTRACTOR,
          tax_id: 'K004-551920118',
          phone: '+855 12 778 900',
          email: 'ar@mekongcold.kh',
          bank_name: 'ABA Bank',
          bank_account_no: '004912301',
          bank_account_name: 'MEKONG COLD CHAIN LOGISTICS',
        },
        {
          code: 'PAY-PHNOM-TECH',
          name: 'Phnom Penh Enterprise Tech',
          payee_type: PayeeType.SUPPLIER,
          tax_id: 'K008-334129880',
          phone: '+855 23 994 110',
          email: 'sales@pptech.com.kh',
          bank_name: 'Wing Bank',
          bank_account_no: '018827364',
          bank_account_name: 'PHNOM PENH ENTERPRISE TECH',
        },
        {
          code: 'PAY-KHM-TAX',
          name: 'Kampuchea Tax & Audit Partners',
          payee_type: PayeeType.OTHER,
          tax_id: 'K001-772819203',
          phone: '+855 23 210 555',
          email: 'accounts@ktap.com.kh',
          bank_name: 'ABA Bank',
          bank_account_no: '009817263',
          bank_account_name: 'KAMPUCHEA TAX AUDIT PARTNERS',
        },
      ];

      const payeeIds: Record<string, string> = {};
      for (const p of payeesSpec) {
        const existing = await tx.payee.findFirst({
          where: { company_id: companyId, code: p.code },
        });
        if (existing) {
          payeeIds[p.code] = existing.id;
        } else {
          const created = await tx.payee.create({
            data: {
              company_id: companyId,
              code: p.code,
              name: p.name,
              payee_type: p.payee_type,
              tax_id: p.tax_id,
              phone: p.phone,
              email: p.email,
              bank_name: p.bank_name,
              bank_account_no: p.bank_account_no,
              bank_account_name: p.bank_account_name,
              is_active: true,
            },
          });
          payeeIds[p.code] = created.id;
        }
      }

      // Payment Requests across ALL statuses: DRAFT, PENDING_APPROVAL, APPROVED, REJECTED, COMMITTED, PAID
      const prSpec: Array<{
        request_no: string;
        title: string;
        description: string;
        department_id: string;
        budget_line_id: string;
        request_type_id: string;
        payee_id: string;
        requester_user_id: string;
        status: PaymentRequestStatus;
        subtotal: string;
        tax: string;
        total: string;
        currency_code: string;
        fx_rate: string;
        base_amount: string;
        needed_by: string;
        submitted_at?: string;
        approved_at?: string;
        rejected_at?: string;
      }> = [
        {
          request_no: 'PRQ-2026-0001',
          title: 'Q1 Vacuum Film & Carton Boxes',
          description: 'Batch 1 food-grade vacuum pouches and branded 12-pack cartons.',
          department_id: opsDeptId,
          budget_line_id: budgetLineIds['OPS-RAW']!,
          request_type_id: requestTypeIds['SUPPLIER_PO']!,
          payee_id: payeeIds['PAY-ANGKOR-PKG']!,
          requester_user_id: leadUserId,
          status: PaymentRequestStatus.PAID,
          subtotal: '12000.0000',
          tax: '1200.0000',
          total: '13200.0000',
          currency_code: 'USD',
          fx_rate: '1.000000',
          base_amount: '13200.0000',
          needed_by: '2026-02-01',
          submitted_at: '2026-01-18',
          approved_at: '2026-01-20',
        },
        {
          request_no: 'PRQ-2026-0002',
          title: 'February Factory Electricity (EDC)',
          description: 'Plant 1 & Cold Room B electricity consumption for Feb 2026.',
          department_id: opsDeptId,
          budget_line_id: budgetLineIds['OPS-LOG']!,
          request_type_id: requestTypeIds['UTILITY_BILL']!,
          payee_id: payeeIds['PAY-EDC-KH']!,
          requester_user_id: leadUserId,
          status: PaymentRequestStatus.PAID,
          subtotal: '16260000.0000',
          tax: '0.0000',
          total: '16260000.0000',
          currency_code: 'KHR',
          fx_rate: '0.000246',
          base_amount: '4000.0000',
          needed_by: '2026-03-05',
          submitted_at: '2026-02-26',
          approved_at: '2026-02-27',
        },
        {
          request_no: 'PRQ-2026-0003',
          title: 'Annual Cold-Chain Distribution Contract',
          description: 'Phnom Penh - Siem Reap - Sihanoukville refrigerated deliveries.',
          department_id: opsDeptId,
          budget_line_id: budgetLineIds['OPS-LOG']!,
          request_type_id: requestTypeIds['SUPPLIER_PO']!,
          payee_id: payeeIds['PAY-MEKONG-COLD']!,
          requester_user_id: leadUserId,
          status: PaymentRequestStatus.COMMITTED,
          subtotal: '18000.0000',
          tax: '1800.0000',
          total: '19800.0000',
          currency_code: 'USD',
          fx_rate: '1.000000',
          base_amount: '19800.0000',
          needed_by: '2026-03-15',
          submitted_at: '2026-02-10',
          approved_at: '2026-02-12',
        },
        {
          request_no: 'PRQ-2026-0004',
          title: 'Factory Network & Laptop Refresh',
          description: '4x Dell Latitude laptops and 2x UniFi switches for warehouse.',
          department_id: itDeptId,
          budget_line_id: budgetLineIds['IT-HW']!,
          request_type_id: requestTypeIds['IT_PROCUREMENT']!,
          payee_id: payeeIds['PAY-PHNOM-TECH']!,
          requester_user_id: adminUserId,
          status: PaymentRequestStatus.COMMITTED,
          subtotal: '8500.0000',
          tax: '850.0000',
          total: '9350.0000',
          currency_code: 'USD',
          fx_rate: '1.000000',
          base_amount: '9350.0000',
          needed_by: '2026-04-01',
          submitted_at: '2026-03-02',
          approved_at: '2026-03-04',
        },
        {
          request_no: 'PRQ-2026-0005',
          title: 'FY2025 External Financial Audit Fee',
          description: 'Statutory audit and GDT annual tax filing review.',
          department_id: finDeptId,
          budget_line_id: budgetLineIds['FIN-PRO']!,
          request_type_id: requestTypeIds['PRO_SERVICES']!,
          payee_id: payeeIds['PAY-KHM-TAX']!,
          requester_user_id: financeUserId,
          status: PaymentRequestStatus.APPROVED,
          subtotal: '6500.0000',
          tax: '650.0000',
          total: '7150.0000',
          currency_code: 'USD',
          fx_rate: '1.000000',
          base_amount: '7150.0000',
          needed_by: '2026-04-10',
          submitted_at: '2026-03-12',
          approved_at: '2026-03-14',
        },
        {
          request_no: 'PRQ-2026-0006',
          title: 'Q2 Spices & Seasoning Bulk Order',
          description: 'Kampot pepper, garlic powder, and curing blend restock.',
          department_id: opsDeptId,
          budget_line_id: budgetLineIds['OPS-RAW']!,
          request_type_id: requestTypeIds['SUPPLIER_PO']!,
          payee_id: payeeIds['PAY-ANGKOR-PKG']!,
          requester_user_id: leadUserId,
          status: PaymentRequestStatus.PENDING_APPROVAL,
          subtotal: '9200.0000',
          tax: '920.0000',
          total: '10120.0000',
          currency_code: 'USD',
          fx_rate: '1.000000',
          base_amount: '10120.0000',
          needed_by: '2026-04-20',
          submitted_at: '2026-03-20',
        },
        {
          request_no: 'PRQ-2026-0007',
          title: 'March Factory Electricity (EDC)',
          description: 'Plant 1 & Cold Room B March billing.',
          department_id: opsDeptId,
          budget_line_id: budgetLineIds['OPS-LOG']!,
          request_type_id: requestTypeIds['UTILITY_BILL']!,
          payee_id: payeeIds['PAY-EDC-KH']!,
          requester_user_id: memberUserId,
          status: PaymentRequestStatus.PENDING_APPROVAL,
          subtotal: '17073000.0000',
          tax: '0.0000',
          total: '17073000.0000',
          currency_code: 'KHR',
          fx_rate: '0.000246',
          base_amount: '4200.0000',
          needed_by: '2026-04-05',
          submitted_at: '2026-03-25',
        },
        {
          request_no: 'PRQ-2026-0008',
          title: 'Unbudgeted Executive Monitor Upgrade',
          description: 'Duplicate display request rejected due to Q1 hardware freeze.',
          department_id: itDeptId,
          budget_line_id: budgetLineIds['IT-HW']!,
          request_type_id: requestTypeIds['IT_PROCUREMENT']!,
          payee_id: payeeIds['PAY-PHNOM-TECH']!,
          requester_user_id: memberUserId,
          status: PaymentRequestStatus.REJECTED,
          subtotal: '2400.0000',
          tax: '240.0000',
          total: '2640.0000',
          currency_code: 'USD',
          fx_rate: '1.000000',
          base_amount: '2640.0000',
          needed_by: '2026-03-10',
          submitted_at: '2026-02-20',
          rejected_at: '2026-02-22',
        },
        {
          request_no: 'PRQ-2026-0009',
          title: 'Draft: Q2 Staff Safety Boots & Uniforms',
          description: 'PPE and hygiene gear for 25 production floor staff.',
          department_id: hrDeptId,
          budget_line_id: budgetLineIds['HR-BEN']!,
          request_type_id: requestTypeIds['SUPPLIER_PO']!,
          payee_id: payeeIds['PAY-ANGKOR-PKG']!,
          requester_user_id: memberUserId,
          status: PaymentRequestStatus.DRAFT,
          subtotal: '1850.0000',
          tax: '185.0000',
          total: '2035.0000',
          currency_code: 'USD',
          fx_rate: '1.000000',
          base_amount: '2035.0000',
          needed_by: '2026-05-01',
        },
      ];

      const prIds: Record<string, string> = {};
      for (const pr of prSpec) {
        const existing = await tx.paymentRequest.findFirst({
          where: { company_id: companyId, request_no: pr.request_no },
        });
        if (existing) {
          prIds[pr.request_no] = existing.id;
        } else {
          const created = await tx.paymentRequest.create({
            data: {
              company_id: companyId,
              request_no: pr.request_no,
              department_id: pr.department_id,
              budget_line_id: pr.budget_line_id,
              request_type_id: pr.request_type_id,
              payee_id: pr.payee_id,
              requester_user_id: pr.requester_user_id,
              title: pr.title,
              description: pr.description,
              status: pr.status,
              subtotal_amount: dec(pr.subtotal),
              tax_amount: dec(pr.tax),
              total_amount: dec(pr.total),
              currency_code: pr.currency_code,
              exchange_rate_to_base: dec(pr.fx_rate),
              base_currency_code: 'USD',
              base_amount: dec(pr.base_amount),
              needed_by_date: utcDate(pr.needed_by),
              submitted_at: pr.submitted_at ? utcDate(pr.submitted_at) : null,
              approved_at: pr.approved_at ? utcDate(pr.approved_at) : null,
              rejected_at: pr.rejected_at ? utcDate(pr.rejected_at) : null,
            },
          });
          prIds[pr.request_no] = created.id;

          // Create ApprovalSteps for non-draft requests
          if (pr.status !== PaymentRequestStatus.DRAFT) {
            const step1Status =
              pr.status === PaymentRequestStatus.REJECTED
                ? ApprovalStepStatus.REJECTED
                : pr.status === PaymentRequestStatus.PENDING_APPROVAL
                  ? ApprovalStepStatus.PENDING
                  : ApprovalStepStatus.APPROVED;

            await tx.approvalStep.create({
              data: {
                company_id: companyId,
                payment_request_id: created.id,
                step_order: 1,
                required_role: CompanyRole.DEPARTMENT_LEAD,
                approver_user_id:
                  step1Status === ApprovalStepStatus.PENDING ? null : leadUserId,
                status: step1Status,
                decision_note:
                  step1Status === ApprovalStepStatus.REJECTED
                    ? 'Deferred to Q3 budget review.'
                    : step1Status === ApprovalStepStatus.APPROVED
                      ? 'Verified operational requirement.'
                      : null,
                decided_at:
                  step1Status === ApprovalStepStatus.PENDING
                    ? null
                    : utcDate(pr.approved_at ?? pr.rejected_at ?? '2026-02-22'),
              },
            });

            if (pr.status !== PaymentRequestStatus.REJECTED) {
              const step2Status =
                pr.status === PaymentRequestStatus.PENDING_APPROVAL
                  ? ApprovalStepStatus.PENDING
                  : ApprovalStepStatus.APPROVED;
              await tx.approvalStep.create({
                data: {
                  company_id: companyId,
                  payment_request_id: created.id,
                  step_order: 2,
                  required_role: CompanyRole.FINANCE_OFFICER,
                  approver_user_id:
                    step2Status === ApprovalStepStatus.PENDING ? null : financeUserId,
                  status: step2Status,
                  decision_note:
                    step2Status === ApprovalStepStatus.APPROVED
                      ? 'Budget line verified and cleared.'
                      : null,
                  decided_at:
                    step2Status === ApprovalStepStatus.PENDING
                      ? null
                      : utcDate(pr.approved_at ?? '2026-02-22'),
                },
              });
            }
          }
        }
      }

      // Commitments + Installments + Payments
      const commitmentsSpec = [
        {
          commitment_no: 'CMT-2026-0001',
          pr_no: 'PRQ-2026-0001',
          department_id: opsDeptId,
          budget_line_id: budgetLineIds['OPS-RAW']!,
          payee_id: payeeIds['PAY-ANGKOR-PKG']!,
          title: 'Q1 Vacuum Film & Carton Boxes PO',
          status: CommitmentStatus.COMPLETED,
          subtotal: '12000.0000',
          tax: '1200.0000',
          total: '13200.0000',
          start_date: '2026-01-20',
          end_date: '2026-02-28',
        },
        {
          commitment_no: 'CMT-2026-0002',
          pr_no: 'PRQ-2026-0003',
          department_id: opsDeptId,
          budget_line_id: budgetLineIds['OPS-LOG']!,
          payee_id: payeeIds['PAY-MEKONG-COLD']!,
          title: 'Cold-Chain Distribution Retainer 2026',
          status: CommitmentStatus.PARTIALLY_PAID,
          subtotal: '18000.0000',
          tax: '1800.0000',
          total: '19800.0000',
          start_date: '2026-02-15',
          end_date: '2026-12-31',
        },
        {
          commitment_no: 'CMT-2026-0003',
          pr_no: 'PRQ-2026-0004',
          department_id: itDeptId,
          budget_line_id: budgetLineIds['IT-HW']!,
          payee_id: payeeIds['PAY-PHNOM-TECH']!,
          title: 'Factory Network & Laptop Refresh PO',
          status: CommitmentStatus.ACTIVE,
          subtotal: '8500.0000',
          tax: '850.0000',
          total: '9350.0000',
          start_date: '2026-03-05',
          end_date: '2026-05-15',
        },
      ];

      const commitmentIds: Record<string, string> = {};
      const installmentIds: Record<string, string> = {};

      for (const c of commitmentsSpec) {
        const existing = await tx.commitment.findFirst({
          where: { company_id: companyId, commitment_no: c.commitment_no },
        });
        if (existing) {
          commitmentIds[c.commitment_no] = existing.id;
        } else {
          const created = await tx.commitment.create({
            data: {
              company_id: companyId,
              commitment_no: c.commitment_no,
              payment_request_id: prIds[c.pr_no]!,
              department_id: c.department_id,
              budget_line_id: c.budget_line_id,
              payee_id: c.payee_id,
              title: c.title,
              status: c.status,
              subtotal_amount: dec(c.subtotal),
              tax_amount: dec(c.tax),
              total_amount: dec(c.total),
              currency_code: 'USD',
              exchange_rate_to_base: dec('1.000000'),
              base_currency_code: 'USD',
              base_amount: dec(c.total),
              start_date: utcDate(c.start_date),
              end_date: utcDate(c.end_date),
              created_by_user_id: financeUserId,
            },
          });
          commitmentIds[c.commitment_no] = created.id;
        }
      }

      const installmentsSpec = [
        {
          key: 'CMT1-1',
          commitment_no: 'CMT-2026-0001',
          sequence_no: 1,
          title: '50% Deposit on PO',
          due_date: '2026-01-25',
          amount: '6600.0000',
          paid_amount: '6600.0000',
          status: InstallmentStatus.PAID,
        },
        {
          key: 'CMT1-2',
          commitment_no: 'CMT-2026-0001',
          sequence_no: 2,
          title: '50% Balance on Delivery',
          due_date: '2026-02-15',
          amount: '6600.0000',
          paid_amount: '6600.0000',
          status: InstallmentStatus.PAID,
        },
        {
          key: 'CMT2-1',
          commitment_no: 'CMT-2026-0002',
          sequence_no: 1,
          title: 'Q1 Logistics Tranche',
          due_date: '2026-03-01',
          amount: '6600.0000',
          paid_amount: '6600.0000',
          status: InstallmentStatus.PAID,
        },
        {
          key: 'CMT2-2',
          commitment_no: 'CMT-2026-0002',
          sequence_no: 2,
          title: 'Q2 Logistics Tranche',
          due_date: '2026-04-01',
          amount: '6600.0000',
          paid_amount: '0.0000',
          status: InstallmentStatus.DUE,
        },
        {
          key: 'CMT2-3',
          commitment_no: 'CMT-2026-0002',
          sequence_no: 3,
          title: 'Q3-Q4 Logistics Tranche',
          due_date: '2026-07-01',
          amount: '6600.0000',
          paid_amount: '0.0000',
          status: InstallmentStatus.SCHEDULED,
        },
        {
          key: 'CMT3-1',
          commitment_no: 'CMT-2026-0003',
          sequence_no: 1,
          title: 'Hardware Delivery & Commissioning',
          due_date: '2026-03-20',
          amount: '9350.0000',
          paid_amount: '0.0000',
          status: InstallmentStatus.OVERDUE,
        },
      ];

      for (const inst of installmentsSpec) {
        const commitmentId = commitmentIds[inst.commitment_no]!;
        const existing = await tx.installment.findFirst({
          where: {
            company_id: companyId,
            commitment_id: commitmentId,
            sequence_no: inst.sequence_no,
          },
        });
        if (existing) {
          installmentIds[inst.key] = existing.id;
        } else {
          const created = await tx.installment.create({
            data: {
              company_id: companyId,
              commitment_id: commitmentId,
              sequence_no: inst.sequence_no,
              title: inst.title,
              due_date: utcDate(inst.due_date),
              amount: dec(inst.amount),
              base_amount: dec(inst.amount),
              paid_amount: dec(inst.paid_amount),
              status: inst.status,
            },
          });
          installmentIds[inst.key] = created.id;
        }
      }

      // Payments
      const paymentsSpec = [
        {
          voucher_no: 'PAY-2026-0001',
          department_id: opsDeptId,
          pr_no: 'PRQ-2026-0001',
          commitment_no: 'CMT-2026-0001',
          installment_key: 'CMT1-1',
          payee_id: payeeIds['PAY-ANGKOR-PKG']!,
          budget_line_id: budgetLineIds['OPS-RAW']!,
          method: PaymentMethod.ABA,
          bank_ref: 'ABA-TXN-882101',
          paid_at: '2026-01-25',
          subtotal: '6000.0000',
          tax: '600.0000',
          total: '6600.0000',
          currency_code: 'USD',
          fx_rate: '1.000000',
          base_amount: '6600.0000',
        },
        {
          voucher_no: 'PAY-2026-0002',
          department_id: opsDeptId,
          pr_no: 'PRQ-2026-0001',
          commitment_no: 'CMT-2026-0001',
          installment_key: 'CMT1-2',
          payee_id: payeeIds['PAY-ANGKOR-PKG']!,
          budget_line_id: budgetLineIds['OPS-RAW']!,
          method: PaymentMethod.ABA,
          bank_ref: 'ABA-TXN-894420',
          paid_at: '2026-02-15',
          subtotal: '6000.0000',
          tax: '600.0000',
          total: '6600.0000',
          currency_code: 'USD',
          fx_rate: '1.000000',
          base_amount: '6600.0000',
        },
        {
          voucher_no: 'PAY-2026-0003',
          department_id: opsDeptId,
          pr_no: 'PRQ-2026-0002',
          commitment_no: null,
          installment_key: null,
          payee_id: payeeIds['PAY-EDC-KH']!,
          budget_line_id: budgetLineIds['OPS-LOG']!,
          method: PaymentMethod.ACLEDA,
          bank_ref: 'ACL-EDC-202602',
          paid_at: '2026-02-28',
          subtotal: '16260000.0000',
          tax: '0.0000',
          total: '16260000.0000',
          currency_code: 'KHR',
          fx_rate: '0.000246',
          base_amount: '4000.0000',
        },
        {
          voucher_no: 'PAY-2026-0004',
          department_id: opsDeptId,
          pr_no: 'PRQ-2026-0003',
          commitment_no: 'CMT-2026-0002',
          installment_key: 'CMT2-1',
          payee_id: payeeIds['PAY-MEKONG-COLD']!,
          budget_line_id: budgetLineIds['OPS-LOG']!,
          method: PaymentMethod.BANK_TRANSFER,
          bank_ref: 'FT-20260301-MK',
          paid_at: '2026-03-01',
          subtotal: '6000.0000',
          tax: '600.0000',
          total: '6600.0000',
          currency_code: 'USD',
          fx_rate: '1.000000',
          base_amount: '6600.0000',
        },
      ];

      for (const pay of paymentsSpec) {
        const existing = await tx.payment.findFirst({
          where: { company_id: companyId, voucher_no: pay.voucher_no },
        });
        if (!existing) {
          await tx.payment.create({
            data: {
              company_id: companyId,
              voucher_no: pay.voucher_no,
              department_id: pay.department_id,
              payment_request_id: prIds[pay.pr_no]!,
              commitment_id: pay.commitment_no ? commitmentIds[pay.commitment_no]! : null,
              installment_id: pay.installment_key ? installmentIds[pay.installment_key]! : null,
              payee_id: pay.payee_id,
              budget_line_id: pay.budget_line_id,
              payment_type: PaymentType.STANDARD,
              payment_method: pay.method,
              bank_reference: pay.bank_ref,
              paid_at: utcDate(pay.paid_at),
              status: PaymentStatus.POSTED,
              subtotal_amount: dec(pay.subtotal),
              tax_amount: dec(pay.tax),
              total_amount: dec(pay.total),
              currency_code: pay.currency_code,
              exchange_rate_to_base: dec(pay.fx_rate),
              base_currency_code: 'USD',
              base_amount: dec(pay.base_amount),
              created_by_user_id: financeUserId,
            },
          });
        }
      }

      // =========================================================================
      // M2 HR & SCHEDULE: Employees, Payroll, ExpenseClaims, CashAdvances, Leave, Holidays
      // =========================================================================
      const employeesSpec = [
        {
          employee_code: 'EMP-001',
          name: 'Sokha Operations Lead',
          job_title: 'Operations Manager',
          department_id: opsDeptId,
          user_id: leadUserId,
          email: 'lead@jl.local',
          base_salary: '1800.0000',
          bank_name: 'ABA Bank',
          bank_account_no: '001122334',
          status: EmployeeStatus.ACTIVE,
        },
        {
          employee_code: 'EMP-002',
          name: 'Dara Finance Officer',
          job_title: 'Senior Accountant',
          department_id: finDeptId,
          user_id: financeUserId,
          email: 'finance@jl.local',
          base_salary: '1650.0000',
          bank_name: 'ABA Bank',
          bank_account_no: '002233445',
          status: EmployeeStatus.ACTIVE,
        },
        {
          employee_code: 'EMP-003',
          name: 'Bopha HR Coordinator',
          job_title: 'HR & Admin Specialist',
          department_id: hrDeptId,
          user_id: memberUserId,
          email: 'member@jl.local',
          base_salary: '950.0000',
          bank_name: 'ACLEDA Bank',
          bank_account_no: '003344556',
          status: EmployeeStatus.ACTIVE,
        },
        {
          employee_code: 'EMP-004',
          name: 'Vannak Production Supervisor',
          job_title: 'Production Line Supervisor',
          department_id: opsDeptId,
          user_id: null,
          email: 'vannak@jl.local',
          base_salary: '850.0000',
          bank_name: 'ABA Bank',
          bank_account_no: '004455667',
          status: EmployeeStatus.ACTIVE,
        },
        {
          employee_code: 'EMP-005',
          name: 'Sreynoch QA Specialist',
          job_title: 'Food Safety & QA Officer',
          department_id: opsDeptId,
          user_id: null,
          email: 'sreynoch@jl.local',
          base_salary: '780.0000',
          bank_name: 'Wing Bank',
          bank_account_no: '005566778',
          status: EmployeeStatus.ON_LEAVE,
        },
        {
          employee_code: 'EMP-006',
          name: 'Rithy IT Support',
          job_title: 'Systems & Network Technician',
          department_id: itDeptId,
          user_id: adminUserId,
          email: 'admin@jl.local',
          base_salary: '1400.0000',
          bank_name: 'ABA Bank',
          bank_account_no: '006677889',
          status: EmployeeStatus.ACTIVE,
        },
      ];

      const employeeIds: Record<string, string> = {};
      for (const emp of employeesSpec) {
        const existing = await tx.employee.findFirst({
          where: { company_id: companyId, employee_code: emp.employee_code },
        });
        if (existing) {
          employeeIds[emp.employee_code] = existing.id;
        } else {
          const created = await tx.employee.create({
            data: {
              company_id: companyId,
              department_id: emp.department_id,
              user_id: emp.user_id,
              employee_code: emp.employee_code,
              name: emp.name,
              job_title: emp.job_title,
              email: emp.email,
              hire_date: utcDate('2025-01-15'),
              base_salary: dec(emp.base_salary),
              currency_code: 'USD',
              bank_name: emp.bank_name,
              bank_account_no: emp.bank_account_no,
              status: emp.status,
            },
          });
          employeeIds[emp.employee_code] = created.id;
        }
      }

      // Cash Advances (create before PayrollLines so we can reference one if needed)
      const cashAdvancesSpec = [
        {
          advance_no: 'ADV-2026-0001',
          employee_code: 'EMP-004',
          department_id: opsDeptId,
          title: 'Provincial Market Delivery Float',
          amount: '300.0000',
          settled_amount: '300.0000',
          status: CashAdvanceStatus.SETTLED,
        },
        {
          advance_no: 'ADV-2026-0002',
          employee_code: 'EMP-001',
          department_id: opsDeptId,
          title: 'Battambang Supplier Site Visit',
          amount: '500.0000',
          settled_amount: '250.0000',
          status: CashAdvanceStatus.PARTIALLY_SETTLED,
        },
        {
          advance_no: 'ADV-2026-0003',
          employee_code: 'EMP-005',
          department_id: opsDeptId,
          title: 'Lab Testing Consumables Float',
          amount: '200.0000',
          settled_amount: '0.0000',
          status: CashAdvanceStatus.APPROVED,
        },
        {
          advance_no: 'ADV-2026-0004',
          employee_code: 'EMP-003',
          department_id: hrDeptId,
          title: 'Staff Teambuilding Venue Deposit',
          amount: '400.0000',
          settled_amount: '0.0000',
          status: CashAdvanceStatus.PENDING,
        },
      ];

      const cashAdvanceIds: Record<string, string> = {};
      for (const adv of cashAdvancesSpec) {
        const existing = await tx.cashAdvance.findFirst({
          where: { company_id: companyId, advance_no: adv.advance_no },
        });
        if (existing) {
          cashAdvanceIds[adv.advance_no] = existing.id;
        } else {
          const created = await tx.cashAdvance.create({
            data: {
              company_id: companyId,
              advance_no: adv.advance_no,
              employee_id: employeeIds[adv.employee_code]!,
              department_id: adv.department_id,
              title: adv.title,
              requested_date: utcDate('2026-02-10'),
              amount: dec(adv.amount),
              settled_amount: dec(adv.settled_amount),
              currency_code: 'USD',
              exchange_rate_to_base: dec('1.000000'),
              base_currency_code: 'USD',
              base_amount: dec(adv.amount),
              status: adv.status,
              approved_by_user_id:
                adv.status === CashAdvanceStatus.PENDING ? null : financeUserId,
              approved_at:
                adv.status === CashAdvanceStatus.PENDING ? null : utcDate('2026-02-11'),
              created_by_user_id: memberUserId,
            },
          });
          cashAdvanceIds[adv.advance_no] = created.id;
        }
      }

      // Payroll Batches + Payroll Lines
      const payrollBatchesSpec = [
        {
          batch_no: 'PRL-2026-02',
          period_year: 2026,
          period_month: 2,
          title: 'February 2026 Monthly Payroll',
          status: PayrollBatchStatus.PAID,
        },
        {
          batch_no: 'PRL-2026-03',
          period_year: 2026,
          period_month: 3,
          title: 'March 2026 Monthly Payroll',
          status: PayrollBatchStatus.SUBMITTED,
        },
      ];

      for (const pb of payrollBatchesSpec) {
        const existing = await tx.payrollBatch.findFirst({
          where: { company_id: companyId, batch_no: pb.batch_no },
        });
        if (!existing) {
          let totalBase = 0;
          let totalAllow = 0;
          let totalDed = 0;
          let totalNet = 0;

          const linesData = employeesSpec.map((emp, idx) => {
            const base = Number(emp.base_salary);
            const allow = idx % 2 === 0 ? 50 : 25;
            const ded = pb.batch_no === 'PRL-2026-02' && emp.employee_code === 'EMP-004' ? 100 : 0;
            const net = base + allow - ded;
            totalBase += base;
            totalAllow += allow;
            totalDed += ded;
            totalNet += net;
            return {
              employee_id: employeeIds[emp.employee_code]!,
              cash_advance_id:
                pb.batch_no === 'PRL-2026-02' && emp.employee_code === 'EMP-004'
                  ? cashAdvanceIds['ADV-2026-0001']!
                  : null,
              base_salary: dec(base.toFixed(4)),
              allowances: dec(allow.toFixed(4)),
              advance_deductions: dec(ded.toFixed(4)),
              other_deductions: dec('0.0000'),
              net_amount: dec(net.toFixed(4)),
              bank_name_snapshot: emp.bank_name,
              bank_account_no_snapshot: emp.bank_account_no,
            };
          });

          const createdBatch = await tx.payrollBatch.create({
            data: {
              company_id: companyId,
              batch_no: pb.batch_no,
              period_year: pb.period_year,
              period_month: pb.period_month,
              title: pb.title,
              status: pb.status,
              currency_code: 'USD',
              exchange_rate_to_base: dec('1.000000'),
              base_currency_code: 'USD',
              total_base_salary: dec(totalBase.toFixed(4)),
              total_allowances: dec(totalAllow.toFixed(4)),
              total_deductions: dec(totalDed.toFixed(4)),
              total_net_amount: dec(totalNet.toFixed(4)),
              base_amount: dec(totalNet.toFixed(4)),
              created_by_user_id: memberUserId,
              submitted_at: utcDate(`2026-0${pb.period_month}-25`),
            },
          });

          for (const line of linesData) {
            await tx.payrollLine.create({
              data: {
                company_id: companyId,
                payroll_batch_id: createdBatch.id,
                employee_id: line.employee_id,
                cash_advance_id: line.cash_advance_id,
                base_salary: line.base_salary,
                allowances: line.allowances,
                advance_deductions: line.advance_deductions,
                other_deductions: line.other_deductions,
                net_amount: line.net_amount,
                currency_code: 'USD',
                exchange_rate_to_base: dec('1.000000'),
                base_currency_code: 'USD',
                base_net_amount: line.net_amount,
                bank_name_snapshot: line.bank_name_snapshot,
                bank_account_no_snapshot: line.bank_account_no_snapshot,
              },
            });
          }
        }
      }

      // Expense Claims
      const expenseClaimsSpec = [
        {
          claim_no: 'EXP-2026-0001',
          employee_code: 'EMP-001',
          department_id: opsDeptId,
          title: 'Fuel & Toll Receipts - Kampot Route',
          amount: '145.5000',
          status: ClaimStatus.PAID,
          claim_date: '2026-02-18',
        },
        {
          claim_no: 'EXP-2026-0002',
          employee_code: 'EMP-002',
          department_id: finDeptId,
          title: 'GDT Tax Stamp & Courier Fees',
          amount: '68.0000',
          status: ClaimStatus.APPROVED,
          claim_date: '2026-03-08',
        },
        {
          claim_no: 'EXP-2026-0003',
          employee_code: 'EMP-003',
          department_id: hrDeptId,
          title: 'First-Aid Kit Restock for Plant 1',
          amount: '92.0000',
          status: ClaimStatus.PENDING,
          claim_date: '2026-03-21',
        },
        {
          claim_no: 'EXP-2026-0004',
          employee_code: 'EMP-004',
          department_id: opsDeptId,
          title: 'Unapproved Overtime Meal Claim',
          amount: '45.0000',
          status: ClaimStatus.REJECTED,
          claim_date: '2026-03-01',
        },
      ];

      for (const ec of expenseClaimsSpec) {
        const existing = await tx.expenseClaim.findFirst({
          where: { company_id: companyId, claim_no: ec.claim_no },
        });
        if (!existing) {
          await tx.expenseClaim.create({
            data: {
              company_id: companyId,
              claim_no: ec.claim_no,
              employee_id: employeeIds[ec.employee_code]!,
              department_id: ec.department_id,
              title: ec.title,
              claim_date: utcDate(ec.claim_date),
              amount: dec(ec.amount),
              currency_code: 'USD',
              exchange_rate_to_base: dec('1.000000'),
              base_currency_code: 'USD',
              base_amount: dec(ec.amount),
              status: ec.status,
              approved_by_user_id:
                ec.status === ClaimStatus.APPROVED || ec.status === ClaimStatus.PAID
                  ? financeUserId
                  : null,
              approved_at:
                ec.status === ClaimStatus.APPROVED || ec.status === ClaimStatus.PAID
                  ? utcDate(ec.claim_date)
                  : null,
              rejection_reason:
                ec.status === ClaimStatus.REJECTED ? 'Missing supervisor pre-approval.' : null,
              created_by_user_id: memberUserId,
            },
          });
        }
      }

      // Leave Requests
      const leaveRequestsSpec = [
        {
          request_no: 'LVR-2026-0001',
          employee_code: 'EMP-005',
          department_id: opsDeptId,
          leave_type: LeaveType.ANNUAL,
          start_date: '2026-03-25',
          end_date: '2026-03-28',
          days_count: '4.00',
          status: LeaveRequestStatus.APPROVED,
          reason: 'Family travel to Siem Reap.',
        },
        {
          request_no: 'LVR-2026-0002',
          employee_code: 'EMP-004',
          department_id: opsDeptId,
          leave_type: LeaveType.SICK,
          start_date: '2026-03-10',
          end_date: '2026-03-11',
          days_count: '2.00',
          status: LeaveRequestStatus.APPROVED,
          reason: 'Medical checkup and recovery.',
        },
        {
          request_no: 'LVR-2026-0003',
          employee_code: 'EMP-003',
          department_id: hrDeptId,
          leave_type: LeaveType.ANNUAL,
          start_date: '2026-04-17',
          end_date: '2026-04-18',
          days_count: '2.00',
          status: LeaveRequestStatus.PENDING,
          reason: 'Extended Khmer New Year family leave.',
        },
        {
          request_no: 'LVR-2026-0004',
          employee_code: 'EMP-002',
          department_id: finDeptId,
          leave_type: LeaveType.UNPAID,
          start_date: '2026-05-04',
          end_date: '2026-05-05',
          days_count: '2.00',
          status: LeaveRequestStatus.PENDING,
          reason: 'Personal administrative matters.',
        },
        {
          request_no: 'LVR-2026-0005',
          employee_code: 'EMP-001',
          department_id: opsDeptId,
          leave_type: LeaveType.ANNUAL,
          start_date: '2026-02-20',
          end_date: '2026-02-21',
          days_count: '2.00',
          status: LeaveRequestStatus.REJECTED,
          reason: 'Overlapped with quarterly audit.',
        },
      ];

      for (const lv of leaveRequestsSpec) {
        const existing = await tx.leaveRequest.findFirst({
          where: { company_id: companyId, request_no: lv.request_no },
        });
        if (!existing) {
          await tx.leaveRequest.create({
            data: {
              company_id: companyId,
              request_no: lv.request_no,
              employee_id: employeeIds[lv.employee_code]!,
              department_id: lv.department_id,
              leave_type: lv.leave_type,
              start_date: utcDate(lv.start_date),
              end_date: utcDate(lv.end_date),
              days_count: dec(lv.days_count),
              reason: lv.reason,
              status: lv.status,
              reviewed_by_user_id:
                lv.status === LeaveRequestStatus.PENDING ? null : managerUserId,
              reviewed_at:
                lv.status === LeaveRequestStatus.PENDING ? null : utcDate(lv.start_date),
              created_by_user_id: memberUserId,
            },
          });
        }
      }

      // Holidays (Cambodia 2026)
      const holidaysSpec = [
        { date: '2026-01-01', name: 'International New Year Day' },
        { date: '2026-01-07', name: 'Victory over Genocide Day' },
        { date: '2026-03-08', name: 'International Women Day' },
        { date: '2026-04-14', name: 'Khmer New Year (Day 1)' },
        { date: '2026-04-15', name: 'Khmer New Year (Day 2)' },
        { date: '2026-04-16', name: 'Khmer New Year (Day 3)' },
        { date: '2026-05-01', name: 'International Labor Day' },
        { date: '2026-11-09', name: 'Independence Day' },
      ];

      for (const h of holidaysSpec) {
        const existing = await tx.holiday.findFirst({
          where: {
            company_id: companyId,
            date: utcDate(h.date),
            country_code: 'KH',
            name: h.name,
          },
        });
        if (!existing) {
          await tx.holiday.create({
            data: {
              company_id: companyId,
              date: utcDate(h.date),
              name: h.name,
              is_public_holiday: true,
              country_code: 'KH',
              is_custom: false,
              source: 'SEED_KH_2026',
            },
          });
        }
      }

      // =========================================================================
      // M3 IT & PROJECTS: SaaS, Domains, Hardware, IT Tickets, Projects, WBS, Tasks, Risks
      // =========================================================================
      const saasSpec = [
        {
          name: 'Google Workspace Business Standard',
          vendor: 'Google',
          billing_cycle: BillingCycle.MONTHLY,
          seat_count: 25,
          cost: '300.0000',
          renewal_date: '2026-04-01',
          status: SaasSubscriptionStatus.ACTIVE,
        },
        {
          name: 'Cloudflare R2 & Zero Trust',
          vendor: 'Cloudflare',
          billing_cycle: BillingCycle.MONTHLY,
          seat_count: 10,
          cost: '85.0000',
          renewal_date: '2026-04-05',
          status: SaasSubscriptionStatus.ACTIVE,
        },
        {
          name: 'GitHub Team',
          vendor: 'GitHub',
          billing_cycle: BillingCycle.ANNUAL,
          seat_count: 8,
          cost: '384.0000',
          renewal_date: '2026-09-15',
          status: SaasSubscriptionStatus.ACTIVE,
        },
        {
          name: 'Figma Organization',
          vendor: 'Figma',
          billing_cycle: BillingCycle.MONTHLY,
          seat_count: 3,
          cost: '135.0000',
          renewal_date: '2026-04-12',
          status: SaasSubscriptionStatus.PAUSED,
        },
      ];

      for (const s of saasSpec) {
        const existing = await tx.saasSubscription.findFirst({
          where: { company_id: companyId, name: s.name },
        });
        if (!existing) {
          await tx.saasSubscription.create({
            data: {
              company_id: companyId,
              department_id: itDeptId,
              name: s.name,
              vendor: s.vendor,
              billing_cycle: s.billing_cycle,
              seat_count: s.seat_count,
              cost: dec(s.cost),
              currency_code: 'USD',
              exchange_rate_to_base: dec('1.000000'),
              base_currency_code: 'USD',
              base_cost: dec(s.cost),
              renewal_date: utcDate(s.renewal_date),
              auto_renew: true,
              status: s.status,
              created_by_user_id: adminUserId,
            },
          });
        }
      }

      // Domain & SSL Assets
      const domainsSpec = [
        {
          domain_name: 'sepakamjl.com',
          registrar: 'Cloudflare Registrar',
          ssl_expiry_date: '2026-06-15',
          domain_expiry_date: '2027-01-10',
          cost: '12.0000',
          status: DomainSslStatus.ACTIVE,
        },
        {
          domain_name: 'jlfood.com.kh',
          registrar: 'TRC Cambodia',
          ssl_expiry_date: '2026-04-18',
          domain_expiry_date: '2026-05-01',
          cost: '45.0000',
          status: DomainSslStatus.EXPIRING_SOON,
        },
      ];

      for (const d of domainsSpec) {
        const existing = await tx.domainSslAsset.findFirst({
          where: { company_id: companyId, domain_name: d.domain_name },
        });
        if (!existing) {
          await tx.domainSslAsset.create({
            data: {
              company_id: companyId,
              department_id: itDeptId,
              domain_name: d.domain_name,
              registrar: d.registrar,
              ssl_expiry_date: utcDate(d.ssl_expiry_date),
              domain_expiry_date: utcDate(d.domain_expiry_date),
              cost: dec(d.cost),
              currency_code: 'USD',
              exchange_rate_to_base: dec('1.000000'),
              base_currency_code: 'USD',
              base_cost: dec(d.cost),
              status: d.status,
              created_by_user_id: adminUserId,
            },
          });
        }
      }

      // Hardware Assets (IT Assets)
      const hardwareSpec = [
        {
          asset_tag: 'IT-LAP-001',
          category: 'Laptop',
          model_name: 'MacBook Pro 14" M3',
          serial_number: 'C02JL001M3',
          purchase_cost: '1999.0000',
          assigned_emp: 'EMP-006',
          status: HardwareAssetStatus.ASSIGNED,
        },
        {
          asset_tag: 'IT-LAP-002',
          category: 'Laptop',
          model_name: 'Dell Latitude 5440',
          serial_number: 'DL5440-8821',
          purchase_cost: '1150.0000',
          assigned_emp: 'EMP-002',
          status: HardwareAssetStatus.ASSIGNED,
        },
        {
          asset_tag: 'IT-LAP-003',
          category: 'Laptop',
          model_name: 'Dell Latitude 5440',
          serial_number: 'DL5440-8822',
          purchase_cost: '1150.0000',
          assigned_emp: null,
          status: HardwareAssetStatus.IN_STOCK,
        },
        {
          asset_tag: 'IT-NET-001',
          category: 'Network',
          model_name: 'Ubiquiti UniFi Pro 24 PoE',
          serial_number: 'UBNT-24POE-19',
          purchase_cost: '699.0000',
          assigned_emp: null,
          status: HardwareAssetStatus.ASSIGNED,
        },
        {
          asset_tag: 'IT-PRT-001',
          category: 'Printer',
          model_name: 'Zebra ZT231 Thermal Barcode',
          serial_number: 'ZBR-ZT231-44',
          purchase_cost: '820.0000',
          assigned_emp: 'EMP-004',
          status: HardwareAssetStatus.MAINTENANCE,
        },
      ];

      for (const hw of hardwareSpec) {
        const existing = await tx.hardwareAsset.findFirst({
          where: { company_id: companyId, asset_tag: hw.asset_tag },
        });
        if (!existing) {
          await tx.hardwareAsset.create({
            data: {
              company_id: companyId,
              department_id: itDeptId,
              asset_tag: hw.asset_tag,
              category: hw.category,
              model_name: hw.model_name,
              serial_number: hw.serial_number,
              warranty_expiry: utcDate('2028-01-15'),
              purchase_cost: dec(hw.purchase_cost),
              currency_code: 'USD',
              assigned_employee_id: hw.assigned_emp ? employeeIds[hw.assigned_emp]! : null,
              status: hw.status,
              created_by_user_id: adminUserId,
            },
          });
        }
      }

      // IT Ticket Requests
      const ticketsSpec = [
        {
          ticket_no: 'ITK-2026-0001',
          title: 'Provision Zebra Barcode Printer Replacement',
          request_kind: ItRequestKind.PURCHASE,
          priority: ItTicketPriority.HIGH,
          estimated_cost: '850.0000',
          status: ItTicketStatus.PENDING_FINANCE,
          requester_user_id: leadUserId,
        },
        {
          ticket_no: 'ITK-2026-0002',
          title: 'Cold Room Wi-Fi Access Point Signal Drop',
          request_kind: ItRequestKind.SUPPORT,
          priority: ItTicketPriority.URGENT,
          estimated_cost: null,
          status: ItTicketStatus.IN_PROGRESS,
          requester_user_id: leadUserId,
        },
        {
          ticket_no: 'ITK-2026-0003',
          title: 'Setup Google Workspace for New QA Officer',
          request_kind: ItRequestKind.SUPPORT,
          priority: ItTicketPriority.MEDIUM,
          estimated_cost: '12.0000',
          status: ItTicketStatus.RESOLVED,
          requester_user_id: memberUserId,
        },
        {
          ticket_no: 'ITK-2026-0004',
          title: 'Request Backup UPS for Finance Server',
          request_kind: ItRequestKind.PURCHASE,
          priority: ItTicketPriority.LOW,
          estimated_cost: '320.0000',
          status: ItTicketStatus.OPEN,
          requester_user_id: financeUserId,
        },
      ];

      for (const tk of ticketsSpec) {
        const existing = await tx.itTicketRequest.findFirst({
          where: { company_id: companyId, ticket_no: tk.ticket_no },
        });
        if (!existing) {
          await tx.itTicketRequest.create({
            data: {
              company_id: companyId,
              ticket_no: tk.ticket_no,
              department_id: itDeptId,
              requester_user_id: tk.requester_user_id,
              assigned_to_user_id: adminUserId,
              title: tk.title,
              request_kind: tk.request_kind,
              priority: tk.priority,
              estimated_cost: tk.estimated_cost ? dec(tk.estimated_cost) : null,
              currency_code: 'USD',
              budget_line_id: budgetLineIds['IT-HW']!,
              status: tk.status,
              resolved_at: tk.status === ItTicketStatus.RESOLVED ? utcDate('2026-03-10') : null,
            },
          });
        }
      }

      // Projects, ProjectPhases (WBS Nodes), ProjectActivities (Tasks), RiskItems
      const projectsSpec = [
        {
          project_no: 'PRJ-2026-0001',
          name: 'Cold Storage Bay B Expansion',
          description: 'Add 120 sqm blast-chiller capacity at Phnom Penh Plant 1.',
          department_id: opsDeptId,
          budget_id: budgetIds['FY2026-OPS']!,
          status: ProjectStatus.ACTIVE,
          start_date: '2026-01-15',
          target_end_date: '2026-06-30',
          weighted_progress: '55.00',
          phases: [
            {
              name: '1. Civil & Insulation Works',
              weight: '0.4000',
              activities: [
                {
                  name: 'Site Prep & Slab Pouring',
                  weight: '0.5000',
                  percent_complete: '100.00',
                  status: ProjectActivityStatus.DONE,
                  baseline_start: '2026-01-15',
                  baseline_end: '2026-02-10',
                  assignee: leadUserId,
                },
                {
                  name: 'Insulated Panel Installation',
                  weight: '0.5000',
                  percent_complete: '100.00',
                  status: ProjectActivityStatus.DONE,
                  baseline_start: '2026-02-11',
                  baseline_end: '2026-03-05',
                  assignee: leadUserId,
                },
              ],
            },
            {
              name: '2. Refrigeration & Commissioning',
              weight: '0.6000',
              activities: [
                {
                  name: 'Compressor & Evaporator Mounting',
                  weight: '0.6000',
                  percent_complete: '40.00',
                  status: ProjectActivityStatus.IN_PROGRESS,
                  baseline_start: '2026-03-06',
                  baseline_end: '2026-04-20',
                  assignee: leadUserId,
                },
                {
                  name: '72-Hour Thermal Load Testing',
                  weight: '0.4000',
                  percent_complete: '0.00',
                  status: ProjectActivityStatus.TODO,
                  baseline_start: '2026-04-21',
                  baseline_end: '2026-05-15',
                  assignee: adminUserId,
                },
              ],
            },
          ],
          risks: [
            {
              title: 'Compressor Import Customs Delay',
              likelihood: RiskLevel.MEDIUM,
              impact: RiskLevel.HIGH,
              status: RiskStatus.MITIGATING,
              mitigation_plan: 'Pre-cleared HS codes with freight forwarder.',
            },
          ],
        },
        {
          project_no: 'PRJ-2026-0002',
          name: 'JL Payment & Operations Platform Rollout',
          description: 'Company-wide adoption of M1-M5 finance, HR, and IT controls.',
          department_id: itDeptId,
          budget_id: budgetIds['FY2026-CORP']!,
          status: ProjectStatus.ACTIVE,
          start_date: '2026-02-01',
          target_end_date: '2026-05-31',
          weighted_progress: '70.00',
          phases: [
            {
              name: '1. Data Migration & UAT',
              weight: '0.5000',
              activities: [
                {
                  name: 'Import Payees & Chart of Budgets',
                  weight: '0.5000',
                  percent_complete: '100.00',
                  status: ProjectActivityStatus.DONE,
                  baseline_start: '2026-02-01',
                  baseline_end: '2026-02-20',
                  assignee: financeUserId,
                },
                {
                  name: 'Finance & Dept Lead UAT Sign-off',
                  weight: '0.5000',
                  percent_complete: '80.00',
                  status: ProjectActivityStatus.IN_PROGRESS,
                  baseline_start: '2026-02-21',
                  baseline_end: '2026-03-31',
                  assignee: adminUserId,
                },
              ],
            },
            {
              name: '2. Staff Training & Go-Live',
              weight: '0.5000',
              activities: [
                {
                  name: 'Khmer / English User Training',
                  weight: '1.0000',
                  percent_complete: '50.00',
                  status: ProjectActivityStatus.IN_PROGRESS,
                  baseline_start: '2026-03-15',
                  baseline_end: '2026-04-30',
                  assignee: memberUserId,
                },
              ],
            },
          ],
          risks: [
            {
              title: 'Delayed Bank Statement CSV Standardization',
              likelihood: RiskLevel.LOW,
              impact: RiskLevel.MEDIUM,
              status: RiskStatus.OPEN,
              mitigation_plan: 'Use ABA & ACLEDA column mapping templates.',
            },
          ],
        },
        {
          project_no: 'PRJ-2026-0003',
          name: 'Automated Sausage Packaging Line Upgrade',
          description: 'Evaluate and procure high-speed vacuum thermoformer.',
          department_id: opsDeptId,
          budget_id: budgetIds['FY2026-OPS']!,
          status: ProjectStatus.PLANNING,
          start_date: '2026-06-01',
          target_end_date: '2026-10-31',
          weighted_progress: '0.00',
          phases: [
            {
              name: '1. Vendor RFP & Technical Evaluation',
              weight: '1.0000',
              activities: [
                {
                  name: 'Collect 3 Vendor Quotations',
                  weight: '1.0000',
                  percent_complete: '0.00',
                  status: ProjectActivityStatus.TODO,
                  baseline_start: '2026-06-01',
                  baseline_end: '2026-06-30',
                  assignee: leadUserId,
                },
              ],
            },
          ],
          risks: [],
        },
      ];

      for (const prj of projectsSpec) {
        const existing = await tx.project.findFirst({
          where: { company_id: companyId, project_no: prj.project_no },
        });
        if (!existing) {
          const createdProject = await tx.project.create({
            data: {
              company_id: companyId,
              project_no: prj.project_no,
              department_id: prj.department_id,
              budget_id: prj.budget_id,
              name: prj.name,
              description: prj.description,
              status: prj.status,
              start_date: utcDate(prj.start_date),
              target_end_date: utcDate(prj.target_end_date),
              weighted_progress: dec(prj.weighted_progress),
              created_by_user_id: leadUserId,
            },
          });

          for (let pIdx = 0; pIdx < prj.phases.length; pIdx++) {
            const ph = prj.phases[pIdx]!;
            const createdPhase = await tx.projectPhase.create({
              data: {
                company_id: companyId,
                project_id: createdProject.id,
                name: ph.name,
                sort_order: pIdx + 1,
                weight: dec(ph.weight),
              },
            });

            for (let aIdx = 0; aIdx < ph.activities.length; aIdx++) {
              const act = ph.activities[aIdx]!;
              await tx.projectActivity.create({
                data: {
                  company_id: companyId,
                  project_id: createdProject.id,
                  phase_id: createdPhase.id,
                  name: act.name,
                  weight: dec(act.weight),
                  percent_complete: dec(act.percent_complete),
                  baseline_start: utcDate(act.baseline_start),
                  baseline_end: utcDate(act.baseline_end),
                  status: act.status,
                  sort_order: aIdx + 1,
                  assignee_user_id: act.assignee,
                },
              });
            }
          }

          for (const rk of prj.risks) {
            await tx.riskItem.create({
              data: {
                company_id: companyId,
                project_id: createdProject.id,
                title: rk.title,
                likelihood: rk.likelihood,
                impact: rk.impact,
                status: rk.status,
                mitigation_plan: rk.mitigation_plan,
                owner_user_id: leadUserId,
              },
            });
          }
        }
      }

      // =========================================================================
      // M4/M5: SavedFilterPresets & AuditLogs
      // =========================================================================
      const presetsSpec = [
        {
          page_key: 'expenses',
          name: 'Pending Approval (All Depts)',
          user_id: financeUserId,
          query_params_json: { status: 'PENDING_APPROVAL' },
          is_shared: true,
        },
        {
          page_key: 'expenses',
          name: 'Operations Paid Requests',
          user_id: leadUserId,
          query_params_json: { status: 'PAID', departmentCode: 'OPS' },
          is_shared: true,
        },
        {
          page_key: 'commitments',
          name: 'Active & Partially Paid POs',
          user_id: financeUserId,
          query_params_json: { status: 'ACTIVE,PARTIALLY_PAID' },
          is_shared: true,
        },
        {
          page_key: 'projects',
          name: 'Active Projects',
          user_id: adminUserId,
          query_params_json: { status: 'ACTIVE' },
          is_shared: true,
        },
      ];

      for (const preset of presetsSpec) {
        const existing = await tx.savedFilterPreset.findFirst({
          where: {
            company_id: companyId,
            page_key: preset.page_key,
            name: preset.name,
          },
        });
        if (!existing) {
          await tx.savedFilterPreset.create({
            data: {
              company_id: companyId,
              user_id: preset.user_id,
              page_key: preset.page_key,
              name: preset.name,
              query_params_json: preset.query_params_json,
              is_shared: preset.is_shared,
            },
          });
        }
      }

      // Audit Logs
      const auditSpecs = [
        {
          actor_user_id: managerUserId,
          entity_type: 'Budget',
          entity_id: budgetIds['FY2026-OPS']!,
          action: 'BUDGET_APPROVED',
          after_json: { code: 'FY2026-OPS', total_approved_amount: '185000.0000' },
        },
        {
          actor_user_id: financeUserId,
          entity_type: 'PaymentRequest',
          entity_id: prIds['PRQ-2026-0001']!,
          action: 'PAYMENT_REQUEST_APPROVED',
          after_json: { request_no: 'PRQ-2026-0001', status: 'APPROVED' },
        },
        {
          actor_user_id: financeUserId,
          entity_type: 'Payment',
          entity_id: 'PAY-2026-0001',
          action: 'PAYMENT_POSTED',
          after_json: { voucher_no: 'PAY-2026-0001', amount: '6600.0000' },
        },
        {
          actor_user_id: leadUserId,
          entity_type: 'PaymentRequest',
          entity_id: prIds['PRQ-2026-0008']!,
          action: 'PAYMENT_REQUEST_REJECTED',
          after_json: { request_no: 'PRQ-2026-0008', reason: 'Deferred to Q3 budget review.' },
        },
      ];

      for (const au of auditSpecs) {
        const existing = await tx.auditLog.findFirst({
          where: {
            company_id: companyId,
            entity_type: au.entity_type,
            entity_id: au.entity_id,
            action: au.action,
          },
        });
        if (!existing) {
          await tx.auditLog.create({
            data: {
              company_id: companyId,
              actor_user_id: au.actor_user_id,
              entity_type: au.entity_type,
              entity_id: au.entity_id,
              action: au.action,
              after_json: au.after_json,
              ip_address: '127.0.0.1',
            },
          });
        }
      }

      // Collect exact counts
      const [
        companyMembers,
        budgets,
        budgetLines,
        planItems,
        budgetTransfers,
        requestTypes,
        payees,
        paymentRequests,
        approvalSteps,
        commitments,
        installments,
        payments,
        employees,
        payrollBatches,
        payrollLines,
        expenseClaims,
        cashAdvances,
        leaveRequests,
        holidays,
        saasSubscriptions,
        domainSslAssets,
        hardwareAssets,
        itTicketRequests,
        projects,
        projectPhases,
        projectActivities,
        riskItems,
        savedFilterPresets,
        auditLogs,
        rolePolicies,
        numberingSequences,
      ] = await Promise.all([
        tx.companyMember.count({ where: { company_id: companyId } }),
        tx.budget.count({ where: { company_id: companyId } }),
        tx.budgetLine.count({ where: { company_id: companyId } }),
        tx.planItem.count({ where: { company_id: companyId } }),
        tx.budgetTransfer.count({ where: { company_id: companyId } }),
        tx.requestType.count({ where: { company_id: companyId } }),
        tx.payee.count({ where: { company_id: companyId } }),
        tx.paymentRequest.count({ where: { company_id: companyId } }),
        tx.approvalStep.count({ where: { company_id: companyId } }),
        tx.commitment.count({ where: { company_id: companyId } }),
        tx.installment.count({ where: { company_id: companyId } }),
        tx.payment.count({ where: { company_id: companyId } }),
        tx.employee.count({ where: { company_id: companyId } }),
        tx.payrollBatch.count({ where: { company_id: companyId } }),
        tx.payrollLine.count({ where: { company_id: companyId } }),
        tx.expenseClaim.count({ where: { company_id: companyId } }),
        tx.cashAdvance.count({ where: { company_id: companyId } }),
        tx.leaveRequest.count({ where: { company_id: companyId } }),
        tx.holiday.count({ where: { company_id: companyId } }),
        tx.saasSubscription.count({ where: { company_id: companyId } }),
        tx.domainSslAsset.count({ where: { company_id: companyId } }),
        tx.hardwareAsset.count({ where: { company_id: companyId } }),
        tx.itTicketRequest.count({ where: { company_id: companyId } }),
        tx.project.count({ where: { company_id: companyId } }),
        tx.projectPhase.count({ where: { company_id: companyId } }),
        tx.projectActivity.count({ where: { company_id: companyId } }),
        tx.riskItem.count({ where: { company_id: companyId } }),
        tx.savedFilterPreset.count({ where: { company_id: companyId } }),
        tx.auditLog.count({ where: { company_id: companyId } }),
        tx.rolePolicy.count({ where: { company_id: companyId } }),
        tx.numberingSequence.count({ where: { company_id: companyId } }),
      ]);

      return {
        users: Object.keys(userIds).length,
        companyMembers,
        budgets,
        budgetLines,
        planItems,
        budgetTransfers,
        requestTypes,
        payees,
        paymentRequests,
        approvalSteps,
        commitments,
        installments,
        payments,
        employees,
        payrollBatches,
        payrollLines,
        expenseClaims,
        cashAdvances,
        leaveRequests,
        holidays,
        saasSubscriptions,
        domainSslAssets,
        hardwareAssets,
        itTicketRequests,
        projects,
        projectPhases,
        projectActivities,
        riskItems,
        savedFilterPresets,
        auditLogs,
        rolePolicies,
        numberingSequences,
      };
    },
    companyId,
  );

  return counts;
}

async function main(): Promise<void> {
  const db = createPgDatabase();
  try {
    const counts = await seedDevData(db.basePrisma);
    console.log('Dev seed completed:', JSON.stringify(counts, null, 2));
  } finally {
    await db.close();
  }
}

const invokedPath = process.argv[1];
if (invokedPath && import.meta.url === pathToFileURL(invokedPath).href) {
  main().catch((err: unknown) => {
    console.error('Dev seed failed:', err);
    process.exit(1);
  });
}
