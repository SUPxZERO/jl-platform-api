-- M3 IT, Procurement/Ops & Admin Studio Migration:
-- SaaS Subscriptions, Domain/SSL Assets, Hardware Assets, IT Tickets, In-App Notifications,
-- Projects/WBS Phases/Activities/Risks, CustomFieldDefinition enhancements, ApprovalRules, NumberingSequences, RolePolicies,
-- GIN + pg_trgm indexes, and FORCE ROW LEVEL SECURITY

-- 1. Enums
CREATE TYPE "BillingCycle" AS ENUM ('MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM');
CREATE TYPE "SaasSubscriptionStatus" AS ENUM ('ACTIVE', 'PAUSED', 'CANCELLED', 'EXPIRED');
CREATE TYPE "DomainSslStatus" AS ENUM ('ACTIVE', 'EXPIRING_SOON', 'EXPIRED', 'TRANSFERRED', 'CANCELLED');
CREATE TYPE "HardwareAssetStatus" AS ENUM ('IN_STOCK', 'ASSIGNED', 'MAINTENANCE', 'RETIRED', 'LOST');
CREATE TYPE "ItRequestKind" AS ENUM ('PURCHASE', 'SUPPORT');
CREATE TYPE "ItTicketPriority" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'URGENT');
CREATE TYPE "ItTicketStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'PENDING_FINANCE', 'RESOLVED', 'CLOSED', 'CANCELLED');
CREATE TYPE "ProjectStatus" AS ENUM ('PLANNING', 'ACTIVE', 'ON_HOLD', 'COMPLETED', 'CANCELLED');
CREATE TYPE "ProjectActivityStatus" AS ENUM ('TODO', 'IN_PROGRESS', 'BLOCKED', 'DONE');
CREATE TYPE "RiskLevel" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');
CREATE TYPE "RiskStatus" AS ENUM ('OPEN', 'MITIGATING', 'CLOSED');
CREATE TYPE "CustomFieldStatus" AS ENUM ('DRAFT', 'PUBLISHED');

-- 2. Enhance CustomFieldDefinition
ALTER TABLE "custom_field_definitions"
  ADD COLUMN "validation_rules_json" JSONB,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "status" "CustomFieldStatus" NOT NULL DEFAULT 'DRAFT';

CREATE INDEX "custom_field_definitions_company_id_entity_type_status_idx"
  ON "custom_field_definitions"("company_id", "entity_type", "status");

-- 3. IT Department: SaaS Subscriptions
CREATE TABLE "saas_subscriptions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "department_id" UUID,
  "name" TEXT NOT NULL,
  "vendor" TEXT NOT NULL,
  "billing_cycle" "BillingCycle" NOT NULL DEFAULT 'MONTHLY',
  "seat_count" INTEGER NOT NULL DEFAULT 1,
  "cost" DECIMAL(19, 4) NOT NULL,
  "currency_code" TEXT NOT NULL DEFAULT 'USD',
  "exchange_rate_to_base" DECIMAL(19, 6) NOT NULL DEFAULT 1,
  "base_currency_code" TEXT NOT NULL DEFAULT 'USD',
  "base_cost" DECIMAL(19, 4) NOT NULL,
  "renewal_date" TIMESTAMPTZ(6) NOT NULL,
  "auto_renew" BOOLEAN NOT NULL DEFAULT true,
  "status" "SaasSubscriptionStatus" NOT NULL DEFAULT 'ACTIVE',
  "notes" TEXT,
  "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_by_user_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "saas_subscriptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "saas_subscriptions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "saas_subscriptions_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "saas_subscriptions_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "saas_subscriptions_company_id_status_renewal_date_idx" ON "saas_subscriptions"("company_id", "status", "renewal_date");
CREATE INDEX "saas_subscriptions_company_id_department_id_idx" ON "saas_subscriptions"("company_id", "department_id");
CREATE INDEX "saas_subscriptions_custom_fields_gin_idx" ON "saas_subscriptions" USING GIN ("custom_fields");
CREATE INDEX "saas_subscriptions_name_trgm_idx" ON "saas_subscriptions" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "saas_subscriptions_vendor_trgm_idx" ON "saas_subscriptions" USING GIN ("vendor" gin_trgm_ops);

