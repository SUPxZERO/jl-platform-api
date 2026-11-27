import { randomBytes } from 'node:crypto';
import { env } from '../config/env.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import { recordAuditLog } from './audit.service.js';
import { approvePaymentRequestInTx, rejectPaymentRequestInTx } from './request.service.js';

export interface TelegramSendResult {
  sent: boolean;
  reason?: string;
}

export interface TelegramLinkStatusDto {
  linked: boolean;
  telegram_chat_id: string | null;
  telegram_username: string | null;
  verified_at: string | null;
  pending_token_expires_at: string | null;
}

export interface TelegramLinkTokenDto {
  link_token: string;
  expires_at: string;
  bot_username: string | null;
  deep_link: string | null;
  command: string;
}

export interface TelegramWebhookUpdate {
  update_id?: number;
  message?: {
    message_id?: number;
    text?: string;
    chat: { id: number | string; username?: string };
    from?: { id: number | string; username?: string };
  };
  callback_query?: {
    id: string;
    data?: string;
    from: { id: number | string; username?: string };
    message?: {
      message_id?: number;
      chat: { id: number | string };
    };
  };
}

export interface TelegramWebhookResult {
  ok: boolean;
  handled: string;
  action?: 'LINK' | 'APPROVE' | 'REJECT' | 'IGNORE';
  status?: string;
  request_id?: string;
  reason?: string;
}

