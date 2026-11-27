-- M2 HR & Schedule Migration: Employees, PayrollBatches, PayrollLines, ExpenseClaims, CashAdvances, LeaveRequests, Holidays, GIN + pg_trgm, and FORCE ROW LEVEL SECURITY

-- Add rotatable ICS token version on CompanyMember
ALTER TABLE "company_members" ADD COLUMN "ics_token_version" INTEGER NOT NULL DEFAULT 1;

-- Enums
CREATE TYPE "EmployeeStatus" AS ENUM ('ACTIVE', 'ON_LEAVE', 'SUSPENDED', 'TERMINATED');
CREATE TYPE "PayrollBatchStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'PAID', 'CANCELLED');
CREATE TYPE "ClaimStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'PAID');
CREATE TYPE "CashAdvanceStatus" AS ENUM ('PENDING', 'APPROVED', 'PARTIALLY_SETTLED', 'SETTLED', 'REJECTED');
CREATE TYPE "LeaveType" AS ENUM ('ANNUAL', 'SICK', 'UNPAID');
CREATE TYPE "LeaveRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- 1. Employees
CREATE TABLE "employees" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "department_id" UUID NOT NULL,
  "user_id" UUID,
  "employee_code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "job_title" TEXT NOT NULL,
  "email" TEXT,
  "phone" TEXT,
  "hire_date" TIMESTAMPTZ(6),
  "contract_doc_key" TEXT,
  "id_doc_key" TEXT,
  "base_salary" DECIMAL(19, 4) NOT NULL,
  "currency_code" TEXT NOT NULL DEFAULT 'USD',
  "bank_name" TEXT,
  "bank_account_no" TEXT,
  "status" "EmployeeStatus" NOT NULL DEFAULT 'ACTIVE',
  "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "employees_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "employees_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "employees_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "employees_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "employees_company_id_employee_code_key" ON "employees"("company_id", "employee_code");
CREATE INDEX "employees_company_id_status_idx" ON "employees"("company_id", "status");
CREATE INDEX "employees_company_id_department_id_idx" ON "employees"("company_id", "department_id");
CREATE INDEX "employees_custom_fields_gin_idx" ON "employees" USING GIN ("custom_fields");
CREATE INDEX "employees_name_trgm_idx" ON "employees" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "employees_employee_code_trgm_idx" ON "employees" USING GIN ("employee_code" gin_trgm_ops);
CREATE INDEX "employees_job_title_trgm_idx" ON "employees" USING GIN ("job_title" gin_trgm_ops);

-- 2. PayrollBatches
CREATE TABLE "payroll_batches" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "batch_no" TEXT NOT NULL,
  "period_year" INTEGER NOT NULL,
  "period_month" INTEGER NOT NULL,
  "department_id" UUID,
  "title" TEXT NOT NULL,
  "description" TEXT,
  "status" "PayrollBatchStatus" NOT NULL DEFAULT 'DRAFT',
  "currency_code" TEXT NOT NULL DEFAULT 'USD',
  "exchange_rate_to_base" DECIMAL(19, 6) NOT NULL DEFAULT 1,
  "base_currency_code" TEXT NOT NULL DEFAULT 'USD',
  "total_base_salary" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "total_allowances" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "total_deductions" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "total_net_amount" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "base_amount" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "payment_request_id" UUID,
  "created_by_user_id" UUID,
  "submitted_at" TIMESTAMPTZ(6),
  "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payroll_batches_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payroll_batches_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "payroll_batches_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "payroll_batches_payment_request_id_fkey" FOREIGN KEY ("payment_request_id") REFERENCES "payment_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "payroll_batches_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "payroll_batches_company_id_batch_no_key" ON "payroll_batches"("company_id", "batch_no");
CREATE INDEX "payroll_batches_company_id_period_year_period_month_idx" ON "payroll_batches"("company_id", "period_year", "period_month");
CREATE INDEX "payroll_batches_company_id_status_idx" ON "payroll_batches"("company_id", "status");
CREATE INDEX "payroll_batches_custom_fields_gin_idx" ON "payroll_batches" USING GIN ("custom_fields");
CREATE INDEX "payroll_batches_title_trgm_idx" ON "payroll_batches" USING GIN ("title" gin_trgm_ops);
CREATE INDEX "payroll_batches_batch_no_trgm_idx" ON "payroll_batches" USING GIN ("batch_no" gin_trgm_ops);

