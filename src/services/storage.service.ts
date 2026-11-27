import { randomUUID } from 'node:crypto';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from '../config/env.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import {
  buildPaginationMeta,
  type ListQueryInput,
  type PaginatedResult,
} from '../lib/pagination.js';
import { Prisma } from '../generated/prisma/client.js';
import { recordAuditLog } from './audit.service.js';

export interface DocumentAttachmentDto {
  id: string;
  company_id: string;
  entity_type: string;
  entity_id: string;
  doc_type: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  storage_key: string;
  storage_provider: string;
  status: 'PENDING_UPLOAD' | 'UPLOADED' | 'DELETED';
  uploaded_by_user_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface PresignAttachmentResult {
  attachment: DocumentAttachmentDto;
  uploadUrl: string;
  downloadUrl: string;
  expiresInSeconds: number;
  storageProvider: 'R2' | 'LOCAL_TEST';
}

function serializeAttachment(row: {
  id: string;
  company_id: string;
  entity_type: string;
  entity_id: string;
  doc_type: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  storage_key: string;
  storage_provider: string;
  status: 'PENDING_UPLOAD' | 'UPLOADED' | 'DELETED';
  uploaded_by_user_id: string | null;
  created_at: Date;
  updated_at: Date;
}): DocumentAttachmentDto {
  return {
    id: row.id,
    company_id: row.company_id,
    entity_type: row.entity_type,
    entity_id: row.entity_id,
    doc_type: row.doc_type,
    file_name: row.file_name,
    mime_type: row.mime_type,
    size_bytes: row.size_bytes,
    storage_key: row.storage_key,
    storage_provider: row.storage_provider,
    status: row.status,
    uploaded_by_user_id: row.uploaded_by_user_id,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function createR2Client(): { client: S3Client; bucket: string } | null {
  if (
    !env.R2_ENDPOINT ||
    !env.R2_BUCKET ||
    !env.R2_ACCESS_KEY_ID ||
    !env.R2_SECRET_ACCESS_KEY
  ) {
    return null;
  }

  const client = new S3Client({
    region: 'auto',
    endpoint: env.R2_ENDPOINT,
    credentials: {
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    },
  });

  return { client, bucket: env.R2_BUCKET };
}

function sanitizeFileName(fileName: string): string {
  const cleaned = fileName
    .replace(/[^a-zA-Z0-9._-\u1780-\u17FF]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 120);
  return cleaned.length > 0 ? cleaned : 'document.bin';
}

async function generatePresignedUrls(params: {
  storageKey: string;
  mimeType: string;
  expiresInSeconds: number;
}): Promise<{ uploadUrl: string; downloadUrl: string; storageProvider: 'R2' | 'LOCAL_TEST' }> {
  const r2 = createR2Client();
  if (!r2) {
    const encodedKey = encodeURIComponent(params.storageKey);
    return {
      uploadUrl: `${env.APP_URL}/api/v1/documents/local-put?key=${encodedKey}`,
      downloadUrl: `${env.APP_URL}/api/v1/documents/local-get?key=${encodedKey}`,
      storageProvider: 'LOCAL_TEST',
    };
  }

  const putCmd = new PutObjectCommand({
    Bucket: r2.bucket,
    Key: params.storageKey,
    ContentType: params.mimeType,
  });
  const getCmd = new GetObjectCommand({
    Bucket: r2.bucket,
    Key: params.storageKey,
  });

  const [uploadUrl, downloadUrl] = await Promise.all([
    getSignedUrl(r2.client, putCmd, { expiresIn: params.expiresInSeconds }),
    getSignedUrl(r2.client, getCmd, { expiresIn: params.expiresInSeconds }),
  ]);

  return {
    uploadUrl,
    downloadUrl: env.R2_PUBLIC_BASE_URL
      ? `${env.R2_PUBLIC_BASE_URL.replace(/\/$/, '')}/${params.storageKey}`
      : downloadUrl,
    storageProvider: 'R2',
  };
}

export async function generatePresignedDownloadForKey(
  storageKey: string,
  mimeType = 'application/octet-stream',
  expiresInSeconds = 900,
): Promise<{ downloadUrl: string; expiresInSeconds: number; storageProvider: 'R2' | 'LOCAL_TEST' }> {
  const signed = await generatePresignedUrls({
    storageKey,
    mimeType,
    expiresInSeconds,
  });
  return {
    downloadUrl: signed.downloadUrl,
    expiresInSeconds,
    storageProvider: signed.storageProvider,
  };
}

export async function createPresignedAttachment(
  basePrisma: BasePrismaClient,
  input: {
    entity_type: string;
    entity_id: string;
    doc_type?: string;
    file_name: string;
    mime_type: string;
    size_bytes?: number;
    mark_uploaded?: boolean;
  },
): Promise<PresignAttachmentResult> {
  const ctx = requireTenantContext();
  const expiresInSeconds = 900;
  const safeName = sanitizeFileName(input.file_name);
  const storageKey = `companies/${ctx.companyId}/${input.entity_type.toLowerCase()}/${input.entity_id}/${randomUUID()}-${safeName}`;

  const signed = await generatePresignedUrls({
    storageKey,
    mimeType: input.mime_type,
    expiresInSeconds,
  });

  return runWithTenantDb(basePrisma, async (tx) => {
    const created = await tx.documentAttachment.create({
      data: {
        company_id: ctx.companyId,
        entity_type: input.entity_type,
        entity_id: input.entity_id,
        doc_type: (input.doc_type ?? 'RECEIPT').toUpperCase(),
        file_name: input.file_name,
        mime_type: input.mime_type,
        size_bytes: input.size_bytes ?? 0,
        storage_key: storageKey,
        storage_provider: signed.storageProvider,
        status: input.mark_uploaded ? 'UPLOADED' : 'PENDING_UPLOAD',
        uploaded_by_user_id: ctx.userId,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'DocumentAttachment',
      entityId: created.id,
      action: 'document.presign',
      afterJson: {
        entity_type: created.entity_type,
        entity_id: created.entity_id,
        doc_type: created.doc_type,
        file_name: created.file_name,
        storage_provider: created.storage_provider,
        status: created.status,
      },
      ipAddress: ctx.ipAddress,
    });

    return {
      attachment: serializeAttachment(created),
      uploadUrl: signed.uploadUrl,
      downloadUrl: signed.downloadUrl,
      expiresInSeconds,
      storageProvider: signed.storageProvider,
    };
  });
}

export async function confirmDocumentUpload(
  basePrisma: BasePrismaClient,
  attachmentId: string,
): Promise<DocumentAttachmentDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.documentAttachment.findFirst({
      where: { id: attachmentId, company_id: ctx.companyId },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Document attachment not found');
    }

    const updated = await tx.documentAttachment.update({
      where: { id: existing.id },
      data: { status: 'UPLOADED' },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'DocumentAttachment',
      entityId: updated.id,
      action: 'document.confirm_upload',
      beforeJson: { status: existing.status },
      afterJson: { status: updated.status },
      ipAddress: ctx.ipAddress,
    });

    return serializeAttachment(updated);
  });
}

export async function getDocumentDownloadUrl(
  basePrisma: BasePrismaClient,
  attachmentId: string,
): Promise<{ attachment: DocumentAttachmentDto; downloadUrl: string; expiresInSeconds: number }> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.documentAttachment.findFirst({
      where: { id: attachmentId, company_id: ctx.companyId },
    });
    if (!existing || existing.status === 'DELETED') {
      throw new AppError('NOT_FOUND', 'Document attachment not found');
    }

    const signed = await generatePresignedUrls({
      storageKey: existing.storage_key,
      mimeType: existing.mime_type,
      expiresInSeconds: 900,
    });

    return {
      attachment: serializeAttachment(existing),
      downloadUrl: signed.downloadUrl,
      expiresInSeconds: 900,
    };
  });
}

