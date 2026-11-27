import { execFile } from 'node:child_process';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import { env } from '../config/env.js';
import type { BasePrismaClient } from '../db/rls-client.js';
import { AppError } from '../lib/errors.js';

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = resolve(__dirname, '../../prisma/migrations');

const MAGIC_HEADER = Buffer.from('JLBK1', 'ascii');
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

/**
 * Topological table order respecting all foreign key dependencies so SQL dumps
 * restore cleanly into an empty PostgreSQL schema without replication_role bypass.
 */
export const BACKUP_TABLE_ORDER = [
  'companies',
  'users',
  'departments',
  'company_members',
  'sessions',
  'currencies',
  'exchange_rate_history',
  'custom_field_definitions',
  'audit_logs',
  'budgets',
  'budget_lines',
  'plan_items',
  'budget_transfers',
  'request_types',
  'payees',
  'payment_requests',
  'approval_steps',
  'commitments',
  'installments',
  'payments',
  'document_attachments',
  'employees',
  'payroll_batches',
  'cash_advances',
  'payroll_lines',
  'expense_claims',
  'leave_requests',
  'holidays',
  'saas_subscriptions',
  'domain_ssl_assets',
  'hardware_assets',
  'it_ticket_requests',
  'in_app_notifications',
  'projects',
  'project_phases',
  'project_activities',
  'risk_items',
  'approval_rules',
  'numbering_sequences',
  'role_policies',
  'telegram_links',
  'import_jobs',
  'bank_statement_batches',
  'bank_statement_lines',
  'change_orders',
  'saved_filter_presets',
  'backup_runs',
] as const;

export interface EncryptedBackupArtifact {
  encryptedBuffer: Buffer;
  sha256Checksum: string;
  ivHex: string;
  authTagHex: string;
  rawBytes: number;
  compressedBytes: number;
  encryptedBytes: number;
}

export interface BackupDumpResult {
  sql: string;
  dumpMethod: 'pg_dump' | 'deterministic_sql';
  tableCounts: Record<string, number>;
}

export interface RestoreDrillVerificationResult {
  schema_name: string;
  verified_checksum: boolean;
  decrypted_bytes: number;
  restored_tables: number;
  table_counts: Record<string, number>;
  elapsed_ms: number;
  verified_at: string;
}

export function resolveBackupEncryptionKey(overrideKey?: string | Buffer): Buffer {
  if (Buffer.isBuffer(overrideKey)) {
    if (overrideKey.length !== 32) {
      throw new AppError('VALIDATION_ERROR', 'AES-256 backup key must be 32 bytes');
    }
    return overrideKey;
  }

  const rawKey = overrideKey ?? env.BACKUP_ENCRYPTION_KEY;
  if (rawKey && rawKey.trim().length > 0) {
    const trimmed = rawKey.trim();
    if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
      return Buffer.from(trimmed, 'hex');
    }
    return createHash('sha256').update(trimmed, 'utf8').digest();
  }

  const derived = hkdfSync(
    'sha256',
    Buffer.from(env.AUTH_SECRET, 'utf8'),
    Buffer.from('jl-platform-backup-salt-v1', 'utf8'),
    Buffer.from('aes-256-gcm-backup-encryption-key', 'utf8'),
    32,
  );
  return Buffer.from(derived);
}

export function computeSha256Hex(payload: Buffer | Uint8Array | string): string {
  return createHash('sha256').update(payload).digest('hex');
}

export function encryptBackupPayload(
  plaintextPayload: Buffer | string,
  overrideKey?: string | Buffer,
): EncryptedBackupArtifact {
  const rawBuffer = Buffer.isBuffer(plaintextPayload)
    ? plaintextPayload
    : Buffer.from(plaintextPayload, 'utf8');
  const compressed = gzipSync(rawBuffer, { level: 6 });
  const key = resolveBackupEncryptionKey(overrideKey);
  const iv = randomBytes(IV_BYTES);

  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const encryptedBuffer = Buffer.concat([MAGIC_HEADER, iv, authTag, ciphertext]);
  const sha256Checksum = computeSha256Hex(encryptedBuffer);

  return {
    encryptedBuffer,
    sha256Checksum,
    ivHex: iv.toString('hex'),
    authTagHex: authTag.toString('hex'),
    rawBytes: rawBuffer.length,
    compressedBytes: compressed.length,
    encryptedBytes: encryptedBuffer.length,
  };
}