async function sendTelegramMessage(
  text: string,
  options?: {
    chatId?: string;
    replyMarkup?: Record<string, unknown>;
  },
): Promise<TelegramSendResult> {
  const targetChatId = options?.chatId ?? env.TELEGRAM_CHAT_ID;
  if (!env.TELEGRAM_BOT_TOKEN || !targetChatId) {
    return { sent: false, reason: 'TELEGRAM_NOT_CONFIGURED' };
  }

  try {
    const response = await fetch(
      `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: targetChatId,
          text,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
          ...(options?.replyMarkup ? { reply_markup: options.replyMarkup } : {}),
        }),
        signal: AbortSignal.timeout(5000),
      },
    );

    if (!response.ok) {
      return { sent: false, reason: `HTTP_${response.status}` };
    }
    return { sent: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error';
    return { sent: false, reason: msg };
  }
}

async function answerTelegramCallbackQuery(callbackQueryId: string, text: string): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN) return;
  try {
    await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callback_query_id: callbackQueryId,
        text: text.slice(0, 180),
        show_alert: false,
      }),
      signal: AbortSignal.timeout(3500),
    });
  } catch {
    // Non-blocking notification helper
  }
}

export async function sendPendingApprovalAlert(params: {
  companyName: string;
  requestId: string;
  requestNo: string;
  title: string;
  totalAmount: string;
  currencyCode: string;
  departmentName: string;
  overBudget?: boolean;
}): Promise<TelegramSendResult> {
  const deepLink = `${env.WEB_APP_URL}/requests/${params.requestId}`;
  const warningLine = params.overBudget ? '\n⚠️ <b>Budget Overrun Flagged</b>' : '';
  const text = [
    `<b>[${params.companyName}] Pending Approval</b>`,
    `Request: <code>${params.requestNo}</code>`,
    `Title: ${params.title}`,
    `Dept: ${params.departmentName}`,
    `Amount: <b>${params.totalAmount} ${params.currencyCode}</b>${warningLine}`,
    `Review: ${deepLink}`,
  ].join('\n');

  return sendTelegramMessage(text, {
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '✅ Approve', callback_data: `approve:${params.requestId}` },
          { text: '❌ Reject', callback_data: `reject:${params.requestId}` },
        ],
        [{ text: '📱 Open Mobile Card', url: deepLink }],
      ],
    },
  });
}

export async function sendBudgetOverrunAlert(params: {
  companyName: string;
  requestId: string;
  requestNo: string;
  budgetLineName: string;
  requestedBase: string;
  availableBase: string;
  baseCurrencyCode: string;
  mode: 'SOFT_WARNING' | 'HARD_BLOCK';
}): Promise<TelegramSendResult> {
  const deepLink = `${env.WEB_APP_URL}/requests/${params.requestId}`;
  const text = [
    `⚠️ <b>[${params.companyName}] Budget Overrun (${params.mode})</b>`,
    `Request: <code>${params.requestNo}</code>`,
    `Line: ${params.budgetLineName}`,
    `Requested: ${params.requestedBase} ${params.baseCurrencyCode} | Available: ${params.availableBase} ${params.baseCurrencyCode}`,
    `Review: ${deepLink}`,
  ].join('\n');

  return sendTelegramMessage(text);
}

export async function sendOverdueInstallmentAlert(params: {
  companyName: string;
  commitmentNo: string;
  installmentTitle: string;
  dueDateIso: string;
  remainingAmount: string;
  currencyCode: string;
}): Promise<TelegramSendResult> {
  const text = [
    `⏰ <b>[${params.companyName}] Overdue Installment</b>`,
    `Commitment: <code>${params.commitmentNo}</code>`,
    `Milestone: ${params.installmentTitle}`,
    `Due: ${params.dueDateIso.slice(0, 10)}`,
    `Remaining: <b>${params.remainingAmount} ${params.currencyCode}</b>`,
  ].join('\n');

  return sendTelegramMessage(text);
}

export async function sendItRenewalAlert(params: {
  companyName: string;
  assetKind: 'SAAS' | 'DOMAIN' | 'SSL';
  assetName: string;
  expiryDateIso: string;
  daysRemaining: number;
  thresholdDays: number;
  cost?: string;
  currencyCode?: string;
}): Promise<TelegramSendResult> {
  const label =
    params.assetKind === 'SAAS'
      ? 'SaaS Subscription Renewal'
      : params.assetKind === 'DOMAIN'
        ? 'Domain Expiry'
        : 'SSL Certificate Expiry';
  const costLine =
    params.cost && params.currencyCode ? `\nCost: ${params.cost} ${params.currencyCode}` : '';
  const text = [
    `🔔 <b>[${params.companyName}] ${label} (${params.thresholdDays}-Day Alert)</b>`,
    `Asset: <b>${params.assetName}</b>`,
    `Expires: ${params.expiryDateIso.slice(0, 10)} (${params.daysRemaining} day(s) remaining)${costLine}`,
  ].join('\n');

  return sendTelegramMessage(text);
}

export async function getTelegramLinkStatus(
  basePrisma: BasePrismaClient,
): Promise<TelegramLinkStatusDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const link = await tx.telegramLink.findFirst({
      where: { company_id: ctx.companyId, user_id: ctx.userId },
    });

    return {
      linked: Boolean(link?.verified_at && link.telegram_chat_id),
      telegram_chat_id: link?.telegram_chat_id ?? null,
      telegram_username: link?.telegram_username ?? null,
      verified_at: link?.verified_at ? link.verified_at.toISOString() : null,
      pending_token_expires_at: link?.link_token_expires_at
        ? link.link_token_expires_at.toISOString()
        : null,
    };
  });
}

export async function generateTelegramLinkToken(
  basePrisma: BasePrismaClient,
): Promise<TelegramLinkTokenDto> {
  const ctx = requireTenantContext();
  const token = `tg_${randomBytes(16).toString('hex')}`;
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

  await runWithTenantDb(basePrisma, async (tx) => {
    await tx.telegramLink.upsert({
      where: {
        company_id_user_id: {
          company_id: ctx.companyId,
          user_id: ctx.userId,
        },
      },
      create: {
        company_id: ctx.companyId,
        user_id: ctx.userId,
        link_token: token,
        link_token_expires_at: expiresAt,
      },
      update: {
        link_token: token,
        link_token_expires_at: expiresAt,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'TelegramLink',
      entityId: ctx.userId,
      action: 'telegram_link.token_generate',
      afterJson: { expires_at: expiresAt.toISOString() },
      ipAddress: ctx.ipAddress,
    });
  });

  const botUsername = env.TELEGRAM_BOT_USERNAME?.replace(/^@/, '') ?? null;
  const deepLink = botUsername ? `https://t.me/${botUsername}?start=${token}` : null;

  return {
    link_token: token,
    expires_at: expiresAt.toISOString(),
    bot_username: botUsername,
    deep_link: deepLink,
    command: `/start ${token}`,
  };
}

export async function unlinkTelegramAccount(
  basePrisma: BasePrismaClient,
): Promise<{ unlinked: boolean }> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.telegramLink.findFirst({
      where: { company_id: ctx.companyId, user_id: ctx.userId },
    });

    if (!existing) {
      return { unlinked: false };
    }

    await tx.telegramLink.delete({ where: { id: existing.id } });
    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'TelegramLink',
      entityId: existing.id,
      action: 'telegram_link.unlink',
      beforeJson: {
        telegram_chat_id: existing.telegram_chat_id,
        telegram_username: existing.telegram_username,
      },
      ipAddress: ctx.ipAddress,
    });

    return { unlinked: true };
  });
}

