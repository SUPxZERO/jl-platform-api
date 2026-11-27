import type { BasePrismaClient } from '../db/rls-client.js';
import { runWithTenantContext } from '../db/tenant-context.js';
import { syncFxRates } from '../services/currency.service.js';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export async function runDailyFxSyncForAllCompanies(
  basePrisma: BasePrismaClient,
): Promise<number> {
  const companies = await basePrisma.company.findMany({
    select: { id: true },
  });

  let syncedCount = 0;
  for (const company of companies) {
    const owner = await basePrisma.companyMember.findFirst({
      where: {
        company_id: company.id,
        is_active: true,
        role: { in: ['COMPANY_OWNER', 'DEVELOPER_ADMIN', 'FINANCE_OFFICER'] },
      },
      select: {
        user_id: true,
        role: true,
        department_id: true,
        approval_limit_base: true,
      },
    });

    if (!owner) {
      continue;
    }

    await runWithTenantContext(
      {
        companyId: company.id,
        userId: owner.user_id,
        sessionId: 'fx-cron-worker',
        role: owner.role,
        departmentId: owner.department_id,
        approvalLimitBase: owner.approval_limit_base.toFixed(4),
        ipAddress: '127.0.0.1',
      },
      async () => {
        await syncFxRates(basePrisma, {
          note: 'Daily scheduled FX reference sync',
          actorUserId: owner.user_id,
        });
        syncedCount += 1;
      },
    );
  }

  return syncedCount;
}

export function startFxSyncScheduler(basePrisma: BasePrismaClient): () => void {
  const timer = setInterval(() => {
    void runDailyFxSyncForAllCompanies(basePrisma).catch((err: unknown) => {
      console.error('[fx-sync-worker] Daily FX sync failed:', err);
    });
  }, ONE_DAY_MS);

  timer.unref();
  return () => clearInterval(timer);
}
