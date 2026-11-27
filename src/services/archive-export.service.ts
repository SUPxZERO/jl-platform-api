import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import { recordAuditLog } from './audit.service.js';
import { computeSha256Hex } from './backup-crypto.service.js';
import { getObjectBuffer, putObjectBuffer } from './storage.service.js';

export interface ArchiveBackupRunDto {
  id: string;
  company_id: string | null;
  kind: 'FULL_DB_AES256' | 'COMPANY_ARCHIVE';
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'VERIFIED';
  r2_key: string | null;
  mirror_status: Record<string, string>;
  sha256_checksum: string | null;
  size_bytes: number;
  triggered_by_user_id: string | null;
  error_message: string | null;
  metadata_json: Record<string, unknown>;
  created_at: string;
  completed_at: string | null;
  restored_verified_at: string | null;
}

export function serializeBackupRun(row: {
  id: string;
  company_id: string | null;
  kind: 'FULL_DB_AES256' | 'COMPANY_ARCHIVE';
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'VERIFIED';
  r2_key: string | null;
  mirror_status: unknown;
  sha256_checksum: string | null;
  size_bytes: number;
  triggered_by_user_id: string | null;
  error_message: string | null;
  metadata_json: unknown;
  created_at: Date;
  completed_at: Date | null;
  restored_verified_at: Date | null;
}): ArchiveBackupRunDto {
  const mirrorRaw =
    typeof row.mirror_status === 'object' && row.mirror_status !== null
      ? (row.mirror_status as Record<string, unknown>)
      : {};
  const mirrorStatus: Record<string, string> = {};
  for (const [k, v] of Object.entries(mirrorRaw)) {
    mirrorStatus[k] = typeof v === 'string' ? v : String(v);
  }

  const metadataJson =
    typeof row.metadata_json === 'object' && row.metadata_json !== null
      ? (row.metadata_json as Record<string, unknown>)
      : {};

  return {
    id: row.id,
    company_id: row.company_id,
    kind: row.kind,
    status: row.status,
    r2_key: row.r2_key,
    mirror_status: mirrorStatus,
    sha256_checksum: row.sha256_checksum,
    size_bytes: row.size_bytes,
    triggered_by_user_id: row.triggered_by_user_id,
    error_message: row.error_message,
    metadata_json: metadataJson,
    created_at: row.created_at.toISOString(),
    completed_at: row.completed_at ? row.completed_at.toISOString() : null,
    restored_verified_at: row.restored_verified_at ? row.restored_verified_at.toISOString() : null,
  };
}

function serializePlainValue(val: unknown): unknown {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'bigint') return val.toString();
  if (Array.isArray(val)) return val.map(serializePlainValue);
  if (typeof val === 'object') {
    if ('toFixed' in val && typeof (val as { toFixed?: unknown }).toFixed === 'function') {
      return (val as { toString: () => string }).toString();
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = serializePlainValue(v);
    }
    return out;
  }
  return val;
}

function addTableWorksheet(
  workbook: ExcelJS.Workbook,
  sheetName: string,
  rows: Array<Record<string, unknown>>,
): void {
  const safeTitle = sheetName.slice(0, 31);
  const sheet = workbook.addWorksheet(safeTitle);
  if (rows.length === 0) {
    sheet.columns = [{ header: 'info', key: 'info', width: 28 }];
    sheet.addRow({ info: 'No records' });
    return;
  }

  const firstRow = rows[0] ?? {};
  const keys = Object.keys(firstRow);
  sheet.columns = keys.map((key) => ({
    header: key,
    key,
    width: Math.min(36, Math.max(14, key.length + 4)),
  }));

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF1E293B' },
  };

  for (const row of rows) {
    const flat: Record<string, string | number | boolean | null> = {};
    for (const key of keys) {
      const val = serializePlainValue(row[key]);
      if (val === null || val === undefined) {
        flat[key] = '';
      } else if (typeof val === 'object') {
        flat[key] = JSON.stringify(val);
      } else if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
        flat[key] = val;
      } else {
        flat[key] = JSON.stringify(val);
      }
    }
    sheet.addRow(flat);
  }
}