interface TokenLookupRow {
  id: string;
  company_id: string;
  user_id: string;
  link_token_expires_at: Date | null;
  verified_at: Date | null;
}

interface VerifiedLinkRow {
  id: string;
  company_id: string;
  user_id: string;
}

const CALLBACK_PATTERN = /^(approve|reject):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?::(.*))?$/i;

export async function handleTelegramWebhook(
  basePrisma: BasePrismaClient,
  update: TelegramWebhookUpdate,
  secretHeader?: string | null,
  ipAddress?: string | null,
): Promise<TelegramWebhookResult> {
  if (env.TELEGRAM_WEBHOOK_SECRET && secretHeader !== env.TELEGRAM_WEBHOOK_SECRET) {
    throw new AppError('FORBIDDEN', 'Invalid Telegram webhook secret token');
  }

  // 1. Handle /start <link_token> verification message
  if (update.message?.text) {
    const text = update.message.text.trim();
    const startMatch = /^\/start(?:@\w+)?\s+(\S+)/i.exec(text);
    if (!startMatch) {
      return { ok: true, handled: 'ignored_message', action: 'IGNORE' };
    }

    const token = startMatch[1]!;
    const chatId = String(update.message.chat.id);
    const username = update.message.from?.username ?? update.message.chat.username ?? null;

    const rows = await basePrisma.$queryRaw<TokenLookupRow[]>`
      SELECT id, company_id, user_id, link_token_expires_at, verified_at
      FROM telegram_find_link_by_token(${token})
    `;
    const found = rows[0];
    if (!found) {
      await sendTelegramMessage('❌ Invalid or expired verification token.', { chatId });
      return { ok: false, handled: 'invalid_token', action: 'LINK', reason: 'Invalid link token' };
    }

    if (found.link_token_expires_at && found.link_token_expires_at.getTime() < Date.now()) {
      await sendTelegramMessage('❌ Verification token has expired. Please generate a new one.', {
        chatId,
      });
      return { ok: false, handled: 'expired_token', action: 'LINK', reason: 'Expired link token' };
    }

    const verifiedAt = new Date();
    await runWithTenantDb(
      basePrisma,
      async (tx) => {
        await tx.telegramLink.update({
          where: { id: found.id },
          data: {
            telegram_chat_id: chatId,
            telegram_username: username,
            verified_at: verifiedAt,
            link_token: null,
            link_token_expires_at: null,
          },
        });

        await recordAuditLog(tx, {
          companyId: found.company_id,
          actorUserId: found.user_id,
          entityType: 'TelegramLink',
          entityId: found.id,
          action: 'telegram_link.verify',
          afterJson: {
            telegram_chat_id: chatId,
            telegram_username: username,
            verified_at: verifiedAt.toISOString(),
          },
          ipAddress: ipAddress ?? null,
        });
      },
      found.company_id,
    );

    await sendTelegramMessage(
      '✅ Your JL Platform account is now linked to this Telegram chat.',
      { chatId },
    );

    return {
      ok: true,
      handled: 'linked',
      action: 'LINK',
      status: 'VERIFIED',
    };
  }

  // 2. Handle inline Approve / Reject callback queries
  if (update.callback_query) {
    const cb = update.callback_query;
    const rawData = cb.data?.trim() ?? '';
    const match = CALLBACK_PATTERN.exec(rawData);
    if (!match) {
      await answerTelegramCallbackQuery(cb.id, 'Unsupported action.');
      return { ok: false, handled: 'invalid_callback_data', action: 'IGNORE', reason: 'Malformed callback data' };
    }

    const verb = match[1]!.toLowerCase() as 'approve' | 'reject';
    const requestId = match[2]!;
    const note = match[3]?.trim() || (verb === 'approve' ? 'Approved via Telegram' : 'Rejected via Telegram');
    const chatId = String(cb.message?.chat.id ?? cb.from.id);
    const actionType = verb === 'approve' ? 'APPROVE' : 'REJECT';

    const linkedProfiles = await basePrisma.$queryRaw<VerifiedLinkRow[]>`
      SELECT id, company_id, user_id
      FROM telegram_find_verified_links_by_chat_id(${chatId})
    `;

    if (linkedProfiles.length === 0) {
      await answerTelegramCallbackQuery(cb.id, 'Account not linked. Please link in JL Platform first.');
      return {
        ok: false,
        handled: 'unlinked_telegram_chat',
        action: actionType,
        status: 'DENIED',
        request_id: requestId,
        reason: 'Telegram chat is not linked to any verified user',
      };
    }

    // Find which linked company owns this requestId
    let targetProfile: VerifiedLinkRow | null = null;
    for (const profile of linkedProfiles) {
      const exists = await runWithTenantDb(
        basePrisma,
        async (tx) =>
          tx.paymentRequest.findFirst({
            where: { id: requestId, company_id: profile.company_id },
            select: { id: true },
          }),
        profile.company_id,
      );
      if (exists) {
        targetProfile = profile;
        break;
      }
    }

    if (!targetProfile) {
      await answerTelegramCallbackQuery(cb.id, 'Payment request not found in your linked company.');
      return {
        ok: false,
        handled: 'request_not_found',
        action: actionType,
        status: 'DENIED',
        request_id: requestId,
        reason: 'Payment request not found for linked company',
      };
    }

    try {
      const updated = await runWithTenantDb(
        basePrisma,
        async (tx) => {
          const member = await tx.companyMember.findFirst({
            where: {
              company_id: targetProfile.company_id,
              user_id: targetProfile.user_id,
              is_active: true,
            },
          });
          if (!member) {
            throw new AppError('FORBIDDEN', 'Active company membership is required');
          }

          if (verb === 'approve') {
            return approvePaymentRequestInTx(
              tx,
              {
                companyId: targetProfile.company_id,
                userId: targetProfile.user_id,
                ipAddress: ipAddress ?? null,
                source: 'telegram_callback',
                extraAudit: { telegram_chat_id: chatId },
              },
              requestId,
              { note },
            );
          }

          return rejectPaymentRequestInTx(
            tx,
            {
              companyId: targetProfile.company_id,
              userId: targetProfile.user_id,
              role: member.role,
              ipAddress: ipAddress ?? null,
              source: 'telegram_callback',
              extraAudit: { telegram_chat_id: chatId },
            },
            requestId,
            { note },
          );
        },
        targetProfile.company_id,
      );

      await answerTelegramCallbackQuery(
        cb.id,
        `${updated.request_no}: ${updated.status}`,
      );

      return {
        ok: true,
        handled: verb === 'approve' ? 'approved' : 'rejected',
        action: actionType,
        status: updated.status,
        request_id: updated.id,
      };
    } catch (err) {
      const reason = err instanceof AppError ? err.message : 'Unable to process decision';
      await runWithTenantDb(
        basePrisma,
        async (tx) => {
          await recordAuditLog(tx, {
            companyId: targetProfile.company_id,
            actorUserId: targetProfile.user_id,
            entityType: 'PaymentRequest',
            entityId: requestId,
            action: `payment_request.telegram_${verb}_denied`,
            afterJson: {
              telegram_chat_id: chatId,
              reason,
            },
            ipAddress: ipAddress ?? null,
          });
        },
        targetProfile.company_id,
      );

      await answerTelegramCallbackQuery(cb.id, reason);
      return {
        ok: false,
        handled: 'denied',
        action: actionType,
        status: 'DENIED',
        request_id: requestId,
        reason,
      };
    }
  }

  return { ok: true, handled: 'ignored', action: 'IGNORE' };
}
