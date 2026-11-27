import { randomUUID } from 'node:crypto';
import { env } from '../config/env.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { Prisma } from '../generated/prisma/client.js';
import { AppError } from '../lib/errors.js';
import {
  buildPaginationMeta,
  type ListQueryInput,
  type PaginatedResult,
} from '../lib/pagination.js';
import { recordAuditLog } from '../services/audit.service.js';
import {
  serializeBackupRun,
  type ArchiveBackupRunDto,
} from '../services/archive-export.service.js';
import {
  createDatabaseBackupDump,
  decryptBackupPayload,
  encryptBackupPayload,
  restoreSqlIntoFreshSchema,
  type RestoreDrillVerificationResult,
} from '../services/backup-crypto.service.js';
import { getObjectBuffer, putObjectBuffer } from '../services/storage.service.js';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export interface MirrorUploadDependencies {
  uploadToGoogleDrive?: (params: {
    filename: string;
    encryptedBuffer: Buffer;
    sha256Checksum: string;
  }) => Promise<{ status: string; fileId?: string }>;
  uploadToTelegramChannel?: (params: {
    filename: string;
    encryptedBuffer: Buffer;
    sha256Checksum: string;
    sizeBytes: number;
  }) => Promise<{ status: string }>;
}

async function defaultUploadToGoogleDrive(params: {
  filename: string;
  encryptedBuffer: Buffer;
  sha256Checksum: string;
}): Promise<{ status: string; fileId?: string }> {
  if (!env.GOOGLE_DRIVE_ACCESS_TOKEN || !env.GOOGLE_DRIVE_BACKUP_FOLDER_ID) {
    return { status: 'SKIPPED_NO_CREDENTIALS' };
  }

  try {
    const boundary = `jlbackup_${randomUUID().replace(/-/g, '')}`;
    const metadata = JSON.stringify({
      name: params.filename,
      parents: [env.GOOGLE_DRIVE_BACKUP_FOLDER_ID],
      description: `SEPAKAM JL AES-256-GCM Backup (SHA-256: ${params.sha256Checksum})`,
    });

    const preamble = Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`,
      'utf8',
    );
    const epilogue = Buffer.from(`\r\n--${boundary}--`, 'utf8');
    const body = Buffer.concat([preamble, params.encryptedBuffer, epilogue]);

    const res = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.GOOGLE_DRIVE_ACCESS_TOKEN}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body,
        signal: AbortSignal.timeout(15000),
      },
    );

    if (!res.ok) {
      return { status: `FAILED_HTTP_${res.status}` };
    }
    const json = (await res.json()) as { id?: string };
    return { status: 'MIRRORED', ...(json.id ? { fileId: json.id } : {}) };
  } catch {
    return { status: 'FAILED_NETWORK' };
  }
}

async function defaultUploadToTelegramChannel(params: {
  filename: string;
  encryptedBuffer: Buffer;
  sha256Checksum: string;
  sizeBytes: number;
}): Promise<{ status: string }> {
  const targetChatId = env.TELEGRAM_BACKUP_CHAT_ID ?? env.TELEGRAM_CHAT_ID;
  if (!env.TELEGRAM_BOT_TOKEN || !targetChatId) {
    return { status: 'SKIPPED_NO_CREDENTIALS' };
  }

  try {
    const form = new FormData();
    form.append('chat_id', targetChatId);
    form.append(
      'caption',
      `SEPAKAM JL AES-256-GCM Backup\nFile: ${params.filename}\nSize: ${params.sizeBytes} bytes\nSHA-256: ${params.sha256Checksum}`,
    );
    form.append(
      'document',
      new Blob([new Uint8Array(params.encryptedBuffer)], { type: 'application/octet-stream' }),
      params.filename,
    );

    const res = await fetch(
      `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendDocument`,
      {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(15000),
      },
    );

    if (!res.ok) {
      return { status: `FAILED_HTTP_${res.status}` };
    }
    return { status: 'MIRRORED' };
  } catch {
    return { status: 'FAILED_NETWORK' };
  }
}

export async function runNightlyBackup(
  basePrisma: BasePrismaClient,
  options?: {
    triggeredByUserId?: string | null;
    auditCompanyId?: string | null;
    ipAddress?: string | null;
    encryptionKey?: string | Buffer;
    preferPgDump?: boolean;
    mirrors?: MirrorUploadDependencies;
  },
): Promise<ArchiveBackupRunDto> {
  const backupId = randomUUID();
  const timestampSlug = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `jl-platform-db-${timestampSlug}-${backupId.slice(0, 8)}.sql.gz.enc`;
  const r2Key = `backups/full/${filename}`;

  try {
    const dump = await createDatabaseBackupDump(basePrisma, {
      preferPgDump: options?.preferPgDump,
    });

    const encrypted = encryptBackupPayload(dump.sql, options?.encryptionKey);
    const stored = await putObjectBuffer(
      r2Key,
      encrypted.encryptedBuffer,
      'application/octet-stream',
    );

    const [gdriveRes, tgRes] = await Promise.all([
      (options?.mirrors?.uploadToGoogleDrive ?? defaultUploadToGoogleDrive)({
        filename,
        encryptedBuffer: encrypted.encryptedBuffer,
        sha256Checksum: encrypted.sha256Checksum,
      }),
      (options?.mirrors?.uploadToTelegramChannel ?? defaultUploadToTelegramChannel)({
        filename,
        encryptedBuffer: encrypted.encryptedBuffer,
        sha256Checksum: encrypted.sha256Checksum,
        sizeBytes: encrypted.encryptedBytes,
      }),
    ]);

    const mirrorStatus: Record<string, string> = {
      R2: stored.storageProvider === 'R2' ? 'UPLOADED' : 'LOCAL_FALLBACK',
      GOOGLE_DRIVE: gdriveRes.status,
      TELEGRAM: tgRes.status,
    };

    const completedAt = new Date();
    const created = await basePrisma.backupRun.create({
      data: {
        id: backupId,
        company_id: null,
        kind: 'FULL_DB_AES256',
        status: 'COMPLETED',
        r2_key: r2Key,
        mirror_status: mirrorStatus,
        sha256_checksum: encrypted.sha256Checksum,
        size_bytes: encrypted.encryptedBytes,
        triggered_by_user_id: options?.triggeredByUserId ?? null,
        metadata_json: {
          cipher: 'AES-256-GCM',
          compression: 'gzip',
          dump_method: dump.dumpMethod,
          raw_bytes: encrypted.rawBytes,
          compressed_bytes: encrypted.compressedBytes,
          encrypted_bytes: encrypted.encryptedBytes,
          iv_hex: encrypted.ivHex,
          auth_tag_hex: encrypted.authTagHex,
          table_counts: dump.tableCounts,
          storage_provider: stored.storageProvider,
          ...(gdriveRes.fileId ? { google_drive_file_id: gdriveRes.fileId } : {}),
        },
        completed_at: completedAt,
      },
    });

    if (options?.auditCompanyId) {
      await runWithTenantDb(
        basePrisma,
        async (tx) => {
          await recordAuditLog(tx, {
            companyId: options.auditCompanyId!,
            actorUserId: options.triggeredByUserId ?? null,
            entityType: 'BackupRun',
            entityId: created.id,
            action: 'security.backup_trigger',
            afterJson: {
              kind: created.kind,
              r2_key: created.r2_key,
              sha256_checksum: created.sha256_checksum,
              size_bytes: created.size_bytes,
              mirror_status: mirrorStatus,
            },
            ipAddress: options.ipAddress ?? null,
          });
        },
        options.auditCompanyId,
      );
    }

    return serializeBackupRun(created);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Nightly backup failed';
    const failed = await basePrisma.backupRun.create({
      data: {
        id: backupId,
        company_id: null,
        kind: 'FULL_DB_AES256',
        status: 'FAILED',
        r2_key: r2Key,
        mirror_status: {
          R2: 'FAILED',
          GOOGLE_DRIVE: 'SKIPPED',
          TELEGRAM: 'SKIPPED',
        },
        size_bytes: 0,
        triggered_by_user_id: options?.triggeredByUserId ?? null,
        error_message: message,
      },
    });
    return serializeBackupRun(failed);
  }
}

export async function verifyBackupRestoreDrill(
  basePrisma: BasePrismaClient,
  backupRunId: string,
  options?: { encryptionKey?: string | Buffer },
): Promise<{ backupRun: ArchiveBackupRunDto; verification: RestoreDrillVerificationResult }> {
  const ctx = requireTenantContext();

  const existing = await runWithTenantDb(basePrisma, async (tx) => {
    return tx.backupRun.findFirst({
      where: {
        id: backupRunId,
        OR: [{ company_id: ctx.companyId }, { company_id: null }],
      },
    });
  });

  if (!existing) {
    throw new AppError('NOT_FOUND', 'Backup run not found');
  }

  if (existing.kind !== 'FULL_DB_AES256') {
    throw new AppError(
      'VALIDATION_ERROR',
      'Restore verification drill is only supported for FULL_DB_AES256 backups',
    );
  }

  if (!existing.r2_key) {
    throw new AppError('CONFLICT', 'Backup run has no storage key to verify');
  }

  const encryptedBuffer = await getObjectBuffer(existing.r2_key);
  if (!encryptedBuffer) {
    throw new AppError('NOT_FOUND', 'Encrypted backup artifact is missing from storage');
  }

  const decryptedSqlBuffer = decryptBackupPayload(
    encryptedBuffer,
    existing.sha256_checksum,
    options?.encryptionKey,
  );
  const sqlDump = decryptedSqlBuffer.toString('utf8');

  const metaObj =
    typeof existing.metadata_json === 'object' && existing.metadata_json !== null
      ? (existing.metadata_json as Record<string, unknown>)
      : {};
  const expectedTableCounts =
    typeof metaObj['table_counts'] === 'object' && metaObj['table_counts'] !== null
      ? (metaObj['table_counts'] as Record<string, number>)
      : undefined;

  const restoreStats = await restoreSqlIntoFreshSchema(
    basePrisma,
    sqlDump,
    expectedTableCounts,
  );

  const verification: RestoreDrillVerificationResult = {
    ...restoreStats,
    verified_checksum: true,
    decrypted_bytes: decryptedSqlBuffer.length,
  };

  const verifiedAt = new Date(verification.verified_at);
  const updated = await basePrisma.backupRun.update({
    where: { id: existing.id },
    data: {
      status: 'VERIFIED',
      restored_verified_at: verifiedAt,
      metadata_json: {
        ...metaObj,
        last_restore_drill: {
          schema_name: verification.schema_name,
          verified_checksum: verification.verified_checksum,
          decrypted_bytes: verification.decrypted_bytes,
          restored_tables: verification.restored_tables,
          table_counts: verification.table_counts,
          elapsed_ms: verification.elapsed_ms,
          verified_at: verification.verified_at,
        },
      },
    },
  });

  await runWithTenantDb(basePrisma, async (tx) => {
    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'BackupRun',
      entityId: updated.id,
      action: 'security.backup_verify_restore',
      beforeJson: {
        status: existing.status,
        restored_verified_at: existing.restored_verified_at?.toISOString() ?? null,
      },
      afterJson: {
        status: updated.status,
        restored_verified_at: verifiedAt.toISOString(),
        schema_name: verification.schema_name,
        restored_tables: verification.restored_tables,
      },
      ipAddress: ctx.ipAddress,
    });
  });

  return {
    backupRun: serializeBackupRun(updated),
    verification,
  };
}

const BACKUP_SORT_FIELDS = new Set(['created_at', 'size_bytes', 'status', 'kind']);

export async function listBackupRuns(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<ArchiveBackupRunDto>> {
  const ctx = requireTenantContext();
  const sortBy = BACKUP_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'created_at';
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const scopeWhere: Prisma.BackupRunWhereInput = {
      OR: [{ company_id: ctx.companyId }, { company_id: null }],
      ...(query.status
        ? { status: query.status.toUpperCase() as 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'VERIFIED' }
        : {}),
      ...(query.q
        ? {
            OR: [
              { r2_key: { contains: query.q, mode: 'insensitive' } },
              { sha256_checksum: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const tabWhere: Prisma.BackupRunWhereInput =
      query.tab && query.tab !== 'all'
        ? {
            AND: [
              scopeWhere,
              { kind: query.tab.toUpperCase() as 'FULL_DB_AES256' | 'COMPANY_ARCHIVE' },
            ],
          }
        : scopeWhere;

    const [total, rows, fullCount, archiveCount] = await Promise.all([
      tx.backupRun.count({ where: tabWhere }),
      tx.backupRun.findMany({
        where: tabWhere,
        orderBy: { [sortBy]: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.backupRun.count({
        where: { AND: [scopeWhere, { kind: 'FULL_DB_AES256' }] },
      }),
      tx.backupRun.count({
        where: { AND: [scopeWhere, { kind: 'COMPANY_ARCHIVE' }] },
      }),
    ]);

    return {
      data: rows.map(serializeBackupRun),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: fullCount + archiveCount,
          FULL_DB_AES256: fullCount,
          COMPANY_ARCHIVE: archiveCount,
        },
        aggregates: {
          fullBackupsCount: fullCount,
          companyArchivesCount: archiveCount,
        },
      }),
    };
  });
}

export function startNightlyBackupScheduler(basePrisma: BasePrismaClient): () => void {
  const timer = setInterval(() => {
    void runNightlyBackup(basePrisma, { preferPgDump: true }).catch((err: unknown) => {
      console.error('[nightly-backup] Scheduled backup failed:', err);
    });
  }, ONE_DAY_MS);

  timer.unref();
  return () => clearInterval(timer);
}