-- 4. IT Department: Domain & SSL Assets
CREATE TABLE "domain_ssl_assets" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "department_id" UUID,
  "domain_name" TEXT NOT NULL,
  "registrar" TEXT NOT NULL,
  "ssl_expiry_date" TIMESTAMPTZ(6),
  "domain_expiry_date" TIMESTAMPTZ(6) NOT NULL,
  "auto_renew" BOOLEAN NOT NULL DEFAULT true,
  "cost" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "currency_code" TEXT NOT NULL DEFAULT 'USD',
  "exchange_rate_to_base" DECIMAL(19, 6) NOT NULL DEFAULT 1,
  "base_currency_code" TEXT NOT NULL DEFAULT 'USD',
  "base_cost" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "status" "DomainSslStatus" NOT NULL DEFAULT 'ACTIVE',
  "notes" TEXT,
  "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_by_user_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "domain_ssl_assets_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "domain_ssl_assets_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "domain_ssl_assets_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "domain_ssl_assets_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "domain_ssl_assets_company_id_domain_name_key" ON "domain_ssl_assets"("company_id", "domain_name");
CREATE INDEX "domain_ssl_assets_company_id_status_domain_expiry_date_idx" ON "domain_ssl_assets"("company_id", "status", "domain_expiry_date");
CREATE INDEX "domain_ssl_assets_company_id_ssl_expiry_date_idx" ON "domain_ssl_assets"("company_id", "ssl_expiry_date");
CREATE INDEX "domain_ssl_assets_custom_fields_gin_idx" ON "domain_ssl_assets" USING GIN ("custom_fields");
CREATE INDEX "domain_ssl_assets_domain_name_trgm_idx" ON "domain_ssl_assets" USING GIN ("domain_name" gin_trgm_ops);
CREATE INDEX "domain_ssl_assets_registrar_trgm_idx" ON "domain_ssl_assets" USING GIN ("registrar" gin_trgm_ops);

-- 5. IT Department: Hardware Assets
CREATE TABLE "hardware_assets" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "department_id" UUID,
  "asset_tag" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "model_name" TEXT NOT NULL,
  "serial_number" TEXT,
  "warranty_expiry" TIMESTAMPTZ(6),
  "purchase_cost" DECIMAL(19, 4),
  "currency_code" TEXT NOT NULL DEFAULT 'USD',
  "purchase_commitment_id" UUID,
  "assigned_employee_id" UUID,
  "status" "HardwareAssetStatus" NOT NULL DEFAULT 'IN_STOCK',
  "notes" TEXT,
  "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_by_user_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "hardware_assets_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "hardware_assets_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "hardware_assets_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "hardware_assets_purchase_commitment_id_fkey" FOREIGN KEY ("purchase_commitment_id") REFERENCES "commitments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "hardware_assets_assigned_employee_id_fkey" FOREIGN KEY ("assigned_employee_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "hardware_assets_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "hardware_assets_company_id_asset_tag_key" ON "hardware_assets"("company_id", "asset_tag");
CREATE INDEX "hardware_assets_company_id_status_idx" ON "hardware_assets"("company_id", "status");
CREATE INDEX "hardware_assets_company_id_assigned_employee_id_idx" ON "hardware_assets"("company_id", "assigned_employee_id");
CREATE INDEX "hardware_assets_custom_fields_gin_idx" ON "hardware_assets" USING GIN ("custom_fields");
CREATE INDEX "hardware_assets_asset_tag_trgm_idx" ON "hardware_assets" USING GIN ("asset_tag" gin_trgm_ops);
CREATE INDEX "hardware_assets_model_name_trgm_idx" ON "hardware_assets" USING GIN ("model_name" gin_trgm_ops);
CREATE INDEX "hardware_assets_serial_number_trgm_idx" ON "hardware_assets" USING GIN ("serial_number" gin_trgm_ops);

