import { z } from '@hono/zod-openapi';
import { createPaginatedEnvelopeSchema, ListQuerySchema } from '../lib/pagination.js';
import { AuditLogSchema } from './api.schemas.js';

export const BackupRunKindSchema = z.enum(['FULL_DB_AES256', 'COMPANY_ARCHIVE']);
export const BackupRunStatusSchema = z.enum([
  'PENDING',
  'RUNNING',
  'COMPLETED',
  'FAILED',
  'VERIFIED',
]);

export const BackupRunSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid().nullable(),
    kind: BackupRunKindSchema,
    status: BackupRunStatusSchema,
    r2_key: z.string().nullable(),
    mirror_status: z.record(z.string(), z.string()),
    sha256_checksum: z.string().nullable(),
    size_bytes: z.number().int().nonnegative(),
    triggered_by_user_id: z.string().uuid().nullable(),
    error_message: z.string().nullable(),
    metadata_json: z.record(z.string(), z.unknown()),
    created_at: z.string(),
    completed_at: z.string().nullable(),
    restored_verified_at: z.string().nullable(),
  })
  .openapi('BackupRun');

export const BackupRunResponseSchema = z
  .object({
    data: BackupRunSchema,
  })
  .openapi('BackupRunResponse');

export const ArchiveExportCreateResponseSchema = z
  .object({
    data: BackupRunSchema,
    download_url: z.string(),
  })
  .openapi('ArchiveExportCreateResponse');

export const PaginatedBackupRunsSchema = createPaginatedEnvelopeSchema(
  BackupRunSchema,
  'PaginatedBackupRuns',
);

export const RestoreDrillVerificationSchema = z
  .object({
    schema_name: z.string(),
    verified_checksum: z.boolean(),
    decrypted_bytes: z.number().int().nonnegative(),
    restored_tables: z.number().int().nonnegative(),
    table_counts: z.record(z.string(), z.number().int().nonnegative()),
    elapsed_ms: z.number().int().nonnegative(),
    verified_at: z.string(),
  })
  .openapi('RestoreDrillVerification');

export const VerifyBackupRestoreResponseSchema = z
  .object({
    data: BackupRunSchema,
    verification: RestoreDrillVerificationSchema,
  })
  .openapi('VerifyBackupRestoreResponse');

export const AuditDiffKindSchema = z.enum(['ADDED', 'REMOVED', 'CHANGED']);

export const AuditDiffEntrySchema = z
  .object({
    path: z.string(),
    kind: AuditDiffKindSchema,
    before: z.unknown(),
    after: z.unknown(),
  })
  .openapi('AuditDiffEntry');

export const AuditLogDiffResponseSchema = z
  .object({
    data: z.object({
      audit_log: AuditLogSchema,
      summary: z.object({
        added: z.number().int().nonnegative(),
        removed: z.number().int().nonnegative(),
        changed: z.number().int().nonnegative(),
        total: z.number().int().nonnegative(),
      }),
      diffs: z.array(AuditDiffEntrySchema),
    }),
  })
  .openapi('AuditLogDiffResponse');

export const AuditLogListQuerySchema = ListQuerySchema.extend({
  actor_user_id: z.string().uuid().optional(),
  entity_type: z.string().trim().min(1).max(64).optional(),
  action: z.string().trim().min(1).max(120).optional(),
  date_from: z.string().trim().min(1).max(64).optional(),
  date_to: z.string().trim().min(1).max(64).optional(),
});

export const SecuritySessionStatusSchema = z.enum(['ACTIVE', 'REVOKED', 'EXPIRED']);

export const SecuritySessionSchema = z
  .object({
    id: z.string().uuid(),
    company_id: z.string().uuid(),
    user_id: z.string().uuid(),
    user_name: z.string(),
    user_email: z.string().email(),
    two_factor_verified: z.boolean(),
    ip_address: z.string().nullable(),
    user_agent: z.string().nullable(),
    expires_at: z.string(),
    revoked_at: z.string().nullable(),
    created_at: z.string(),
    is_current: z.boolean(),
    status: SecuritySessionStatusSchema,
  })
  .openapi('SecuritySession');

export const SecuritySessionResponseSchema = z
  .object({
    data: SecuritySessionSchema,
  })
  .openapi('SecuritySessionResponse');

export const PaginatedSecuritySessionsSchema = createPaginatedEnvelopeSchema(
  SecuritySessionSchema,
  'PaginatedSecuritySessions',
);

export const SecuritySessionListQuerySchema = ListQuerySchema.extend({
  user_id: z.string().uuid().optional(),
});