const DOC_SORT_FIELDS = new Set(['created_at', 'file_name', 'doc_type', 'status']);

export async function listDocuments(
  basePrisma: BasePrismaClient,
  query: ListQueryInput & { entity_type?: string; entity_id?: string },
): Promise<PaginatedResult<DocumentAttachmentDto>> {
  const ctx = requireTenantContext();
  const sortBy = DOC_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'created_at';
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const baseWhere: Prisma.DocumentAttachmentWhereInput = {
      company_id: ctx.companyId,
      status: { not: 'DELETED' },
      ...(query.entity_type ? { entity_type: query.entity_type } : {}),
      ...(query.entity_id ? { entity_id: query.entity_id } : {}),
      ...(query.q
        ? {
            OR: [
              { file_name: { contains: query.q, mode: 'insensitive' } },
              { doc_type: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const filteredWhere: Prisma.DocumentAttachmentWhereInput = {
      ...baseWhere,
      ...(query.tab && query.tab !== 'all' ? { doc_type: query.tab.toUpperCase() } : {}),
      ...(query.status ? { status: query.status.toUpperCase() as 'PENDING_UPLOAD' | 'UPLOADED' } : {}),
    };

    const [total, rows, uploadedCount, pendingCount] = await Promise.all([
      tx.documentAttachment.count({ where: filteredWhere }),
      tx.documentAttachment.findMany({
        where: filteredWhere,
        orderBy: { [sortBy]: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.documentAttachment.count({ where: { ...baseWhere, status: 'UPLOADED' } }),
      tx.documentAttachment.count({ where: { ...baseWhere, status: 'PENDING_UPLOAD' } }),
    ]);

    return {
      data: rows.map(serializeAttachment),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: uploadedCount + pendingCount,
          UPLOADED: uploadedCount,
          PENDING_UPLOAD: pendingCount,
        },
        aggregates: {
          uploadedCount,
          pendingCount,
        },
      }),
    };
  });
}