-- 6. IT Department: IT Ticket Requests
CREATE TABLE "it_ticket_requests" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "ticket_no" TEXT NOT NULL,
  "department_id" UUID,
  "requester_user_id" UUID NOT NULL,
  "assigned_to_user_id" UUID,
  "title" TEXT NOT NULL,
  "description" TEXT,
  "request_kind" "ItRequestKind" NOT NULL,
  "priority" "ItTicketPriority" NOT NULL DEFAULT 'MEDIUM',
  "estimated_cost" DECIMAL(19, 4),
  "currency_code" TEXT NOT NULL DEFAULT 'USD',
  "budget_line_id" UUID,
  "linked_payment_request_id" UUID,
  "status" "ItTicketStatus" NOT NULL DEFAULT 'OPEN',
  "resolved_at" TIMESTAMPTZ(6),
  "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "it_ticket_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "it_ticket_requests_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "it_ticket_requests_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "it_ticket_requests_requester_user_id_fkey" FOREIGN KEY ("requester_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "it_ticket_requests_assigned_to_user_id_fkey" FOREIGN KEY ("assigned_to_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "it_ticket_requests_budget_line_id_fkey" FOREIGN KEY ("budget_line_id") REFERENCES "budget_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "it_ticket_requests_linked_payment_request_id_fkey" FOREIGN KEY ("linked_payment_request_id") REFERENCES "payment_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "it_ticket_requests_company_id_ticket_no_key" ON "it_ticket_requests"("company_id", "ticket_no");
CREATE INDEX "it_ticket_requests_company_id_status_request_kind_idx" ON "it_ticket_requests"("company_id", "status", "request_kind");
CREATE INDEX "it_ticket_requests_custom_fields_gin_idx" ON "it_ticket_requests" USING GIN ("custom_fields");
CREATE INDEX "it_ticket_requests_ticket_no_trgm_idx" ON "it_ticket_requests" USING GIN ("ticket_no" gin_trgm_ops);
CREATE INDEX "it_ticket_requests_title_trgm_idx" ON "it_ticket_requests" USING GIN ("title" gin_trgm_ops);

-- 7. In-App Notifications & Renewal Alert Deduplication
CREATE TABLE "in_app_notifications" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "user_id" UUID,
  "category" TEXT NOT NULL,
  "entity_type" TEXT NOT NULL,
  "entity_id" TEXT NOT NULL,
  "alert_threshold_days" INTEGER,
  "dedupe_key" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "severity" TEXT NOT NULL DEFAULT 'INFO',
  "deep_link" TEXT,
  "is_read" BOOLEAN NOT NULL DEFAULT false,
  "telegram_sent" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "in_app_notifications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "in_app_notifications_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "in_app_notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "in_app_notifications_company_id_dedupe_key_key" ON "in_app_notifications"("company_id", "dedupe_key");
CREATE INDEX "in_app_notifications_company_id_is_read_created_at_idx" ON "in_app_notifications"("company_id", "is_read", "created_at" DESC);

-- 8. Projects & Ops: Projects, WBS Phases, Activities, Risks
CREATE TABLE "projects" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "project_no" TEXT NOT NULL,
  "department_id" UUID NOT NULL,
  "budget_id" UUID,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "status" "ProjectStatus" NOT NULL DEFAULT 'PLANNING',
  "start_date" TIMESTAMPTZ(6),
  "target_end_date" TIMESTAMPTZ(6),
  "actual_end_date" TIMESTAMPTZ(6),
  "weighted_progress" DECIMAL(5, 2) NOT NULL DEFAULT 0,
  "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_by_user_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "projects_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "projects_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "projects_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "projects_budget_id_fkey" FOREIGN KEY ("budget_id") REFERENCES "budgets"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "projects_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "projects_company_id_project_no_key" ON "projects"("company_id", "project_no");
CREATE INDEX "projects_company_id_status_idx" ON "projects"("company_id", "status");
CREATE INDEX "projects_company_id_department_id_idx" ON "projects"("company_id", "department_id");
CREATE INDEX "projects_custom_fields_gin_idx" ON "projects" USING GIN ("custom_fields");
CREATE INDEX "projects_project_no_trgm_idx" ON "projects" USING GIN ("project_no" gin_trgm_ops);
CREATE INDEX "projects_name_trgm_idx" ON "projects" USING GIN ("name" gin_trgm_ops);

CREATE TABLE "project_phases" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "project_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "weight" DECIMAL(7, 4) NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "project_phases_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "project_phases_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_phases_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "project_phases_company_id_project_id_sort_order_idx" ON "project_phases"("company_id", "project_id", "sort_order");

CREATE TABLE "project_activities" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "project_id" UUID NOT NULL,
  "phase_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "weight" DECIMAL(7, 4) NOT NULL DEFAULT 1,
  "percent_complete" DECIMAL(5, 2) NOT NULL DEFAULT 0,
  "baseline_start" TIMESTAMPTZ(6),
  "baseline_end" TIMESTAMPTZ(6),
  "actual_start" TIMESTAMPTZ(6),
  "actual_end" TIMESTAMPTZ(6),
  "status" "ProjectActivityStatus" NOT NULL DEFAULT 'TODO',
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "assignee_user_id" UUID,
  "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "project_activities_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "project_activities_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_activities_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_activities_phase_id_fkey" FOREIGN KEY ("phase_id") REFERENCES "project_phases"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_activities_assignee_user_id_fkey" FOREIGN KEY ("assignee_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "project_activities_company_id_project_id_status_idx" ON "project_activities"("company_id", "project_id", "status");
CREATE INDEX "project_activities_company_id_phase_id_sort_order_idx" ON "project_activities"("company_id", "phase_id", "sort_order");
CREATE INDEX "project_activities_custom_fields_gin_idx" ON "project_activities" USING GIN ("custom_fields");
CREATE INDEX "project_activities_name_trgm_idx" ON "project_activities" USING GIN ("name" gin_trgm_ops);

CREATE TABLE "risk_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "project_id" UUID NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT,
  "likelihood" "RiskLevel" NOT NULL DEFAULT 'MEDIUM',
  "impact" "RiskLevel" NOT NULL DEFAULT 'MEDIUM',
  "mitigation_plan" TEXT,
  "owner_user_id" UUID,
  "due_date" TIMESTAMPTZ(6),
  "status" "RiskStatus" NOT NULL DEFAULT 'OPEN',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "risk_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "risk_items_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "risk_items_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "risk_items_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "risk_items_company_id_project_id_status_idx" ON "risk_items"("company_id", "project_id", "status");
CREATE INDEX "risk_items_title_trgm_idx" ON "risk_items" USING GIN ("title" gin_trgm_ops);

-- 9. Admin Studio: Approval Rules, Numbering Sequences, Role Policies
CREATE TABLE "approval_rules" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "department_id" UUID,
  "request_type_id" UUID,
  "min_amount_base" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "max_amount_base" DECIMAL(19, 4),
  "steps_json" JSONB NOT NULL,
  "priority" INTEGER NOT NULL DEFAULT 0,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "approval_rules_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "approval_rules_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "approval_rules_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "approval_rules_request_type_id_fkey" FOREIGN KEY ("request_type_id") REFERENCES "request_types"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "approval_rules_company_id_is_active_priority_idx" ON "approval_rules"("company_id", "is_active", "priority" DESC);
CREATE INDEX "approval_rules_name_trgm_idx" ON "approval_rules" USING GIN ("name" gin_trgm_ops);

CREATE TABLE "numbering_sequences" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "entity_type" TEXT NOT NULL,
  "prefix" TEXT NOT NULL,
  "include_year" BOOLEAN NOT NULL DEFAULT true,
  "current_seq" INTEGER NOT NULL DEFAULT 0,
  "padding" INTEGER NOT NULL DEFAULT 4,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "numbering_sequences_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "numbering_sequences_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "numbering_sequences_company_id_entity_type_key" ON "numbering_sequences"("company_id", "entity_type");

CREATE TABLE "role_policies" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "role" "CompanyRole" NOT NULL,
  "display_name" TEXT NOT NULL,
  "default_approval_limit_base" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "max_approval_limit_base" DECIMAL(19, 4),
  "can_approve_over_budget" BOOLEAN NOT NULL DEFAULT false,
  "can_manage_studio" BOOLEAN NOT NULL DEFAULT false,
  "permissions_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "role_policies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "role_policies_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "role_policies_company_id_role_key" ON "role_policies"("company_id", "role");

-- Grant table privileges to non-superuser jl_app role
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO jl_app;

-- Enable and FORCE Row Level Security on every new tenant-scoped table
ALTER TABLE "saas_subscriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "saas_subscriptions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "saas_subscriptions_tenant_isolation" ON "saas_subscriptions"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "domain_ssl_assets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "domain_ssl_assets" FORCE ROW LEVEL SECURITY;
CREATE POLICY "domain_ssl_assets_tenant_isolation" ON "domain_ssl_assets"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "hardware_assets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hardware_assets" FORCE ROW LEVEL SECURITY;
CREATE POLICY "hardware_assets_tenant_isolation" ON "hardware_assets"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "it_ticket_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "it_ticket_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY "it_ticket_requests_tenant_isolation" ON "it_ticket_requests"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "in_app_notifications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "in_app_notifications" FORCE ROW LEVEL SECURITY;
CREATE POLICY "in_app_notifications_tenant_isolation" ON "in_app_notifications"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "projects" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "projects" FORCE ROW LEVEL SECURITY;
CREATE POLICY "projects_tenant_isolation" ON "projects"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "project_phases" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project_phases" FORCE ROW LEVEL SECURITY;
CREATE POLICY "project_phases_tenant_isolation" ON "project_phases"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "project_activities" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project_activities" FORCE ROW LEVEL SECURITY;
CREATE POLICY "project_activities_tenant_isolation" ON "project_activities"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "risk_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "risk_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY "risk_items_tenant_isolation" ON "risk_items"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "approval_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "approval_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY "approval_rules_tenant_isolation" ON "approval_rules"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "numbering_sequences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "numbering_sequences" FORCE ROW LEVEL SECURITY;
CREATE POLICY "numbering_sequences_tenant_isolation" ON "numbering_sequences"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "role_policies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "role_policies" FORCE ROW LEVEL SECURITY;
CREATE POLICY "role_policies_tenant_isolation" ON "role_policies"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());
