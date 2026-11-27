-- M4 Controls & Integrations Migration:
-- TelegramLink, ImportJob, BankStatementBatch, BankStatementLine, ChangeOrder, SavedFilterPreset,
-- GIN + pg_trgm indexes, SECURITY DEFINER webhook helpers, and FORCE ROW LEVEL SECURITY

-- 1. Enums
CREATE TYPE "ImportEntityType" AS ENUM ('PAYEE', 'BUDGET_LINE', 'PAYMENT_REQUEST');
CREATE TYPE "ImportJobStatus" AS ENUM ('PREVIEWED', 'COMMITTED', 'FAILED');
CREATE TYPE "BankMatchStatus" AS ENUM ('UNMATCHED', 'SUGGESTED', 'MATCHED');
CREATE TYPE "ChangeOrderStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- 2. Telegram Links
CREATE TABLE "telegram_links" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "link_token" TEXT,
  "link_token_expires_at" TIMESTAMPTZ(6),
  "telegram_chat_id" TEXT,
  "telegram_username" TEXT,
  "verified_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "telegram_links_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "telegram_links_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "telegram_links_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "telegram_links_company_id_user_id_key" ON "telegram_links"("company_id", "user_id");
CREATE UNIQUE INDEX "telegram_links_link_token_key" ON "telegram_links"("link_token");
CREATE INDEX "telegram_links_company_id_telegram_chat_id_idx" ON "telegram_links"("company_id", "telegram_chat_id");

-- 3. Excel / CSV / JSON Import Jobs
CREATE TABLE "import_jobs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "created_by_user_id" UUID,
  "entity_type" "ImportEntityType" NOT NULL,
  "filename" TEXT NOT NULL,
  "source_format" TEXT NOT NULL DEFAULT 'JSON',
  "status" "ImportJobStatus" NOT NULL DEFAULT 'PREVIEWED',
  "column_mapping_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "parsed_rows_json" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "summary_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "errors_json" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "committed_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "import_jobs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "import_jobs_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "import_jobs_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "import_jobs_company_id_status_created_at_idx" ON "import_jobs"("company_id", "status", "created_at" DESC);
CREATE INDEX "import_jobs_filename_trgm_idx" ON "import_jobs" USING GIN ("filename" gin_trgm_ops);
CREATE INDEX "import_jobs_summary_json_gin_idx" ON "import_jobs" USING GIN ("summary_json");

-- 4. Bank Statement Batches & Lines (Manual Reconciliation)
CREATE TABLE "bank_statement_batches" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "batch_no" TEXT NOT NULL,
  "bank_name" TEXT NOT NULL,
  "account_no" TEXT,
  "filename" TEXT NOT NULL,
  "currency_code" TEXT NOT NULL DEFAULT 'USD',
  "statement_from" TIMESTAMPTZ(6),
  "statement_to" TIMESTAMPTZ(6),
  "total_lines" INTEGER NOT NULL DEFAULT 0,
  "matched_lines" INTEGER NOT NULL DEFAULT 0,
  "total_amount" DECIMAL(19, 4) NOT NULL DEFAULT 0,
  "uploaded_by_user_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "bank_statement_batches_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "bank_statement_batches_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "bank_statement_batches_uploaded_by_user_id_fkey" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "bank_statement_batches_company_id_batch_no_key" ON "bank_statement_batches"("company_id", "batch_no");
CREATE INDEX "bank_statement_batches_company_id_created_at_idx" ON "bank_statement_batches"("company_id", "created_at" DESC);
CREATE INDEX "bank_statement_batches_batch_no_trgm_idx" ON "bank_statement_batches" USING GIN ("batch_no" gin_trgm_ops);
CREATE INDEX "bank_statement_batches_bank_name_trgm_idx" ON "bank_statement_batches" USING GIN ("bank_name" gin_trgm_ops);

CREATE TABLE "bank_statement_lines" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "batch_id" UUID NOT NULL,
  "line_no" INTEGER NOT NULL,
  "statement_date" TIMESTAMPTZ(6) NOT NULL,
  "reference" TEXT,
  "description" TEXT NOT NULL,
  "amount" DECIMAL(19, 4) NOT NULL,
  "currency_code" TEXT NOT NULL DEFAULT 'USD',
  "matched_payment_id" UUID,
  "suggested_payment_id" UUID,
  "match_status" "BankMatchStatus" NOT NULL DEFAULT 'UNMATCHED',
  "match_confidence" DECIMAL(5, 2),
  "matched_by_user_id" UUID,
  "matched_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "bank_statement_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "bank_statement_lines_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "bank_statement_lines_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "bank_statement_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "bank_statement_lines_matched_payment_id_fkey" FOREIGN KEY ("matched_payment_id") REFERENCES "payments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "bank_statement_lines_suggested_payment_id_fkey" FOREIGN KEY ("suggested_payment_id") REFERENCES "payments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "bank_statement_lines_matched_by_user_id_fkey" FOREIGN KEY ("matched_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "bank_statement_lines_batch_id_line_no_key" ON "bank_statement_lines"("batch_id", "line_no");
CREATE INDEX "bank_statement_lines_company_id_match_status_statement_date_idx" ON "bank_statement_lines"("company_id", "match_status", "statement_date" DESC);
CREATE INDEX "bank_statement_lines_company_id_batch_id_idx" ON "bank_statement_lines"("company_id", "batch_id");
CREATE INDEX "bank_statement_lines_company_id_matched_payment_id_idx" ON "bank_statement_lines"("company_id", "matched_payment_id");
CREATE INDEX "bank_statement_lines_reference_trgm_idx" ON "bank_statement_lines" USING GIN ("reference" gin_trgm_ops);
CREATE INDEX "bank_statement_lines_description_trgm_idx" ON "bank_statement_lines" USING GIN ("description" gin_trgm_ops);

