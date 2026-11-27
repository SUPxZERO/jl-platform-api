-- M5 Hardening, Backups & Audit Diff Migration:
-- BackupRun, FORCE ROW LEVEL SECURITY, immutable financial/audit hard-DELETE triggers,
-- and AuditLog search indexes.

-- 1. Enums
CREATE TYPE "BackupRunKind" AS ENUM ('FULL_DB_AES256', 'COMPANY_ARCHIVE');
CREATE TYPE "BackupRunStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'VERIFIED');

-- 2. Backup Runs Table
CREATE TABLE "backup_runs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID,
  "kind" "BackupRunKind" NOT NULL,
  "status" "BackupRunStatus" NOT NULL DEFAULT 'PENDING',
  "r2_key" TEXT,
  "mirror_status" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "sha256_checksum" TEXT,
  "size_bytes" INTEGER NOT NULL DEFAULT 0,
  "triggered_by_user_id" UUID,
  "error_message" TEXT,
  "metadata_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completed_at" TIMESTAMPTZ(6),
  "restored_verified_at" TIMESTAMPTZ(6),
  CONSTRAINT "backup_runs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "backup_runs_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "backup_runs_triggered_by_user_id_fkey" FOREIGN KEY ("triggered_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "backup_runs_company_archive_requires_company" CHECK ("kind" <> 'COMPANY_ARCHIVE' OR "company_id" IS NOT NULL)
);

CREATE INDEX "backup_runs_company_id_kind_created_at_idx" ON "backup_runs"("company_id", "kind", "created_at" DESC);
CREATE INDEX "backup_runs_status_created_at_idx" ON "backup_runs"("status", "created_at" DESC);

-- 3. Additional AuditLog indexes for M5 backend-driven filtering
CREATE INDEX "audit_logs_company_id_actor_user_id_idx" ON "audit_logs"("company_id", "actor_user_id");
CREATE INDEX "audit_logs_entity_type_trgm_idx" ON "audit_logs" USING GIN ("entity_type" gin_trgm_ops);
CREATE INDEX "audit_logs_entity_id_trgm_idx" ON "audit_logs" USING GIN ("entity_id" gin_trgm_ops);

-- 4. Grant table privileges to non-superuser jl_app role
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO jl_app;

-- 5. Enable and FORCE Row Level Security on backup_runs
-- Tenant COMPANY_ARCHIVE rows are strictly isolated by company_id = current_app_company_id().
-- Platform FULL_DB_AES256 rows have company_id IS NULL.
ALTER TABLE "backup_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "backup_runs" FORCE ROW LEVEL SECURITY;
CREATE POLICY "backup_runs_tenant_isolation" ON "backup_runs"
  USING ("company_id" = current_app_company_id() OR "company_id" IS NULL)
  WITH CHECK ("company_id" = current_app_company_id() OR "company_id" IS NULL);

-- 6. Immutable Financial & Audit Record Protection: Forbid hard DELETE
CREATE OR REPLACE FUNCTION prevent_hard_delete_financial()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Hard DELETE is forbidden on immutable financial/audit table "%". Use status cancellation or voiding instead.', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER "trg_prevent_hard_delete_payment_requests"
  BEFORE DELETE ON "payment_requests"
  FOR EACH ROW
  EXECUTE FUNCTION prevent_hard_delete_financial();

CREATE TRIGGER "trg_prevent_hard_delete_commitments"
  BEFORE DELETE ON "commitments"
  FOR EACH ROW
  EXECUTE FUNCTION prevent_hard_delete_financial();

CREATE TRIGGER "trg_prevent_hard_delete_installments"
  BEFORE DELETE ON "installments"
  FOR EACH ROW
  EXECUTE FUNCTION prevent_hard_delete_financial();

CREATE TRIGGER "trg_prevent_hard_delete_payments"
  BEFORE DELETE ON "payments"
  FOR EACH ROW
  EXECUTE FUNCTION prevent_hard_delete_financial();

CREATE TRIGGER "trg_prevent_hard_delete_payroll_batches"
  BEFORE DELETE ON "payroll_batches"
  FOR EACH ROW
  EXECUTE FUNCTION prevent_hard_delete_financial();

CREATE TRIGGER "trg_prevent_hard_delete_payroll_lines"
  BEFORE DELETE ON "payroll_lines"
  FOR EACH ROW
  EXECUTE FUNCTION prevent_hard_delete_financial();

CREATE TRIGGER "trg_prevent_hard_delete_audit_logs"
  BEFORE DELETE ON "audit_logs"
  FOR EACH ROW
  EXECUTE FUNCTION prevent_hard_delete_financial();
