import type { BasePrismaClient } from '../db/rls-client.js';
import { runWithTenantContext } from '../db/tenant-context.js';
import { syncCambodiaHolidays } from '../services/schedule.service.js';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export async function runCambodiaHolidaySyncForAllCompanies(
  basePrisma: BasePrismaClient,
  year = new Date().getUTCFullYear(),
): Promise<number> {
  const companies = await basePrisma.company.findMany({
    select: { id: true },
  });

  let syncedCompanies = 0;
  for (const company of companies) {
    const actor = await basePrisma.companyMember.findFirst({
      where: {
        company_id: company.id,
        is_active: true,
        role: { in: ['COMPANY_OWNER', 'DEVELOPER_ADMIN', 'DEPARTMENT_LEAD'] },
      },
      select: {
        user_id: true,
        role: true,
        department_id: true,
        approval_limit_base: true,
      },
    });

    if (!actor) {
      continue;
    }

    await runWithTenantContext(
      {
        companyId: company.id,
        userId: actor.user_id,
        sessionId: 'holiday-sync-worker',
        role: actor.role,
        departmentId: actor.department_id,
        approvalLimitBase: actor.approval_limit_base.toFixed(4),
        ipAddress: '127.0.0.1',
      },
      async () => {
        await syncCambodiaHolidays(basePrisma, { year });
        syncedCompanies += 1;
      },
    );
  }

  return syncedCompanies;
}

export function startHolidaySyncScheduler(basePrisma: BasePrismaClient): () => void {
  const timer = setInterval(() => {
    void runCambodiaHolidaySyncForAllCompanies(basePrisma).catch((err: unknown) => {
      console.error('[holiday-sync-worker] Holiday sync failed:', err);
    });
  }, ONE_DAY_MS);

  timer.unref();
  return () => clearInterval(timer);
}