-- 3. CashAdvances (created before payroll_lines so payroll_lines can reference cash_advance_id)
CREATE TABLE "cash_advances" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "advance_no" TEXT NOT NULL,
  "employee_id" UUID NOT NULL,
  "department_id" UUID NOT NULL,
  "title" TEXT NOT NULL,
  "reason" TEXT,
  "requested_date" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "amount" DECIMAL(19, 4) NOT NULL,
  "settled_amount" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "currency_code" TEXT NOT NULL,
  "exchange_rate_to_base" DECIMAL(19, 6) NOT NULL,
  "base_currency_code" TEXT NOT NULL,
  "base_amount" DECIMAL(19, 4) NOT NULL,
  "status" "CashAdvanceStatus" NOT NULL DEFAULT 'PENDING',
  "settlement_method" TEXT,
  "settlement_note" TEXT,
  "approved_by_user_id" UUID,
  "approved_at" TIMESTAMPTZ(6),
  "settled_at" TIMESTAMPTZ(6),
  "payroll_batch_id" UUID,
  "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_by_user_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cash_advances_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "cash_advances_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "cash_advances_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "cash_advances_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "cash_advances_approved_by_user_id_fkey" FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "cash_advances_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "cash_advances_payroll_batch_id_fkey" FOREIGN KEY ("payroll_batch_id") REFERENCES "payroll_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "cash_advances_company_id_advance_no_key" ON "cash_advances"("company_id", "advance_no");
CREATE INDEX "cash_advances_company_id_status_idx" ON "cash_advances"("company_id", "status");
CREATE INDEX "cash_advances_company_id_employee_id_idx" ON "cash_advances"("company_id", "employee_id");
CREATE INDEX "cash_advances_custom_fields_gin_idx" ON "cash_advances" USING GIN ("custom_fields");
CREATE INDEX "cash_advances_title_trgm_idx" ON "cash_advances" USING GIN ("title" gin_trgm_ops);
CREATE INDEX "cash_advances_advance_no_trgm_idx" ON "cash_advances" USING GIN ("advance_no" gin_trgm_ops);

-- 4. PayrollLines
CREATE TABLE "payroll_lines" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "payroll_batch_id" UUID NOT NULL,
  "employee_id" UUID NOT NULL,
  "cash_advance_id" UUID,
  "base_salary" DECIMAL(19, 4) NOT NULL,
  "allowances" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "advance_deductions" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "other_deductions" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "net_amount" DECIMAL(19, 4) NOT NULL,
  "currency_code" TEXT NOT NULL,
  "exchange_rate_to_base" DECIMAL(19, 6) NOT NULL,
  "base_currency_code" TEXT NOT NULL,
  "base_net_amount" DECIMAL(19, 4) NOT NULL,
  "bank_name_snapshot" TEXT,
  "bank_account_no_snapshot" TEXT,
  "note" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payroll_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payroll_lines_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "payroll_lines_payroll_batch_id_fkey" FOREIGN KEY ("payroll_batch_id") REFERENCES "payroll_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "payroll_lines_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payroll_lines_cash_advance_id_fkey" FOREIGN KEY ("cash_advance_id") REFERENCES "cash_advances"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "payroll_lines_payroll_batch_id_employee_id_key" ON "payroll_lines"("payroll_batch_id", "employee_id");
CREATE INDEX "payroll_lines_company_id_payroll_batch_id_idx" ON "payroll_lines"("company_id", "payroll_batch_id");
CREATE INDEX "payroll_lines_company_id_employee_id_idx" ON "payroll_lines"("company_id", "employee_id");

-- 5. ExpenseClaims
CREATE TABLE "expense_claims" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "claim_no" TEXT NOT NULL,
  "employee_id" UUID NOT NULL,
  "department_id" UUID NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT,
  "claim_date" TIMESTAMPTZ(6) NOT NULL,
  "amount" DECIMAL(19, 4) NOT NULL,
  "currency_code" TEXT NOT NULL,
  "exchange_rate_to_base" DECIMAL(19, 6) NOT NULL,
  "base_currency_code" TEXT NOT NULL,
  "base_amount" DECIMAL(19, 4) NOT NULL,
  "receipt_doc_key" TEXT,
  "status" "ClaimStatus" NOT NULL DEFAULT 'PENDING',
  "approved_by_user_id" UUID,
  "approved_at" TIMESTAMPTZ(6),
  "rejection_reason" TEXT,
  "payment_request_id" UUID,
  "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_by_user_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "expense_claims_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "expense_claims_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "expense_claims_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "expense_claims_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "expense_claims_approved_by_user_id_fkey" FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "expense_claims_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "expense_claims_payment_request_id_fkey" FOREIGN KEY ("payment_request_id") REFERENCES "payment_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "expense_claims_company_id_claim_no_key" ON "expense_claims"("company_id", "claim_no");