-- 5. Commitment Change Orders
CREATE TABLE "change_orders" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "change_order_no" TEXT NOT NULL,
  "commitment_id" UUID NOT NULL,
  "delta_amount" DECIMAL(19, 4) NOT NULL,
  "delta_base_amount" DECIMAL(19, 4) NOT NULL,
  "currency_code" TEXT NOT NULL,
  "exchange_rate_to_base" DECIMAL(19, 6) NOT NULL,
  "base_currency_code" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "status" "ChangeOrderStatus" NOT NULL DEFAULT 'PENDING',
  "over_budget_justification" TEXT,
  "requested_by_user_id" UUID,
  "approved_by_user_id" UUID,
  "approved_at" TIMESTAMPTZ(6),
  "rejected_by_user_id" UUID,
  "rejected_at" TIMESTAMPTZ(6),
  "rejection_reason" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "change_orders_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "change_orders_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "change_orders_commitment_id_fkey" FOREIGN KEY ("commitment_id") REFERENCES "commitments"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "change_orders_requested_by_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "change_orders_approved_by_user_id_fkey" FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "change_orders_rejected_by_user_id_fkey" FOREIGN KEY ("rejected_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "change_orders_company_id_change_order_no_key" ON "change_orders"("company_id", "change_order_no");
CREATE INDEX "change_orders_company_id_commitment_id_status_idx" ON "change_orders"("company_id", "commitment_id", "status");
CREATE INDEX "change_orders_change_order_no_trgm_idx" ON "change_orders" USING GIN ("change_order_no" gin_trgm_ops);
CREATE INDEX "change_orders_reason_trgm_idx" ON "change_orders" USING GIN ("reason" gin_trgm_ops);

-- 6. Saved Filter Presets
CREATE TABLE "saved_filter_presets" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "page_key" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "query_params_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "is_shared" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "saved_filter_presets_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "saved_filter_presets_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "saved_filter_presets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "saved_filter_presets_company_id_page_key_user_id_idx" ON "saved_filter_presets"("company_id", "page_key", "user_id");
CREATE INDEX "saved_filter_presets_name_trgm_idx" ON "saved_filter_presets" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "saved_filter_presets_query_params_json_gin_idx" ON "saved_filter_presets" USING GIN ("query_params_json");

-- 7. Grant table privileges to non-superuser jl_app role
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO jl_app;

-- 8. Enable and FORCE Row Level Security on every new tenant-scoped table
ALTER TABLE "telegram_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "telegram_links" FORCE ROW LEVEL SECURITY;
CREATE POLICY "telegram_links_tenant_isolation" ON "telegram_links"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "import_jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "import_jobs" FORCE ROW LEVEL SECURITY;
CREATE POLICY "import_jobs_tenant_isolation" ON "import_jobs"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "bank_statement_batches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "bank_statement_batches" FORCE ROW LEVEL SECURITY;
CREATE POLICY "bank_statement_batches_tenant_isolation" ON "bank_statement_batches"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "bank_statement_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "bank_statement_lines" FORCE ROW LEVEL SECURITY;
CREATE POLICY "bank_statement_lines_tenant_isolation" ON "bank_statement_lines"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "change_orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "change_orders" FORCE ROW LEVEL SECURITY;
CREATE POLICY "change_orders_tenant_isolation" ON "change_orders"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

ALTER TABLE "saved_filter_presets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "saved_filter_presets" FORCE ROW LEVEL SECURITY;
CREATE POLICY "saved_filter_presets_tenant_isolation" ON "saved_filter_presets"
  USING ("company_id" = current_app_company_id())
  WITH CHECK ("company_id" = current_app_company_id());

-- 9. Narrow SECURITY DEFINER helpers for Telegram webhook pre-tenant resolution
CREATE OR REPLACE FUNCTION telegram_find_link_by_token(p_link_token TEXT)
RETURNS TABLE (
  id UUID,
  company_id UUID,
  user_id UUID,
  link_token_expires_at TIMESTAMPTZ(6),
  verified_at TIMESTAMPTZ(6)
)
LANGUAGE SQL SECURITY DEFINER SET search_path = public AS $$
  SELECT
    tl.id,
    tl.company_id,
    tl.user_id,
    tl.link_token_expires_at,
    tl.verified_at
  FROM "telegram_links" tl
  WHERE tl.link_token = p_link_token
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION telegram_find_verified_links_by_chat_id(p_chat_id TEXT)
RETURNS TABLE (
  id UUID,
  company_id UUID,
  user_id UUID
)
LANGUAGE SQL SECURITY DEFINER SET search_path = public AS $$
  SELECT
    tl.id,
    tl.company_id,
    tl.user_id
  FROM "telegram_links" tl
  WHERE tl.telegram_chat_id = p_chat_id
    AND tl.verified_at IS NOT NULL;
$$;

REVOKE ALL ON FUNCTION telegram_find_link_by_token(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION telegram_find_verified_links_by_chat_id(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION telegram_find_link_by_token(TEXT) TO jl_app;
GRANT EXECUTE ON FUNCTION telegram_find_verified_links_by_chat_id(TEXT) TO jl_app;
