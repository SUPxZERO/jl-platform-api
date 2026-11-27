-- M0 Foundations Migration: Core Multi-Tenant Schema, pg_trgm, and FORCE ROW LEVEL SECURITY

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Enums
CREATE TYPE "DepartmentStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'ARCHIVED');
CREATE TYPE "CompanyRole" AS ENUM ('DEVELOPER_ADMIN', 'COMPANY_OWNER', 'DEPARTMENT_LEAD', 'FINANCE_OFFICER', 'MEMBER');

-- Tables
CREATE TABLE "companies" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "name" TEXT NOT NULL,
  "legal_name" TEXT NOT NULL,
  "logo_url" TEXT,
  "accent_color" TEXT NOT NULL DEFAULT '#B3202F',
  "fiscal_year_start_month" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "companies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "companies_fiscal_month_check" CHECK ("fiscal_year_start_month" BETWEEN 1 AND 12)
);

CREATE TABLE "users" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "email" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "password_hash" TEXT NOT NULL,
  "totp_secret" TEXT,
  "totp_enabled" BOOLEAN NOT NULL DEFAULT false,
  "preferred_locale" TEXT NOT NULL DEFAULT 'km',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

CREATE TABLE "departments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "head_user_id" UUID,
  "status" "DepartmentStatus" NOT NULL DEFAULT 'ACTIVE',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "departments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "departments_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "departments_head_user_id_fkey" FOREIGN KEY ("head_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "departments_company_id_code_key" ON "departments"("company_id", "code");
CREATE INDEX "departments_company_id_status_idx" ON "departments"("company_id", "status");
CREATE INDEX "departments_name_trgm_idx" ON "departments" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "departments_code_trgm_idx" ON "departments" USING GIN ("code" gin_trgm_ops);

CREATE TABLE "company_members" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "department_id" UUID,
  "role" "CompanyRole" NOT NULL DEFAULT 'MEMBER',
  "approval_limit_base" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "company_members_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "company_members_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "company_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "company_members_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "company_members_company_id_user_id_key" ON "company_members"("company_id", "user_id");
CREATE INDEX "company_members_company_id_department_id_idx" ON "company_members"("company_id", "department_id");

CREATE TABLE "sessions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "token_hash" TEXT NOT NULL,
  "two_factor_verified" BOOLEAN NOT NULL DEFAULT false,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "revoked_at" TIMESTAMPTZ(6),
  "ip_address" TEXT,
  "user_agent" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sessions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sessions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions"("token_hash");
CREATE INDEX "sessions_company_id_user_id_idx" ON "sessions"("company_id", "user_id");
CREATE INDEX "sessions_expires_at_idx" ON "sessions"("expires_at");

CREATE TABLE "currencies" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "symbol" TEXT NOT NULL,
  "decimal_places" INTEGER NOT NULL DEFAULT 2,
  "is_base" BOOLEAN NOT NULL DEFAULT false,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "rate_to_base" DECIMAL(19, 6) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "currencies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "currencies_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "currencies_company_id_code_key" ON "currencies"("company_id", "code");
CREATE INDEX "currencies_company_id_is_active_idx" ON "currencies"("company_id", "is_active");
CREATE INDEX "currencies_name_trgm_idx" ON "currencies" USING GIN ("name" gin_trgm_ops);

CREATE TABLE "custom_field_definitions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "entity_type" TEXT NOT NULL,
  "field_key" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "field_type" TEXT NOT NULL,
  "is_required" BOOLEAN NOT NULL DEFAULT false,
  "options_json" JSONB,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "custom_field_definitions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "custom_field_definitions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "custom_field_definitions_company_id_entity_type_field_key_key" ON "custom_field_definitions"("company_id", "entity_type", "field_key");
CREATE INDEX "custom_field_definitions_company_id_entity_type_idx" ON "custom_field_definitions"("company_id", "entity_type");
CREATE INDEX "custom_field_definitions_label_trgm_idx" ON "custom_field_definitions" USING GIN ("label" gin_trgm_ops);

CREATE TABLE "audit_logs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "actor_user_id" UUID,
  "entity_type" TEXT NOT NULL,
  "entity_id" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "before_json" JSONB,
  "after_json" JSONB,
  "ip_address" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "audit_logs_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "audit_logs_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "audit_logs_company_id_created_at_idx" ON "audit_logs"("company_id", "created_at" DESC);
CREATE INDEX "audit_logs_company_id_entity_type_entity_id_idx" ON "audit_logs"("company_id", "entity_type", "entity_id");
CREATE INDEX "audit_logs_action_trgm_idx" ON "audit_logs" USING GIN ("action" gin_trgm_ops);

-- Non-superuser runtime role for strict RLS enforcement
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jl_app') THEN
    CREATE ROLE jl_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO jl_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO jl_app;

-- Helper function returning current tenant UUID safely (NULL when unset or empty)
CREATE OR REPLACE FUNCTION current_app_company_id() RETURNS UUID
LANGUAGE SQL STABLE AS $$
  SELECT NULLIF(current_setting('app.current_company_id', true), '')::uuid;
$$;

-- Enable and FORCE Row Level Security on every tenant-scoped table
ALTER TABLE "companies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "companies" FORCE ROW LEVEL SECURITY;
CREATE POLICY "companies_tenant_isolation" ON "companies"
  USING ("id" = current_app_company_id())
  WITH CHECK ("id" = current_app_company_id());

ALTER TABLE "departments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "departments" FORCE ROW LEVEL SECURITY;
CREATE POLICY "departments_tenant_isolation" ON "departments"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "company_members" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "company_members" FORCE ROW LEVEL SECURITY;
CREATE POLICY "company_members_tenant_isolation" ON "company_members"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sessions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "sessions_tenant_isolation" ON "sessions"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "currencies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "currencies" FORCE ROW LEVEL SECURITY;
CREATE POLICY "currencies_tenant_isolation" ON "currencies"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "custom_field_definitions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "custom_field_definitions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "custom_field_definitions_tenant_isolation" ON "custom_field_definitions"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "audit_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY "audit_logs_tenant_isolation" ON "audit_logs"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

-- Narrow SECURITY DEFINER helpers for pre-tenant auth resolution (login / session lookup)
CREATE OR REPLACE FUNCTION auth_get_user_memberships(p_user_id UUID)
RETURNS TABLE (
  membership_id UUID,
  company_id UUID,
  company_name TEXT,
  company_legal_name TEXT,
  company_accent_color TEXT,
  department_id UUID,
  role "CompanyRole",
  approval_limit_base DECIMAL(19, 4),
  is_active BOOLEAN
)
LANGUAGE SQL SECURITY DEFINER SET search_path = public AS $$
  SELECT
    cm.id AS membership_id,
    c.id AS company_id,
    c.name AS company_name,
    c.legal_name AS company_legal_name,
    c.accent_color AS company_accent_color,
    cm.department_id,
    cm.role,
    cm.approval_limit_base,
    cm.is_active
  FROM "company_members" cm
  JOIN "companies" c ON c.id = cm.company_id
  WHERE cm.user_id = p_user_id
    AND cm.is_active = true;
$$;

CREATE OR REPLACE FUNCTION auth_get_session_by_token_hash(p_token_hash TEXT)
RETURNS TABLE (
  session_id UUID,
  company_id UUID,
  user_id UUID,
  two_factor_verified BOOLEAN,
  expires_at TIMESTAMPTZ(6),
  revoked_at TIMESTAMPTZ(6)
)
LANGUAGE SQL SECURITY DEFINER SET search_path = public AS $$
  SELECT
    s.id AS session_id,
    s.company_id,
    s.user_id,
    s.two_factor_verified,
    s.expires_at,
    s.revoked_at
  FROM "sessions" s
  WHERE s.token_hash = p_token_hash
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION auth_get_user_memberships(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_get_session_by_token_hash(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_get_user_memberships(UUID) TO jl_app;
GRANT EXECUTE ON FUNCTION auth_get_session_by_token_hash(TEXT) TO jl_app;
GRANT EXECUTE ON FUNCTION current_app_company_id() TO jl_app;