CREATE INDEX "expense_claims_company_id_status_idx" ON "expense_claims"("company_id", "status");
CREATE INDEX "expense_claims_company_id_employee_id_idx" ON "expense_claims"("company_id", "employee_id");
CREATE INDEX "expense_claims_custom_fields_gin_idx" ON "expense_claims" USING GIN ("custom_fields");
CREATE INDEX "expense_claims_title_trgm_idx" ON "expense_claims" USING GIN ("title" gin_trgm_ops);
CREATE INDEX "expense_claims_claim_no_trgm_idx" ON "expense_claims" USING GIN ("claim_no" gin_trgm_ops);
CREATE INDEX "expense_claims_description_trgm_idx" ON "expense_claims" USING GIN ("description" gin_trgm_ops);

-- 6. LeaveRequests
CREATE TABLE "leave_requests" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "request_no" TEXT NOT NULL,
  "employee_id" UUID NOT NULL,
  "department_id" UUID NOT NULL,
  "leave_type" "LeaveType" NOT NULL,
  "start_date" TIMESTAMPTZ(6) NOT NULL,
  "end_date" TIMESTAMPTZ(6) NOT NULL,
  "days_count" DECIMAL(5, 2) NOT NULL,
  "reason" TEXT,
  "status" "LeaveRequestStatus" NOT NULL DEFAULT 'PENDING',
  "reviewed_by_user_id" UUID,
  "reviewed_at" TIMESTAMPTZ(6),
  "review_note" TEXT,
  "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_by_user_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "leave_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "leave_requests_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "leave_requests_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "leave_requests_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "leave_requests_reviewed_by_user_id_fkey" FOREIGN KEY ("reviewed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "leave_requests_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "leave_requests_company_id_request_no_key" ON "leave_requests"("company_id", "request_no");
CREATE INDEX "leave_requests_company_id_status_start_date_end_date_idx" ON "leave_requests"("company_id", "status", "start_date", "end_date");
CREATE INDEX "leave_requests_company_id_employee_id_idx" ON "leave_requests"("company_id", "employee_id");
CREATE INDEX "leave_requests_custom_fields_gin_idx" ON "leave_requests" USING GIN ("custom_fields");
CREATE INDEX "leave_requests_request_no_trgm_idx" ON "leave_requests" USING GIN ("request_no" gin_trgm_ops);
CREATE INDEX "leave_requests_reason_trgm_idx" ON "leave_requests" USING GIN ("reason" gin_trgm_ops);

-- 7. Holidays
CREATE TABLE "holidays" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "date" TIMESTAMPTZ(6) NOT NULL,
  "name" TEXT NOT NULL,
  "is_public_holiday" BOOLEAN NOT NULL DEFAULT true,
  "country_code" TEXT NOT NULL DEFAULT 'KH',
  "is_custom" BOOLEAN NOT NULL DEFAULT false,
  "source" TEXT NOT NULL DEFAULT 'MANUAL',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "holidays_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "holidays_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "holidays_company_id_date_country_code_name_key" ON "holidays"("company_id", "date", "country_code", "name");
CREATE INDEX "holidays_company_id_date_idx" ON "holidays"("company_id", "date");
CREATE INDEX "holidays_name_trgm_idx" ON "holidays" USING GIN ("name" gin_trgm_ops);

-- Grant table privileges to non-superuser jl_app role
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO jl_app;

-- Enable and FORCE Row Level Security on every new tenant-scoped table
ALTER TABLE "employees" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "employees" FORCE ROW LEVEL SECURITY;
CREATE POLICY "employees_tenant_isolation" ON "employees"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "payroll_batches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payroll_batches" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payroll_batches_tenant_isolation" ON "payroll_batches"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "payroll_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payroll_lines" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payroll_lines_tenant_isolation" ON "payroll_lines"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "expense_claims" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "expense_claims" FORCE ROW LEVEL SECURITY;
CREATE POLICY "expense_claims_tenant_isolation" ON "expense_claims"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "cash_advances" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "cash_advances" FORCE ROW LEVEL SECURITY;
CREATE POLICY "cash_advances_tenant_isolation" ON "cash_advances"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "leave_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "leave_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY "leave_requests_tenant_isolation" ON "leave_requests"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "holidays" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "holidays" FORCE ROW LEVEL SECURITY;
CREATE POLICY "holidays_tenant_isolation" ON "holidays"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());
