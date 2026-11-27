import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import { recordAuditLog } from './audit.service.js';
import type { CompanyDto } from './auth.service.js';

function serializeCompany(row: {
  id: string;
  name: string;
  legal_name: string;
  logo_url: string | null;
  accent_color: string;
  fiscal_year_start_month: number;
  created_at: Date;
  updated_at: Date;
}): CompanyDto {
  return {
    id: row.id,
    name: row.name,
    legal_name: row.legal_name,
    logo_url: row.logo_url,
    accent_color: row.accent_color,
    fiscal_year_start_month: row.fiscal_year_start_month,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export async function getCurrentCompany(basePrisma: BasePrismaClient): Promise<CompanyDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const company = await tx.company.findUnique({ where: { id: ctx.companyId } });
    if (!company) {
      throw new AppError('NOT_FOUND', 'Company not found');
    }
    return serializeCompany(company);
  });
}

export async function updateCurrentCompany(
  basePrisma: BasePrismaClient,
  input: {
    name?: string;
    legal_name?: string;
    logo_url?: string | null;
    accent_color?: string;
    fiscal_year_start_month?: number;
  },
): Promise<CompanyDto> {
  const ctx = requireTenantContext();
  if (ctx.role !== 'DEVELOPER_ADMIN' && ctx.role !== 'COMPANY_OWNER') {
    throw new AppError('FORBIDDEN', 'Only Company Owner or Developer Admin can update company settings');
  }

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.company.findUnique({ where: { id: ctx.companyId } });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Company not found');
    }

    const updated = await tx.company.update({
      where: { id: ctx.companyId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.legal_name !== undefined ? { legal_name: input.legal_name } : {}),
        ...(input.logo_url !== undefined ? { logo_url: input.logo_url } : {}),
        ...(input.accent_color !== undefined ? { accent_color: input.accent_color } : {}),
        ...(input.fiscal_year_start_month !== undefined
          ? { fiscal_year_start_month: input.fiscal_year_start_month }
          : {}),
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'Company',
      entityId: updated.id,
      action: 'company.update',
      beforeJson: {
        name: existing.name,
        legal_name: existing.legal_name,
        accent_color: existing.accent_color,
        fiscal_year_start_month: existing.fiscal_year_start_month,
      },
      afterJson: {
        name: updated.name,
        legal_name: updated.legal_name,
        accent_color: updated.accent_color,
        fiscal_year_start_month: updated.fiscal_year_start_month,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeCompany(updated);
  });
}