export function decryptBackupPayload(
  encryptedBuffer: Buffer,
  expectedSha256?: string | null,
  overrideKey?: string | Buffer,
): Buffer {
  if (expectedSha256) {
    const actualSha = computeSha256Hex(encryptedBuffer);
    const actualBuf = Buffer.from(actualSha, 'hex');
    const expectedBuf = Buffer.from(expectedSha256, 'hex');
    if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
      throw new AppError('CONFLICT', 'Backup SHA-256 checksum verification failed');
    }
  }

  const minLen = MAGIC_HEADER.length + IV_BYTES + AUTH_TAG_BYTES;
  if (encryptedBuffer.length < minLen) {
    throw new AppError('CONFLICT', 'Encrypted backup payload is truncated');
  }

  const header = encryptedBuffer.subarray(0, MAGIC_HEADER.length);
  if (!header.equals(MAGIC_HEADER)) {
    throw new AppError('CONFLICT', 'Unsupported encrypted backup header format');
  }

  const ivStart = MAGIC_HEADER.length;
  const tagStart = ivStart + IV_BYTES;
  const cipherStart = tagStart + AUTH_TAG_BYTES;

  const iv = encryptedBuffer.subarray(ivStart, tagStart);
  const authTag = encryptedBuffer.subarray(tagStart, cipherStart);
  const ciphertext = encryptedBuffer.subarray(cipherStart);

  const key = resolveBackupEncryptionKey(overrideKey);

  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return gunzipSync(compressed);
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Decryption failure';
    throw new AppError('CONFLICT', `AES-256-GCM decryption or authentication failed: ${reason}`);
  }
}

function escapeSqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function formatSqlValue(value: unknown, udtName: string): string {
  if (value === null || value === undefined) {
    return 'NULL';
  }
  if (typeof value === 'boolean') {
    return value ? 'TRUE' : 'FALSE';
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'NULL';
    return String(value);
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (value instanceof Date) {
    return `${escapeSqlString(value.toISOString())}::timestamptz`;
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    const hex = Buffer.from(value).toString('hex');
    return `'\\x${hex}'::bytea`;
  }
  if (udtName === 'jsonb' || udtName === 'json') {
    const jsonText = typeof value === 'string' ? value : JSON.stringify(value);
    return `${escapeSqlString(jsonText)}::${udtName}`;
  }
  if (typeof value === 'object') {
    if (
      'toFixed' in value &&
      typeof (value as { toFixed?: unknown }).toFixed === 'function'
    ) {
      return escapeSqlString((value as { toString: () => string }).toString());
    }
    return `${escapeSqlString(JSON.stringify(value))}::jsonb`;
  }
  const str = typeof value === 'string' ? value : JSON.stringify(value);
  if (udtName === 'uuid') {
    return `${escapeSqlString(str)}::uuid`;
  }
  if (udtName === 'timestamptz') {
    return `${escapeSqlString(str)}::timestamptz`;
  }
  return escapeSqlString(str);
}

async function readOrderedMigrationSql(): Promise<string> {
  const entries = await readdir(MIGRATIONS_DIR, { withFileTypes: true });
  const migrationDirs = entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));

  const parts: string[] = [];
  for (const dirName of migrationDirs) {
    const sqlPath = resolve(MIGRATIONS_DIR, dirName, 'migration.sql');
    const sqlText = await readFile(sqlPath, 'utf8');
    parts.push(`-- Migration: ${dirName}\n${sqlText}`);
  }
  return parts.join('\n\n');
}