export async function createCompanyArchiveExport(
  basePrisma: BasePrismaClient,
): Promise<{ backupRun: ArchiveBackupRunDto; download_url: string }> {
  const ctx = requireTenantContext();
  const cid = ctx.companyId;

  const snapshot = await runWithTenantDb(basePrisma, async (tx) => {
    const [
      company,
      departments,
      members,
      currencies,
      exchangeRateHistory,
      customFieldDefinitions,
      budgets,
      budgetLines,
      planItems,
      budgetTransfers,
      requestTypes,
      payees,
      paymentRequests,
      approvalSteps,
      commitments,
      installments,
      payments,
      documentAttachments,
      employees,
      payrollBatches,
      payrollLines,
      expenseClaims,
      cashAdvances,
      leaveRequests,
      holidays,
      saasSubscriptions,
      domainSslAssets,
      hardwareAssets,
      itTicketRequests,
      inAppNotifications,
      projects,
      projectPhases,
      projectActivities,
      riskItems,
      approvalRules,
      numberingSequences,
      rolePolicies,
      telegramLinks,
      importJobs,
      bankStatementBatches,
      bankStatementLines,
      changeOrders,
      savedFilterPresets,
      auditLogs,
    ] = await Promise.all([
      tx.company.findUnique({ where: { id: cid } }),
      tx.department.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.companyMember.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.currency.findMany({ where: { company_id: cid }, orderBy: { code: 'asc' } }),
      tx.exchangeRateHistory.findMany({ where: { company_id: cid }, orderBy: { effective_at: 'desc' } }),
      tx.customFieldDefinition.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.budget.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.budgetLine.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.planItem.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.budgetTransfer.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.requestType.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.payee.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.paymentRequest.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.approvalStep.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.commitment.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.installment.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.payment.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.documentAttachment.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.employee.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.payrollBatch.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.payrollLine.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.expenseClaim.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.cashAdvance.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.leaveRequest.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.holiday.findMany({ where: { company_id: cid }, orderBy: { date: 'asc' } }),
      tx.saasSubscription.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.domainSslAsset.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.hardwareAsset.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.itTicketRequest.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.inAppNotification.findMany({ where: { company_id: cid }, orderBy: { created_at: 'desc' } }),
      tx.project.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.projectPhase.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.projectActivity.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.riskItem.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.approvalRule.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.numberingSequence.findMany({ where: { company_id: cid }, orderBy: { entity_type: 'asc' } }),
      tx.rolePolicy.findMany({ where: { company_id: cid }, orderBy: { role: 'asc' } }),
      tx.telegramLink.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.importJob.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.bankStatementBatch.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.bankStatementLine.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.changeOrder.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.savedFilterPreset.findMany({ where: { company_id: cid }, orderBy: { created_at: 'asc' } }),
      tx.auditLog.findMany({ where: { company_id: cid }, orderBy: { created_at: 'desc' } }),
    ]);

    if (!company) {
      throw new AppError('NOT_FOUND', 'Active company not found');
    }

    return {
      company,
      tables: {
        departments,
        company_members: members,
        currencies,
        exchange_rate_history: exchangeRateHistory,
        custom_field_definitions: customFieldDefinitions,
        budgets,
        budget_lines: budgetLines,
        plan_items: planItems,
        budget_transfers: budgetTransfers,
        request_types: requestTypes,
        payees,
        payment_requests: paymentRequests,
        approval_steps: approvalSteps,
        commitments,
        installments,
        payments,
        document_attachments: documentAttachments,
        employees,
        payroll_batches: payrollBatches,
        payroll_lines: payrollLines,
        expense_claims: expenseClaims,
        cash_advances: cashAdvances,
        leave_requests: leaveRequests,
        holidays,
        saas_subscriptions: saasSubscriptions,
        domain_ssl_assets: domainSslAssets,
        hardware_assets: hardwareAssets,
        it_ticket_requests: itTicketRequests,
        in_app_notifications: inAppNotifications,
        projects,
        project_phases: projectPhases,
        project_activities: projectActivities,
        risk_items: riskItems,
        approval_rules: approvalRules,
        numbering_sequences: numberingSequences,
        role_policies: rolePolicies,
        telegram_links: telegramLinks,
        import_jobs: importJobs,
        bank_statement_batches: bankStatementBatches,
        bank_statement_lines: bankStatementLines,
        change_orders: changeOrders,
        saved_filter_presets: savedFilterPresets,
        audit_logs: auditLogs,
      },
    };
  });

  // Build multi-sheet Excel workbook strictly scoped to active company
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SEPAKAM JL Platform API';
  workbook.created = new Date();

  addTableWorksheet(workbook, 'Company', [snapshot.company]);
  const sheetEntries: Array<[string, unknown[]]> = [
    ['Departments', snapshot.tables.departments],
    ['Members', snapshot.tables.company_members],
    ['Currencies', snapshot.tables.currencies],
    ['Budgets', snapshot.tables.budgets],
    ['BudgetLines', snapshot.tables.budget_lines],
    ['PlanItems', snapshot.tables.plan_items],
    ['Payees', snapshot.tables.payees],
    ['PaymentRequests', snapshot.tables.payment_requests],
    ['Commitments', snapshot.tables.commitments],
    ['Installments', snapshot.tables.installments],
    ['Payments', snapshot.tables.payments],
    ['Attachments', snapshot.tables.document_attachments],
    ['Employees', snapshot.tables.employees],
    ['PayrollBatches', snapshot.tables.payroll_batches],
    ['PayrollLines', snapshot.tables.payroll_lines],
    ['ExpenseClaims', snapshot.tables.expense_claims],
    ['CashAdvances', snapshot.tables.cash_advances],
    ['LeaveRequests', snapshot.tables.leave_requests],
    ['IT_SaaS', snapshot.tables.saas_subscriptions],
    ['IT_Domains', snapshot.tables.domain_ssl_assets],
    ['IT_Hardware', snapshot.tables.hardware_assets],
    ['IT_Tickets', snapshot.tables.it_ticket_requests],
    ['Projects', snapshot.tables.projects],
    ['BankBatches', snapshot.tables.bank_statement_batches],
    ['BankLines', snapshot.tables.bank_statement_lines],
    ['ChangeOrders', snapshot.tables.change_orders],
    ['AuditLogs', snapshot.tables.audit_logs],
  ];

  for (const [name, rows] of sheetEntries) {
    addTableWorksheet(workbook, name, rows as Array<Record<string, unknown>>);
  }

  const xlsxBuffer = Buffer.from(await workbook.xlsx.writeBuffer());

  // Build structured JSON export
  const recordCounts: Record<string, number> = {};
  const serializedTables: Record<string, unknown> = {};
  for (const [tableName, rows] of Object.entries(snapshot.tables)) {
    recordCounts[tableName] = rows.length;
    serializedTables[tableName] = serializePlainValue(rows);
  }

  const exportedAt = new Date().toISOString();
  const structuredJson = {
    schema_version: '1.0',
    exported_at: exportedAt,
    company_id: cid,
    company: serializePlainValue(snapshot.company),
    record_counts: recordCounts,
    tables: serializedTables,
  };

  // Package .xlsx + .json + R2 attachment manifest & available files into .zip
  const zip = new JSZip();
  zip.file('company-archive.xlsx', xlsxBuffer);
  zip.file('company-archive.json', JSON.stringify(structuredJson, null, 2));

  const attachmentsFolder = zip.folder('attachments');
  const attachmentManifest: Array<{
    id: string;
    entity_type: string;
    entity_id: string;
    doc_type: string;
    file_name: string;
    mime_type: string;
    size_bytes: number;
    storage_key: string;
    status: string;
    included_in_zip: boolean;
  }> = [];

  for (const att of snapshot.tables.document_attachments) {
    if (att.status === 'DELETED') continue;
    let includedInZip = false;
    if (att.storage_key) {
      const content = await getObjectBuffer(att.storage_key);
      if (content && attachmentsFolder) {
        const safeArchivePath = `${att.id}-${att.file_name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
        attachmentsFolder.file(safeArchivePath, content);
        includedInZip = true;
      }
    }
    attachmentManifest.push({
      id: att.id,
      entity_type: att.entity_type,
      entity_id: att.entity_id,
      doc_type: att.doc_type,
      file_name: att.file_name,
      mime_type: att.mime_type,
      size_bytes: att.size_bytes,
      storage_key: att.storage_key,
      status: att.status,
      included_in_zip: includedInZip,
    });
  }

  if (attachmentsFolder) {
    attachmentsFolder.file('manifest.json', JSON.stringify(attachmentManifest, null, 2));
  }

  const zipBuffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  const sha256Checksum = computeSha256Hex(zipBuffer);
  const backupId = randomUUID();
  const timestampSlug = exportedAt.replace(/[:.]/g, '-');
  const r2Key = `archives/${cid}/${timestampSlug}-${backupId}.zip`;

  const stored = await putObjectBuffer(r2Key, zipBuffer, 'application/zip');
  const completedAt = new Date();

  const backupRun = await runWithTenantDb(basePrisma, async (tx) => {
    const created = await tx.backupRun.create({
      data: {
        id: backupId,
        company_id: cid,
        kind: 'COMPANY_ARCHIVE',
        status: 'COMPLETED',
        r2_key: r2Key,
        mirror_status: {
          R2: stored.storageProvider === 'R2' ? 'UPLOADED' : 'LOCAL_FALLBACK',
          GOOGLE_DRIVE: 'NOT_APPLICABLE',
          TELEGRAM: 'NOT_APPLICABLE',
        },
        sha256_checksum: sha256Checksum,
        size_bytes: zipBuffer.length,
        triggered_by_user_id: ctx.userId,
        metadata_json: {
          format: 'zip',
          contains: ['company-archive.xlsx', 'company-archive.json', 'attachments/manifest.json'],
          record_counts: recordCounts,
          attachment_count: attachmentManifest.length,
          storage_provider: stored.storageProvider,
        },
        completed_at: completedAt,
      },
    });

    await recordAuditLog(tx, {
      companyId: cid,
      actorUserId: ctx.userId,
      entityType: 'BackupRun',
      entityId: created.id,
      action: 'security.archive_export',
      afterJson: {
        kind: created.kind,
        r2_key: created.r2_key,
        size_bytes: created.size_bytes,
        sha256_checksum: created.sha256_checksum,
        record_counts: recordCounts,
      },
      ipAddress: ctx.ipAddress,
    });

    return created;
  });

  return {
    backupRun: serializeBackupRun(backupRun),
    download_url: `/api/v1/security/archive-export/${backupRun.id}/download`,
  };
}

export async function downloadCompanyArchiveExport(
  basePrisma: BasePrismaClient,
  backupId: string,
): Promise<{
  buffer: Buffer;
  filename: string;
  sha256Checksum: string | null;
}> {
  const ctx = requireTenantContext();
  const row = await runWithTenantDb(basePrisma, async (tx) => {
    return tx.backupRun.findFirst({
      where: {
        id: backupId,
        company_id: ctx.companyId,
        kind: 'COMPANY_ARCHIVE',
      },
    });
  });

  if (!row || !row.r2_key) {
    throw new AppError('NOT_FOUND', 'Company archive export not found');
  }

  const buffer = await getObjectBuffer(row.r2_key);
  if (!buffer) {
    throw new AppError('NOT_FOUND', 'Company archive file is missing from storage');
  }

  return {
    buffer,
    filename: `jl-company-archive-${row.company_id ?? ctx.companyId}-${row.id.slice(0, 8)}.zip`,
    sha256Checksum: row.sha256_checksum,
  };
}
