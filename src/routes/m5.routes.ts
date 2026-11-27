import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import type { BasePrismaClient } from '../db/rls-client.js';
import { ApiErrorSchema } from '../lib/errors.js';
import { ListQuerySchema } from '../lib/pagination.js';
import {
  extractClientIp,
  requireRoles,
  type AuthVariables,
} from '../middleware/auth.middleware.js';
import {
  ArchiveExportCreateResponseSchema,
  AuditLogDiffResponseSchema,
  BackupRunResponseSchema,
  PaginatedBackupRunsSchema,
  PaginatedSecuritySessionsSchema,
  SecuritySessionListQuerySchema,
  SecuritySessionResponseSchema,
  VerifyBackupRestoreResponseSchema,
} from '../schemas/m5.schemas.js';
import {
  createCompanyArchiveExport,
  downloadCompanyArchiveExport,
} from '../services/archive-export.service.js';
import { getAuditLogDiff } from '../services/audit.service.js';
import {
  listSecuritySessions,
  revokeSecuritySession,
} from '../services/security-sessions.service.js';
import {
  listBackupRuns,
  runNightlyBackup,
  verifyBackupRestoreDrill,
} from '../workers/nightly-backup.js';

const UuidParamSchema = z.object({ id: z.string().uuid() });
const SECURITY_ADMIN_ROLES = ['DEVELOPER_ADMIN', 'COMPANY_OWNER'] as const;

export function registerM5Routes(
  api: OpenAPIHono<{ Variables: AuthVariables }>,
  basePrisma: BasePrismaClient,
): void {
  // ==========================================
  // 1. Audit Log Computed Field-Level Diff
  // ==========================================

  api.openapi(
    createRoute({
      method: 'get',
      path: '/audit-logs/{id}/diff',
      tags: ['Audit'],
      summary: 'Compute field-level before/after JSON diff for an immutable audit log entry',
      request: {
        params: UuidParamSchema,
      },
      responses: {
        200: {
          description: 'Audit log entry with computed before/after field diffs',
          content: { 'application/json': { schema: AuditLogDiffResponseSchema } },
        },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const result = await getAuditLogDiff(basePrisma, id);
      return c.json({ data: result }, 200);
    },
  );

  // ==========================================
  // 2. 1-Click Full Company Archive Export
  // ==========================================

  api.use('/security/archive-export', requireRoles(SECURITY_ADMIN_ROLES));
  api.use('/security/archive-export/*', requireRoles(SECURITY_ADMIN_ROLES));
  api.use('/security/backups', requireRoles(SECURITY_ADMIN_ROLES));
  api.use('/security/backups/*', requireRoles(SECURITY_ADMIN_ROLES));

  api.openapi(
    createRoute({
      method: 'post',
      path: '/security/archive-export',
      tags: ['Security & Backups'],
      summary:
        'Generate a 1-click full company archive (.xlsx + .json + attachment manifest/files in .zip) strictly scoped to the active company',
      responses: {
        201: {
          description: 'Company archive export generated',
          content: { 'application/json': { schema: ArchiveExportCreateResponseSchema } },
        },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const result = await createCompanyArchiveExport(basePrisma);
      return c.json(
        {
          data: result.backupRun,
          download_url: result.download_url,
        },
        201,
      );
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/security/archive-export/{id}/download',
      tags: ['Security & Backups'],
      summary: 'Download a previously generated Full Company Archive .zip bundle',
      request: {
        params: UuidParamSchema,
      },
      responses: {
        200: {
          description: 'Company archive ZIP bundle bytes',
          content: {
            'application/zip': {
              schema: {
                type: 'string',
                format: 'binary',
              },
            },
          },
        },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const archive = await downloadCompanyArchiveExport(basePrisma, id);
      const arrayBuffer = archive.buffer.buffer.slice(
        archive.buffer.byteOffset,
        archive.buffer.byteOffset + archive.buffer.byteLength,
      ) as ArrayBuffer;

      return new Response(arrayBuffer, {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${archive.filename}"`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'Referrer-Policy': 'strict-origin-when-cross-origin',
          'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
          ...(archive.sha256Checksum
            ? { 'X-Archive-SHA256': archive.sha256Checksum }
            : {}),
        },
      });
    },
  );

  // ==========================================
  // 3. Nightly AES-256-GCM Backups & Restore Drill
  // ==========================================

  api.openapi(
    createRoute({
      method: 'get',
      path: '/security/backups',
      tags: ['Security & Backups'],
      summary: 'List full AES-256-GCM backup runs and tenant company archive exports',
      request: {
        query: ListQuerySchema,
      },
      responses: {
        200: {
          description: 'Paginated backup runs',
          content: { 'application/json': { schema: PaginatedBackupRunsSchema } },
        },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const result = await listBackupRuns(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/security/backups/trigger',
      tags: ['Security & Backups'],
      summary: 'Trigger an on-demand AES-256-GCM encrypted backup with R2 and off-platform mirrors',
      responses: {
        201: {
          description: 'Backup run completed',
          content: { 'application/json': { schema: BackupRunResponseSchema } },
        },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const authSession = c.get('authSession');
      const run = await runNightlyBackup(basePrisma, {
        triggeredByUserId: authSession.user.id,
        auditCompanyId: authSession.company.id,
        ipAddress: extractClientIp(c),
        preferPgDump: true,
      });
      return c.json({ data: run }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/security/backups/{id}/verify-restore',
      tags: ['Security & Backups'],
      summary:
        'Decrypt, verify SHA-256 checksum, and execute a fresh PostgreSQL schema restore drill',
      request: {
        params: UuidParamSchema,
      },
      responses: {
        200: {
          description: 'Restore verification drill completed',
          content: { 'application/json': { schema: VerifyBackupRestoreResponseSchema } },
        },
        400: { description: 'Validation error', content: { 'application/json': { schema: ApiErrorSchema } } },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
        409: { description: 'Checksum or decryption failure', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const result = await verifyBackupRestoreDrill(basePrisma, id);
      return c.json(
        {
          data: result.backupRun,
          verification: result.verification,
        },
        200,
      );
    },
  );

  // ==========================================
  // 4. Active Sessions Management
  // ==========================================

  api.openapi(
    createRoute({
      method: 'get',
      path: '/security/sessions',
      tags: ['Security & Backups'],
      summary: 'List active/revoked sessions for the active company (or current user)',
      request: {
        query: SecuritySessionListQuerySchema,
      },
      responses: {
        200: {
          description: 'Paginated security sessions',
          content: { 'application/json': { schema: PaginatedSecuritySessionsSchema } },
        },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const result = await listSecuritySessions(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/security/sessions/{id}/revoke',
      tags: ['Security & Backups'],
      summary: 'Revoke an active session within the active company',
      request: {
        params: UuidParamSchema,
      },
      responses: {
        200: {
          description: 'Revoked session',
          content: { 'application/json': { schema: SecuritySessionResponseSchema } },
        },
        401: { description: 'Unauthenticated', content: { 'application/json': { schema: ApiErrorSchema } } },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const session = await revokeSecuritySession(basePrisma, id);
      return c.json({ data: session }, 200);
    },
  );
}
