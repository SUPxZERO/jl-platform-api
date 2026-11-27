-- M1 Core & Finance Migration: Dynamic FX History, Budgets & Guardrails, Spend Lifecycle, Payees, Attachments, GIN + pg_trgm, and FORCE ROW LEVEL SECURITY

-- Enums
CREATE TYPE "BudgetStatus" AS ENUM ('DRAFT', 'APPROVED', 'CLOSED', 'CANCELLED');
CREATE TYPE "BudgetGuardrailMode" AS ENUM ('SOFT_WARNING', 'HARD_BLOCK');
CREATE TYPE "PlanItemStatus" AS ENUM ('PLANNED', 'CONVERTED', 'CANCELLED');
CREATE TYPE "BudgetTransferStatus" AS ENUM ('APPROVED', 'CANCELLED');
CREATE TYPE "PayeeType" AS ENUM ('SUPPLIER', 'CONTRACTOR', 'UTILITY', 'GOVERNMENT', 'EMPLOYEE', 'OTHER');
CREATE TYPE "PaymentRequestStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'CANCELLED', 'COMMITTED', 'PAID');
CREATE TYPE "ApprovalStepStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'SKIPPED');
CREATE TYPE "CommitmentStatus" AS ENUM ('ACTIVE', 'PARTIALLY_PAID', 'COMPLETED', 'CANCELLED');
CREATE TYPE "InstallmentStatus" AS ENUM ('SCHEDULED', 'DUE', 'OVERDUE', 'PARTIALLY_PAID', 'PAID', 'CANCELLED');
CREATE TYPE "PaymentType" AS ENUM ('STANDARD', 'REFUND', 'CREDIT_NOTE');
CREATE TYPE "PaymentMethod" AS ENUM ('BANK_TRANSFER', 'CASH', 'CHEQUE', 'ABA', 'ACLEDA', 'WING', 'OTHER');
CREATE TYPE "PaymentStatus" AS ENUM ('POSTED', 'VOIDED');
CREATE TYPE "AttachmentStatus" AS ENUM ('PENDING_UPLOAD', 'UPLOADED', 'DELETED');

