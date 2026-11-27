import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext, runWithTenantContext } from '../db/tenant-context.js';
import { recordAuditLog } from '../services/audit.service.js';
import { serializeNotification, type InAppNotificationDto } from '../services/it.service.js';
import { sendItRenewalAlert } from '../services/telegram.service.js';

export const RENEWAL_ALERT_THRESHOLDS = [30, 14, 7, 1] as const;

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

function toUtcMidnightMs(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

export function resolveRenewalThreshold(daysRemaining: number): number | null {
  if (daysRemaining < 0 || daysRemaining > 30) {
    return null;
  }
  if (daysRemaining <= 1) return 1;
  if (daysRemaining <= 7) return 7;
  if (daysRemaining <= 14) return 14;
  return 30;
}

function severityForThreshold(threshold: number): 'INFO' | 'WARNING' | 'CRITICAL' {
  if (threshold <= 1) return 'CRITICAL';
  if (threshold <= 7) return 'WARNING';
  return 'INFO';
}

export interface RenewalCheckResult {
  reference_date: string;
  checked_subscriptions: number;
  checked_domains: number;
  dispatched_count: number;
  skipped_duplicates: number;
  telegram_sent_count: number;
  alerts: InAppNotificationDto[];
}

export async function runItRenewalAlertCheck(
  basePrisma: BasePrismaClient,
  input?: { reference_date?: string },
): Promise<RenewalCheckResult> {
  const ctx = requireTenantContext();
  const refDate = input?.reference_date ? new Date(input.reference_date) : new Date();
  const refMidMs = toUtcMidnightMs(refDate);
  const maxDate = new Date(refMidMs + 31 * ONE_DAY_MS);
  const minDate = new Date(refMidMs);

  return runWithTenantDb(basePrisma, async (tx) => {
    const [company, subscriptions, domains] = await Promise.all([
      tx.company.findUnique({
        where: { id: ctx.companyId },
        select: { name: true },
      }),
      tx.saasSubscription.findMany({
        where: {
          company_id: ctx.companyId,
          status: 'ACTIVE',
          renewal_date: { gte: minDate, lte: maxDate },
        },
      }),
      tx.domainSslAsset.findMany({
        where: {
          company_id: ctx.companyId,
          status: { in: ['ACTIVE', 'EXPIRING_SOON'] },
          OR: [
            { domain_expiry_date: { gte: minDate, lte: maxDate } },
            { ssl_expiry_date: { gte: minDate, lte: maxDate } },
          ],
        },
      }),
    ]);

    const companyName = company?.name ?? 'SEPAKAM JL';

    interface CandidateAlert {
      assetKind: 'SAAS' | 'DOMAIN' | 'SSL';
      entityType: string;
      entityId: string;
      assetName: string;
      expiryDate: Date;
      daysRemaining: number;
      thresholdDays: number;
      dedupeKey: string;
      cost?: string;
      currencyCode?: string;
    }

    const candidates: CandidateAlert[] = [];

    for (const sub of subscriptions) {
      const daysRemaining = Math.round((toUtcMidnightMs(sub.renewal_date) - refMidMs) / ONE_DAY_MS);
      const threshold = resolveRenewalThreshold(daysRemaining);
      if (threshold === null) continue;
      const ymd = sub.renewal_date.toISOString().slice(0, 10);
      candidates.push({
        assetKind: 'SAAS',
        entityType: 'SaasSubscription',
        entityId: sub.id,
        assetName: `${sub.name} (${sub.vendor})`,
        expiryDate: sub.renewal_date,
        daysRemaining,
        thresholdDays: threshold,
        dedupeKey: `saas:${sub.id}:${threshold}d:${ymd}`,
        cost: sub.cost.toFixed(4),
        currencyCode: sub.currency_code,
      });
    }

    for (const dom of domains) {
      const domDays = Math.round((toUtcMidnightMs(dom.domain_expiry_date) - refMidMs) / ONE_DAY_MS);
      const domThreshold = resolveRenewalThreshold(domDays);
      if (domThreshold !== null) {
        const ymd = dom.domain_expiry_date.toISOString().slice(0, 10);
        candidates.push({
          assetKind: 'DOMAIN',
          entityType: 'DomainSslAsset',
          entityId: dom.id,
          assetName: dom.domain_name,
          expiryDate: dom.domain_expiry_date,
          daysRemaining: domDays,
          thresholdDays: domThreshold,
          dedupeKey: `domain:${dom.id}:${domThreshold}d:${ymd}`,
          cost: dom.cost.toFixed(4),
          currencyCode: dom.currency_code,
        });
      }

      if (dom.ssl_expiry_date) {
        const sslDays = Math.round((toUtcMidnightMs(dom.ssl_expiry_date) - refMidMs) / ONE_DAY_MS);
        const sslThreshold = resolveRenewalThreshold(sslDays);
        if (sslThreshold !== null) {
          const ymd = dom.ssl_expiry_date.toISOString().slice(0, 10);
          candidates.push({
            assetKind: 'SSL',
            entityType: 'DomainSslAsset',
            entityId: dom.id,
            assetName: `${dom.domain_name} (SSL)`,
            expiryDate: dom.ssl_expiry_date,
            daysRemaining: sslDays,
            thresholdDays: sslThreshold,
            dedupeKey: `ssl:${dom.id}:${sslThreshold}d:${ymd}`,
          });
        }
      }
    }

    const existingAlerts =
      candidates.length > 0
        ? await tx.inAppNotification.findMany({
            where: {
              company_id: ctx.companyId,
              dedupe_key: { in: candidates.map((c) => c.dedupeKey) },
            },
            select: { dedupe_key: true },
          })
        : [];
    const seenKeys = new Set(existingAlerts.map((a) => a.dedupe_key));

    const alerts: InAppNotificationDto[] = [];
    let skippedDuplicates = 0;
    let telegramSentCount = 0;

    for (const c of candidates) {
      if (seenKeys.has(c.dedupeKey)) {
        skippedDuplicates += 1;
        continue;
      }

      const tg = await sendItRenewalAlert({
        companyName,
        assetKind: c.assetKind,
        assetName: c.assetName,
        expiryDateIso: c.expiryDate.toISOString(),
        daysRemaining: c.daysRemaining,
        thresholdDays: c.thresholdDays,
        cost: c.cost,
        currencyCode: c.currencyCode,
      });

      if (tg.sent) {
        telegramSentCount += 1;
      }

      const label =
        c.assetKind === 'SAAS'
          ? 'SaaS Renewal'
          : c.assetKind === 'DOMAIN'
            ? 'Domain Expiry'
            : 'SSL Certificate Expiry';

      const created = await tx.inAppNotification.create({
        data: {
          company_id: ctx.companyId,
          category: 'IT_RENEWAL_ALERT',
          entity_type: c.entityType,
          entity_id: c.entityId,
          alert_threshold_days: c.thresholdDays,
          dedupe_key: c.dedupeKey,
          title: `${label} in ${c.daysRemaining} day(s): ${c.assetName}`,
          message: `${c.assetName} expires on ${c.expiryDate.toISOString().slice(0, 10)} (${c.thresholdDays}-day alert window).`,
          severity: severityForThreshold(c.thresholdDays),
          deep_link: '/it',
          is_read: false,
          telegram_sent: tg.sent,
        },
      });

      seenKeys.add(c.dedupeKey);
      alerts.push(serializeNotification(created));
    }

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'ItRenewalAlertCheck',
      entityId: ctx.companyId,
      action: 'it.check_renewals',
      afterJson: {
        reference_date: refDate.toISOString().slice(0, 10),
        checked_subscriptions: subscriptions.length,
        checked_domains: domains.length,
        dispatched_count: alerts.length,
        skipped_duplicates: skippedDuplicates,
        telegram_sent_count: telegramSentCount,
      },
      ipAddress: ctx.ipAddress,
    });

    return {
      reference_date: refDate.toISOString().slice(0, 10),
      checked_subscriptions: subscriptions.length,
      checked_domains: domains.length,
      dispatched_count: alerts.length,
      skipped_duplicates: skippedDuplicates,
      telegram_sent_count: telegramSentCount,
      alerts,
    };
  });
}

export async function runItRenewalAlertsForAllCompanies(
  basePrisma: BasePrismaClient,
  referenceDate?: string,
): Promise<number> {
  const companies = await basePrisma.company.findMany({ select: { id: true } });
  let totalDispatched = 0;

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
    if (!actor) continue;

    await runWithTenantContext(
      {
        companyId: company.id,
        userId: actor.user_id,
        sessionId: 'it-renewal-alert-worker',
        role: actor.role,
        departmentId: actor.department_id,
        approvalLimitBase: actor.approval_limit_base.toFixed(4),
        ipAddress: '127.0.0.1',
      },
      async () => {
        const res = await runItRenewalAlertCheck(basePrisma, { reference_date: referenceDate });
        totalDispatched += res.dispatched_count;
      },
    );
  }

  return totalDispatched;
}

export function startItRenewalAlertScheduler(basePrisma: BasePrismaClient): () => void {
  const timer = setInterval(() => {
    void runItRenewalAlertsForAllCompanies(basePrisma).catch((err: unknown) => {
      console.error('[it-renewal-alerts] Check failed:', err);
    });
  }, ONE_DAY_MS);

  timer.unref();
  return () => clearInterval(timer);
}