export async function generateDeterministicSqlDump(
  basePrisma: BasePrismaClient,
): Promise<BackupDumpResult> {
  const schemaSql = await readOrderedMigrationSql();
  const tableCounts: Record<string, number> = {};
  const lines: string[] = [
    '-- SEPAKAM JL Platform Deterministic Backup Dump',
    `-- Generated At: ${new Date().toISOString()}`,
    '',
    '-- ==========================================',
    '-- SECTION 1: SCHEMA DDL',
    '-- ==========================================',
    schemaSql,
    '',
    '-- ==========================================',
    '-- SECTION 2: TABLE DATA',
    '-- ==========================================',
  ];

  for (const tableName of BACKUP_TABLE_ORDER) {
    const cols = await basePrisma.$queryRawUnsafe<
      Array<{ column_name: string; udt_name: string }>
    >(
      `SELECT column_name, udt_name
       FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = $1
       ORDER BY ordinal_position ASC`,
      tableName,
    );

    if (cols.length === 0) {
      tableCounts[tableName] = 0;
      continue;
    }

    const orderClause =
      tableName === 'payments'
        ? 'ORDER BY parent_payment_id NULLS FIRST, created_at ASC, id ASC'
        : cols.some((c) => c.column_name === 'created_at')
          ? 'ORDER BY created_at ASC, id ASC'
          : 'ORDER BY id ASC';

    const rows = await basePrisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT * FROM "${tableName}" ${orderClause}`,
    );

    tableCounts[tableName] = rows.length;
    if (rows.length === 0) continue;

    lines.push(`-- Table: ${tableName} (${rows.length} rows)`);
    const colList = cols.map((c) => `"${c.column_name}"`).join(', ');

    for (const row of rows) {
      const valuesList = cols
        .map((c) => formatSqlValue(row[c.column_name], c.udt_name))
        .join(', ');
      lines.push(`INSERT INTO "${tableName}" (${colList}) VALUES (${valuesList});`);
    }
    lines.push('');
  }

  return {
    sql: lines.join('\n'),
    dumpMethod: 'deterministic_sql',
    tableCounts,
  };
}

export async function createDatabaseBackupDump(
  basePrisma: BasePrismaClient,
  options?: { preferPgDump?: boolean },
): Promise<BackupDumpResult> {
  if (options?.preferPgDump && env.DATABASE_URL.startsWith('postgres')) {
    try {
      const { stdout } = await execFileAsync(
        'pg_dump',
        ['--no-owner', '--no-privileges', '--clean', '--if-exists', env.DATABASE_URL],
        { maxBuffer: 64 * 1024 * 1024, timeout: 30000 },
      );
      if (stdout && stdout.trim().length > 0) {
        const tableCounts: Record<string, number> = {};
        for (const tableName of BACKUP_TABLE_ORDER) {
          const countRows = await basePrisma.$queryRawUnsafe<Array<{ cnt: string | number }>>(
            `SELECT COUNT(*)::int AS cnt FROM "${tableName}"`,
          );
          tableCounts[tableName] = Number(countRows[0]?.cnt ?? 0);
        }
        return {
          sql: stdout,
          dumpMethod: 'pg_dump',
          tableCounts,
        };
      }
    } catch {
      // Fallback cleanly to deterministic SQL dump when pg_dump binary or TCP Postgres is absent
    }
  }

  return generateDeterministicSqlDump(basePrisma);
}

/**
 * Splits a PostgreSQL script into individual executable statements while preserving
 * single-quoted literals, dollar-quoted PL/pgSQL blocks ($$...$$), and comments.
 */
export function splitPostgresSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let i = 0;
  let inSingleQuote = false;
  let inLineComment = false;
  let inBlockComment = false;
  let dollarTag: string | null = null;

  while (i < sql.length) {
    const ch = sql[i] ?? '';
    const next = sql[i + 1] ?? '';

    if (inLineComment) {
      current += ch;
      if (ch === '\n') inLineComment = false;
      i += 1;
      continue;
    }

    if (inBlockComment) {
      current += ch;
      if (ch === '*' && next === '/') {
        current += next;
        inBlockComment = false;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }

    if (dollarTag !== null) {
      if (sql.startsWith(dollarTag, i)) {
        current += dollarTag;
        i += dollarTag.length;
        dollarTag = null;
        continue;
      }
      current += ch;
      i += 1;
      continue;
    }

    if (inSingleQuote) {
      current += ch;
      if (ch === "'" && next === "'") {
        current += next;
        i += 2;
        continue;
      }
      if (ch === "'") {
        inSingleQuote = false;
      }
      i += 1;
      continue;
    }

    if (ch === '-' && next === '-') {
      current += '--';
      inLineComment = true;
      i += 2;
      continue;
    }

    if (ch === '/' && next === '*') {
      current += '/*';
      inBlockComment = true;
      i += 2;
      continue;
    }

    if (ch === "'") {
      current += ch;
      inSingleQuote = true;
      i += 1;
      continue;
    }

    if (ch === '$') {
      const rest = sql.slice(i);
      const match = /^(\$[A-Za-z_0-9]*\$)/.exec(rest);
      if (match?.[1]) {
        dollarTag = match[1];
        current += dollarTag;
        i += dollarTag.length;
        continue;
      }
    }

    if (ch === ';') {
      const trimmed = current.trim();
      if (trimmed.length > 0 && !trimmed.split('\n').every((line) => line.trim().startsWith('--') || line.trim().length === 0)) {
        statements.push(trimmed);
      }
      current = '';
      i += 1;
      continue;
    }

    current += ch;
    i += 1;
  }

  const tail = current.trim();
  if (tail.length > 0 && !tail.split('\n').every((line) => line.trim().startsWith('--') || line.trim().length === 0)) {
    statements.push(tail);
  }

  return statements;
}

export function scopeSqlDumpToSchema(sql: string, targetSchema: string): string {
  const dataMarker = '-- SECTION 2: TABLE DATA';
  const markerIndex = sql.indexOf(dataMarker);
  const ddlPart = markerIndex === -1 ? sql : sql.slice(0, markerIndex);
  const dataPart = markerIndex === -1 ? '' : sql.slice(markerIndex);

  const scopedDdl = ddlPart
    .replace(/SCHEMA\s+public\b/gi, `SCHEMA "${targetSchema}"`)
    .replace(/SET\s+search_path\s*=\s*public\b/gi, `SET search_path = "${targetSchema}", public`)
    .replace(/\bpublic\./g, `"${targetSchema}".`);

  return `${scopedDdl}${dataPart}`;
}

export async function restoreSqlIntoFreshSchema(
  basePrisma: BasePrismaClient,
  sqlDump: string,
  expectedTableCounts?: Record<string, number>,
): Promise<Omit<RestoreDrillVerificationResult, 'verified_checksum' | 'decrypted_bytes'>> {
  const startedAt = Date.now();
  const suffix = randomUUID().replace(/-/g, '').slice(0, 12);
  const schemaName = `restore_verify_${suffix}`;
  const scopedSql = scopeSqlDumpToSchema(sqlDump, schemaName);
  const statements = splitPostgresSqlStatements(scopedSql);

  await basePrisma.$executeRawUnsafe(`CREATE SCHEMA "${schemaName}"`);

  const restoredCounts: Record<string, number> = {};

  try {
    await basePrisma.$executeRawUnsafe(`SET search_path TO "${schemaName}", public`);
    for (const stmt of statements) {
      // Extension creation is global/public; skip redundant CREATE EXTENSION if pg_trgm is already installed
      if (/^CREATE\s+EXTENSION\s+IF\s+NOT\s+EXISTS\s+pg_trgm\b/i.test(stmt)) {
        continue;
      }
      await basePrisma.$executeRawUnsafe(stmt);
    }

    const coreTablesToVerify = [
      'companies',
      'users',
      'departments',
      'company_members',
      'currencies',
      'budgets',
      'payment_requests',
      'commitments',
      'payments',
      'audit_logs',
    ];

    for (const table of coreTablesToVerify) {
      const rows = await basePrisma.$queryRawUnsafe<Array<{ cnt: number | string }>>(
        `SELECT COUNT(*)::int AS cnt FROM "${schemaName}"."${table}"`,
      );
      const count = Number(rows[0]?.cnt ?? 0);
      restoredCounts[table] = count;

      if (expectedTableCounts && typeof expectedTableCounts[table] === 'number') {
        if (count !== expectedTableCounts[table]) {
          throw new AppError(
            'CONFLICT',
            `Restore verification mismatch on table ${table}: expected ${expectedTableCounts[table]}, got ${count}`,
          );
        }
      }
    }
  } finally {
    await basePrisma.$executeRawUnsafe('SET search_path TO public');
    await basePrisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
  }

  return {
    schema_name: schemaName,
    restored_tables: Object.keys(restoredCounts).length,
    table_counts: restoredCounts,
    elapsed_ms: Date.now() - startedAt,
    verified_at: new Date().toISOString(),
  };
}
