import { env } from '../config/env.js';

export interface TelegramSendResult {
  sent: boolean;
  reason?: string;
}

async function sendTelegramMessage(text: string): Promise<TelegramSendResult> {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    return { sent: false, reason: 'TELEGRAM_NOT_CONFIGURED' };
  }

  try {
    const response = await fetch(
      `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: env.TELEGRAM_CHAT_ID,
          text,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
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

  return sendTelegramMessage(text);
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