-- 1. ExchangeRateHistory
CREATE TABLE "exchange_rate_history" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "currency_id" UUID,
  "currency_code" TEXT NOT NULL,
  "base_currency_code" TEXT NOT NULL,
  "rate_to_base" DECIMAL(19, 6) NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'MANUAL',
  "effective_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "recorded_by_user_id" UUID,
  "note" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "exchange_rate_history_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "exchange_rate_history_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "exchange_rate_history_currency_id_fkey" FOREIGN KEY ("currency_id") REFERENCES "currencies"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "exchange_rate_history_recorded_by_user_id_fkey" FOREIGN KEY ("recorded_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "exchange_rate_history_company_id_currency_code_effective_at_idx" ON "exchange_rate_history"("company_id", "currency_code", "effective_at" DESC);

-- 2. Budgets
CREATE TABLE "budgets" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "department_id" UUID,
  "fiscal_year" INTEGER NOT NULL,
  "period_start" TIMESTAMPTZ(6) NOT NULL,
  "period_end" TIMESTAMPTZ(6) NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "currency_code" TEXT NOT NULL DEFAULT 'USD',
  "status" "BudgetStatus" NOT NULL DEFAULT 'DRAFT',
  "guardrail_mode" "BudgetGuardrailMode" NOT NULL DEFAULT 'SOFT_WARNING',
  "version" INTEGER NOT NULL DEFAULT 1,
  "total_approved_amount" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_by_user_id" UUID,
  "approved_by_user_id" UUID,
  "approved_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "budgets_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "budgets_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "budgets_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "budgets_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "budgets_approved_by_user_id_fkey" FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "budgets_company_id_code_key" ON "budgets"("company_id", "code");
CREATE INDEX "budgets_company_id_fiscal_year_status_idx" ON "budgets"("company_id", "fiscal_year", "status");
CREATE INDEX "budgets_company_id_department_id_idx" ON "budgets"("company_id", "department_id");
CREATE INDEX "budgets_custom_fields_gin_idx" ON "budgets" USING GIN ("custom_fields");
CREATE INDEX "budgets_name_trgm_idx" ON "budgets" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "budgets_code_trgm_idx" ON "budgets" USING GIN ("code" gin_trgm_ops);

-- 3. BudgetLines
CREATE TABLE "budget_lines" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "budget_id" UUID NOT NULL,
  "department_id" UUID,
  "category_code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "currency_code" TEXT NOT NULL DEFAULT 'USD',
  "exchange_rate_to_base" DECIMAL(19, 6) NOT NULL DEFAULT 1,
  "base_currency_code" TEXT NOT NULL DEFAULT 'USD',
  "approved_amount" DECIMAL(19, 4) NOT NULL,
  "approved_base_amount" DECIMAL(19, 4) NOT NULL,
  "guardrail_mode" "BudgetGuardrailMode",
  "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "budget_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "budget_lines_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "budget_lines_budget_id_fkey" FOREIGN KEY ("budget_id") REFERENCES "budgets"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "budget_lines_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "budget_lines_budget_id_category_code_key" ON "budget_lines"("budget_id", "category_code");
CREATE INDEX "budget_lines_company_id_budget_id_idx" ON "budget_lines"("company_id", "budget_id");
CREATE INDEX "budget_lines_company_id_department_id_idx" ON "budget_lines"("company_id", "department_id");
CREATE INDEX "budget_lines_custom_fields_gin_idx" ON "budget_lines" USING GIN ("custom_fields");
CREATE INDEX "budget_lines_name_trgm_idx" ON "budget_lines" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "budget_lines_category_code_trgm_idx" ON "budget_lines" USING GIN ("category_code" gin_trgm_ops);

-- 4. PlanItems
CREATE TABLE "plan_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "department_id" UUID NOT NULL,
  "budget_line_id" UUID,
  "title" TEXT NOT NULL,
  "description" TEXT,
  "planned_quarter" TEXT,
  "target_date" TIMESTAMPTZ(6),
  "currency_code" TEXT NOT NULL DEFAULT 'USD',
  "estimated_amount" DECIMAL(19, 4) NOT NULL,
  "estimated_base_amount" DECIMAL(19, 4) NOT NULL,
  "status" "PlanItemStatus" NOT NULL DEFAULT 'PLANNED',
  "converted_request_id" UUID,
  "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_by_user_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "plan_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "plan_items_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "plan_items_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "plan_items_budget_line_id_fkey" FOREIGN KEY ("budget_line_id") REFERENCES "budget_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "plan_items_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "plan_items_company_id_status_idx" ON "plan_items"("company_id", "status");
CREATE INDEX "plan_items_company_id_department_id_idx" ON "plan_items"("company_id", "department_id");
CREATE INDEX "plan_items_custom_fields_gin_idx" ON "plan_items" USING GIN ("custom_fields");
CREATE INDEX "plan_items_title_trgm_idx" ON "plan_items" USING GIN ("title" gin_trgm_ops);
CREATE INDEX "plan_items_description_trgm_idx" ON "plan_items" USING GIN ("description" gin_trgm_ops);

-- 5. BudgetTransfers
CREATE TABLE "budget_transfers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "from_budget_line_id" UUID NOT NULL,
  "to_budget_line_id" UUID NOT NULL,
  "currency_code" TEXT NOT NULL DEFAULT 'USD',
  "amount" DECIMAL(19, 4) NOT NULL,
  "base_amount" DECIMAL(19, 4) NOT NULL,
  "reason" TEXT NOT NULL,
  "status" "BudgetTransferStatus" NOT NULL DEFAULT 'APPROVED',
  "approved_by_user_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "budget_transfers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "budget_transfers_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "budget_transfers_from_budget_line_id_fkey" FOREIGN KEY ("from_budget_line_id") REFERENCES "budget_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "budget_transfers_to_budget_line_id_fkey" FOREIGN KEY ("to_budget_line_id") REFERENCES "budget_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "budget_transfers_approved_by_user_id_fkey" FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "budget_transfers_company_id_from_budget_line_id_idx" ON "budget_transfers"("company_id", "from_budget_line_id");
CREATE INDEX "budget_transfers_company_id_to_budget_line_id_idx" ON "budget_transfers"("company_id", "to_budget_line_id");

-- 6. RequestTypes
CREATE TABLE "request_types" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "department_id" UUID,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "requires_attachment" BOOLEAN NOT NULL DEFAULT false,
  "required_doc_types" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "approval_flow_json" JSONB,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "request_types_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "request_types_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "request_types_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "request_types_company_id_code_key" ON "request_types"("company_id", "code");
CREATE INDEX "request_types_company_id_is_active_idx" ON "request_types"("company_id", "is_active");
CREATE INDEX "request_types_custom_fields_gin_idx" ON "request_types" USING GIN ("custom_fields");
CREATE INDEX "request_types_name_trgm_idx" ON "request_types" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "request_types_code_trgm_idx" ON "request_types" USING GIN ("code" gin_trgm_ops);

-- 7. Payees
CREATE TABLE "payees" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "payee_type" "PayeeType" NOT NULL DEFAULT 'SUPPLIER',
  "tax_id" TEXT,
  "phone" TEXT,
  "email" TEXT,
  "address" TEXT,
  "bank_name" TEXT,
  "bank_account_no" TEXT,
  "bank_account_name" TEXT,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payees_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payees_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "payees_company_id_code_key" ON "payees"("company_id", "code");
CREATE INDEX "payees_company_id_is_active_idx" ON "payees"("company_id", "is_active");
CREATE INDEX "payees_custom_fields_gin_idx" ON "payees" USING GIN ("custom_fields");
CREATE INDEX "payees_name_trgm_idx" ON "payees" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "payees_code_trgm_idx" ON "payees" USING GIN ("code" gin_trgm_ops);
CREATE INDEX "payees_tax_id_trgm_idx" ON "payees" USING GIN ("tax_id" gin_trgm_ops);

-- 8. PaymentRequests
CREATE TABLE "payment_requests" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "request_no" TEXT NOT NULL,
  "department_id" UUID NOT NULL,
  "budget_line_id" UUID,
  "request_type_id" UUID,
  "payee_id" UUID,
  "requester_user_id" UUID NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT,
  "status" "PaymentRequestStatus" NOT NULL DEFAULT 'DRAFT',
  "subtotal_amount" DECIMAL(19, 4) NOT NULL,
  "tax_amount" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "total_amount" DECIMAL(19, 4) NOT NULL,
  "tax_invoice_no" TEXT,
  "tax_note" TEXT,
  "currency_code" TEXT NOT NULL,
  "exchange_rate_to_base" DECIMAL(19, 6) NOT NULL,
  "base_currency_code" TEXT NOT NULL,
  "base_amount" DECIMAL(19, 4) NOT NULL,
  "over_budget_justification" TEXT,
  "emergency_override_by_user_id" UUID,
  "emergency_override_reason" TEXT,
  "emergency_override_at" TIMESTAMPTZ(6),
  "needed_by_date" TIMESTAMPTZ(6),
  "submitted_at" TIMESTAMPTZ(6),
  "approved_at" TIMESTAMPTZ(6),
  "rejected_at" TIMESTAMPTZ(6),
  "cancelled_at" TIMESTAMPTZ(6),
  "cancel_reason" TEXT,
  "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payment_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payment_requests_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "payment_requests_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payment_requests_budget_line_id_fkey" FOREIGN KEY ("budget_line_id") REFERENCES "budget_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "payment_requests_request_type_id_fkey" FOREIGN KEY ("request_type_id") REFERENCES "request_types"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "payment_requests_payee_id_fkey" FOREIGN KEY ("payee_id") REFERENCES "payees"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "payment_requests_requester_user_id_fkey" FOREIGN KEY ("requester_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payment_requests_emergency_override_by_user_id_fkey" FOREIGN KEY ("emergency_override_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "payment_requests_company_id_request_no_key" ON "payment_requests"("company_id", "request_no");
CREATE INDEX "payment_requests_company_id_status_idx" ON "payment_requests"("company_id", "status");
CREATE INDEX "payment_requests_company_id_department_id_idx" ON "payment_requests"("company_id", "department_id");
CREATE INDEX "payment_requests_company_id_budget_line_id_idx" ON "payment_requests"("company_id", "budget_line_id");
CREATE INDEX "payment_requests_custom_fields_gin_idx" ON "payment_requests" USING GIN ("custom_fields");
CREATE INDEX "payment_requests_title_trgm_idx" ON "payment_requests" USING GIN ("title" gin_trgm_ops);
CREATE INDEX "payment_requests_request_no_trgm_idx" ON "payment_requests" USING GIN ("request_no" gin_trgm_ops);
CREATE INDEX "payment_requests_description_trgm_idx" ON "payment_requests" USING GIN ("description" gin_trgm_ops);
CREATE INDEX "payment_requests_tax_invoice_no_trgm_idx" ON "payment_requests" USING GIN ("tax_invoice_no" gin_trgm_ops);

-- 9. ApprovalSteps
CREATE TABLE "approval_steps" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "payment_request_id" UUID NOT NULL,
  "step_order" INTEGER NOT NULL,
  "required_role" "CompanyRole" NOT NULL,
  "approver_user_id" UUID,
  "status" "ApprovalStepStatus" NOT NULL DEFAULT 'PENDING',
  "decision_note" TEXT,
  "decided_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "approval_steps_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "approval_steps_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "approval_steps_payment_request_id_fkey" FOREIGN KEY ("payment_request_id") REFERENCES "payment_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "approval_steps_approver_user_id_fkey" FOREIGN KEY ("approver_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "approval_steps_payment_request_id_step_order_key" ON "approval_steps"("payment_request_id", "step_order");
CREATE INDEX "approval_steps_company_id_status_idx" ON "approval_steps"("company_id", "status");
CREATE INDEX "approval_steps_company_id_payment_request_id_idx" ON "approval_steps"("company_id", "payment_request_id");

-- 10. Commitments
CREATE TABLE "commitments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "commitment_no" TEXT NOT NULL,
  "payment_request_id" UUID,
  "department_id" UUID NOT NULL,
  "budget_line_id" UUID,
  "payee_id" UUID NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT,
  "status" "CommitmentStatus" NOT NULL DEFAULT 'ACTIVE',
  "subtotal_amount" DECIMAL(19, 4) NOT NULL,
  "tax_amount" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "total_amount" DECIMAL(19, 4) NOT NULL,
  "tax_invoice_no" TEXT,
  "tax_note" TEXT,
  "retention_percent" DECIMAL(5, 2) NOT NULL DEFAULT 0,
  "retention_amount" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "retention_released" BOOLEAN NOT NULL DEFAULT false,
  "currency_code" TEXT NOT NULL,
  "exchange_rate_to_base" DECIMAL(19, 6) NOT NULL,
  "base_currency_code" TEXT NOT NULL,
  "base_amount" DECIMAL(19, 4) NOT NULL,
  "start_date" TIMESTAMPTZ(6),
  "end_date" TIMESTAMPTZ(6),
  "cancelled_at" TIMESTAMPTZ(6),
  "cancel_reason" TEXT,
  "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_by_user_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "commitments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "commitments_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "commitments_payment_request_id_fkey" FOREIGN KEY ("payment_request_id") REFERENCES "payment_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "commitments_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "commitments_budget_line_id_fkey" FOREIGN KEY ("budget_line_id") REFERENCES "budget_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "commitments_payee_id_fkey" FOREIGN KEY ("payee_id") REFERENCES "payees"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "commitments_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "commitments_company_id_commitment_no_key" ON "commitments"("company_id", "commitment_no");
CREATE INDEX "commitments_company_id_status_idx" ON "commitments"("company_id", "status");
CREATE INDEX "commitments_company_id_department_id_idx" ON "commitments"("company_id", "department_id");
CREATE INDEX "commitments_company_id_budget_line_id_idx" ON "commitments"("company_id", "budget_line_id");
CREATE INDEX "commitments_custom_fields_gin_idx" ON "commitments" USING GIN ("custom_fields");
CREATE INDEX "commitments_title_trgm_idx" ON "commitments" USING GIN ("title" gin_trgm_ops);
CREATE INDEX "commitments_commitment_no_trgm_idx" ON "commitments" USING GIN ("commitment_no" gin_trgm_ops);
CREATE INDEX "commitments_description_trgm_idx" ON "commitments" USING GIN ("description" gin_trgm_ops);

-- 11. Installments
CREATE TABLE "installments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "commitment_id" UUID NOT NULL,
  "sequence_no" INTEGER NOT NULL,
  "title" TEXT NOT NULL,
  "deliverable" TEXT,
  "due_date" TIMESTAMPTZ(6) NOT NULL,
  "percentage" DECIMAL(5, 2),
  "amount" DECIMAL(19, 4) NOT NULL,
  "base_amount" DECIMAL(19, 4) NOT NULL,
  "paid_amount" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "is_retention_release" BOOLEAN NOT NULL DEFAULT false,
  "status" "InstallmentStatus" NOT NULL DEFAULT 'SCHEDULED',
  "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "installments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "installments_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "installments_commitment_id_fkey" FOREIGN KEY ("commitment_id") REFERENCES "commitments"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "installments_commitment_id_sequence_no_key" ON "installments"("commitment_id", "sequence_no");
CREATE INDEX "installments_company_id_status_due_date_idx" ON "installments"("company_id", "status", "due_date");
CREATE INDEX "installments_company_id_commitment_id_idx" ON "installments"("company_id", "commitment_id");
CREATE INDEX "installments_custom_fields_gin_idx" ON "installments" USING GIN ("custom_fields");
CREATE INDEX "installments_title_trgm_idx" ON "installments" USING GIN ("title" gin_trgm_ops);

-- 12. Payments
CREATE TABLE "payments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "voucher_no" TEXT NOT NULL,
  "department_id" UUID NOT NULL,
  "payment_request_id" UUID,
  "commitment_id" UUID,
  "installment_id" UUID,
  "payee_id" UUID,
  "budget_line_id" UUID,
  "payment_type" "PaymentType" NOT NULL DEFAULT 'STANDARD',
  "parent_payment_id" UUID,
  "payment_method" "PaymentMethod" NOT NULL DEFAULT 'BANK_TRANSFER',
  "bank_reference" TEXT,
  "paid_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "status" "PaymentStatus" NOT NULL DEFAULT 'POSTED',
  "void_reason" TEXT,
  "voided_at" TIMESTAMPTZ(6),
  "voided_by_user_id" UUID,
  "description" TEXT,
  "subtotal_amount" DECIMAL(19, 4) NOT NULL,
  "tax_amount" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "total_amount" DECIMAL(19, 4) NOT NULL,
  "tax_invoice_no" TEXT,
  "tax_note" TEXT,
  "currency_code" TEXT NOT NULL,
  "exchange_rate_to_base" DECIMAL(19, 6) NOT NULL,
  "base_currency_code" TEXT NOT NULL,
  "base_amount" DECIMAL(19, 4) NOT NULL,
  "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_by_user_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payments_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "payments_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payments_payment_request_id_fkey" FOREIGN KEY ("payment_request_id") REFERENCES "payment_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "payments_commitment_id_fkey" FOREIGN KEY ("commitment_id") REFERENCES "commitments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "payments_installment_id_fkey" FOREIGN KEY ("installment_id") REFERENCES "installments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "payments_payee_id_fkey" FOREIGN KEY ("payee_id") REFERENCES "payees"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "payments_budget_line_id_fkey" FOREIGN KEY ("budget_line_id") REFERENCES "budget_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "payments_parent_payment_id_fkey" FOREIGN KEY ("parent_payment_id") REFERENCES "payments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "payments_voided_by_user_id_fkey" FOREIGN KEY ("voided_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "payments_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "payments_company_id_voucher_no_key" ON "payments"("company_id", "voucher_no");
CREATE INDEX "payments_company_id_status_paid_at_idx" ON "payments"("company_id", "status", "paid_at");
CREATE INDEX "payments_company_id_department_id_idx" ON "payments"("company_id", "department_id");
CREATE INDEX "payments_company_id_commitment_id_idx" ON "payments"("company_id", "commitment_id");
CREATE INDEX "payments_custom_fields_gin_idx" ON "payments" USING GIN ("custom_fields");
CREATE INDEX "payments_voucher_no_trgm_idx" ON "payments" USING GIN ("voucher_no" gin_trgm_ops);
CREATE INDEX "payments_description_trgm_idx" ON "payments" USING GIN ("description" gin_trgm_ops);
CREATE INDEX "payments_bank_reference_trgm_idx" ON "payments" USING GIN ("bank_reference" gin_trgm_ops);
CREATE INDEX "payments_tax_invoice_no_trgm_idx" ON "payments" USING GIN ("tax_invoice_no" gin_trgm_ops);

-- 13. DocumentAttachments
CREATE TABLE "document_attachments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "entity_type" TEXT NOT NULL,
  "entity_id" TEXT NOT NULL,
  "doc_type" TEXT NOT NULL DEFAULT 'RECEIPT',
  "file_name" TEXT NOT NULL,
  "mime_type" TEXT NOT NULL,
  "size_bytes" INTEGER NOT NULL DEFAULT 0,
  "storage_key" TEXT NOT NULL,
  "storage_provider" TEXT NOT NULL DEFAULT 'R2',
  "status" "AttachmentStatus" NOT NULL DEFAULT 'PENDING_UPLOAD',
  "uploaded_by_user_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "document_attachments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "document_attachments_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "document_attachments_uploaded_by_user_id_fkey" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "document_attachments_company_id_entity_type_entity_id_idx" ON "document_attachments"("company_id", "entity_type", "entity_id");
CREATE INDEX "document_attachments_file_name_trgm_idx" ON "document_attachments" USING GIN ("file_name" gin_trgm_ops);

-- Grant table privileges to non-superuser jl_app role
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO jl_app;

-- Enable and FORCE Row Level Security on every new tenant-scoped table
ALTER TABLE "exchange_rate_history" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "exchange_rate_history" FORCE ROW LEVEL SECURITY;
CREATE POLICY "exchange_rate_history_tenant_isolation" ON "exchange_rate_history"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "budgets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "budgets" FORCE ROW LEVEL SECURITY;
CREATE POLICY "budgets_tenant_isolation" ON "budgets"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "budget_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "budget_lines" FORCE ROW LEVEL SECURITY;
CREATE POLICY "budget_lines_tenant_isolation" ON "budget_lines"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "plan_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "plan_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY "plan_items_tenant_isolation" ON "plan_items"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "budget_transfers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "budget_transfers" FORCE ROW LEVEL SECURITY;
CREATE POLICY "budget_transfers_tenant_isolation" ON "budget_transfers"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "request_types" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "request_types" FORCE ROW LEVEL SECURITY;
CREATE POLICY "request_types_tenant_isolation" ON "request_types"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "payees" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payees" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payees_tenant_isolation" ON "payees"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "payment_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payment_requests_tenant_isolation" ON "payment_requests"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "approval_steps" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "approval_steps" FORCE ROW LEVEL SECURITY;
CREATE POLICY "approval_steps_tenant_isolation" ON "approval_steps"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "commitments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "commitments" FORCE ROW LEVEL SECURITY;
CREATE POLICY "commitments_tenant_isolation" ON "commitments"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "installments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "installments" FORCE ROW LEVEL SECURITY;
CREATE POLICY "installments_tenant_isolation" ON "installments"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payments" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payments_tenant_isolation" ON "payments"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "document_attachments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "document_attachments" FORCE ROW LEVEL SECURITY;
CREATE POLICY "document_attachments_tenant_isolation" ON "document_attachments"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());
