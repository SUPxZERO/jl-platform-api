import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fontkit from 'fontkit';
import { PDFDocument, rgb } from 'pdf-lib';
import QRCode from 'qrcode';
import { env } from '../config/env.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import { formatMoney, formatRate } from '../lib/money.js';
import { requireHrSalaryAccess } from './hr-employee.service.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FONTS_DIR = resolve(__dirname, '../../assets/fonts');

interface CachedFonts {
  interRegular: Uint8Array;
  interBold: Uint8Array;
  khmerRegular: Uint8Array;
  khmerBold: Uint8Array;
}

let cachedFonts: CachedFonts | null = null;

async function loadFonts(): Promise<CachedFonts> {
  if (cachedFonts) {
    return cachedFonts;
  }
  const [interRegular, interBold, khmerRegular, khmerBold] = await Promise.all([
    readFile(resolve(FONTS_DIR, 'Inter-Regular.ttf')),
    readFile(resolve(FONTS_DIR, 'Inter-Bold.ttf')),
    readFile(resolve(FONTS_DIR, 'NotoSansKhmer-Regular.ttf')),
    readFile(resolve(FONTS_DIR, 'NotoSansKhmer-Bold.ttf')),
  ]);
  cachedFonts = {
    interRegular: new Uint8Array(interRegular),
    interBold: new Uint8Array(interBold),
    khmerRegular: new Uint8Array(khmerRegular),
    khmerBold: new Uint8Array(khmerBold),
  };
  return cachedFonts;
}

export interface KhmerPdfPreviewInput {
  companyName: string;
  companyLegalName: string;
  accentColor?: string;
  departmentName?: string;
  voucherNumber?: string;
  payeeName?: string;
  description?: string;
  currencyCode?: string;
  amount?: string;
}

function parseHexColor(hex: string | undefined): { r: number; g: number; b: number } {
  const clean = (hex ?? '#B3202F').replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    return { r: 0.702, g: 0.125, b: 0.184 };
  }
  return {
    r: Number.parseInt(clean.slice(0, 2), 16) / 255,
    g: Number.parseInt(clean.slice(2, 4), 16) / 255,
    b: Number.parseInt(clean.slice(4, 6), 16) / 255,
  };
}

export async function generateKhmerVoucherPreviewPdf(
  input: KhmerPdfPreviewInput,
): Promise<Uint8Array> {
  const fonts = await loadFonts();
  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);

  const interRegular = await pdfDoc.embedFont(fonts.interRegular, { subset: false });
  const interBold = await pdfDoc.embedFont(fonts.interBold, { subset: false });
  const khmerRegular = await pdfDoc.embedFont(fonts.khmerRegular, { subset: false });
  const khmerBold = await pdfDoc.embedFont(fonts.khmerBold, { subset: false });

  const page = pdfDoc.addPage([595.28, 841.89]); // A4
  const { width, height } = page.getSize();
  const accent = parseHexColor(input.accentColor);
  const slate = rgb(0.118, 0.161, 0.231);
  const gold = rgb(0.788, 0.604, 0.18);
  const muted = rgb(0.392, 0.455, 0.545);
  const border = rgb(0.886, 0.91, 0.941);

  page.drawRectangle({
    x: 0,
    y: height - 110,
    width,
    height: 110,
    color: slate,
  });
  page.drawRectangle({
    x: 0,
    y: height - 114,
    width,
    height: 4,
    color: rgb(accent.r, accent.g, accent.b),
  });
  page.drawRectangle({
    x: 40,
    y: height - 34,
    width: 48,
    height: 3,
    color: gold,
  });

  page.drawText(input.companyName, {
    x: 40,
    y: height - 62,
    size: 20,
    font: khmerBold,
    color: rgb(1, 1, 1),
  });
  page.drawText(input.companyLegalName, {
    x: 40,
    y: height - 88,
    size: 10,
    font: interBold,
    color: rgb(0.88, 0.91, 0.95),
  });

  page.drawText('ប័ណ្ណទូទាត់ប្រាក់ / PAYMENT VOUCHER (PREVIEW)', {
    x: 40,
    y: height - 154,
    size: 14,
    font: khmerBold,
    color: slate,
  });

  page.drawRectangle({
    x: 40,
    y: height - 330,
    width: width - 80,
    height: 150,
    borderColor: border,
    borderWidth: 1,
    color: rgb(0.984, 0.988, 0.992),
  });

  const rows: Array<{ labelKm: string; labelEn: string; value: string; useKhmer?: boolean }> = [
    {
      labelKm: 'លេខសម្គាល់',
      labelEn: 'Voucher No.',
      value: input.voucherNumber ?? 'PV-M0-PREVIEW-001',
    },
    {
      labelKm: 'នាយកដ្ឋាន',
      labelEn: 'Department',
      value: input.departmentName ?? 'Finance',
      useKhmer: true,
    },
    {
      labelKm: 'អ្នកទទួលប្រាក់',
      labelEn: 'Payee',
      value: input.payeeName ?? 'សិប្បកម្ម JL / Internal Preview',
      useKhmer: true,
    },
    {
      labelKm: 'បរិយាយ',
      labelEn: 'Description',
      value: input.description ?? 'ការសាកល្បងបោះពុម្ព PDF ភាសាខ្មែរ — M0 Platform Verification',
      useKhmer: true,
    },
    {
      labelKm: 'ទឹកប្រាក់សរុប',
      labelEn: 'Amount',
      value: `${input.amount ?? '0.0000'} ${input.currencyCode ?? 'USD'}`,
    },
  ];

  let yCursor = height - 208;
  for (const row of rows) {
    page.drawText(`${row.labelKm}`, {
      x: 56,
      y: yCursor,
      size: 10,
      font: khmerRegular,
      color: muted,
    });
    page.drawText(`(${row.labelEn})`, {
      x: 150,
      y: yCursor,
      size: 9,
      font: interRegular,
      color: muted,
    });
    page.drawText(row.value, {
      x: 245,
      y: yCursor,
      size: 10,
      font: row.useKhmer ? khmerRegular : interBold,
      color: slate,
    });
    yCursor -= 26;
  }

  page.drawLine({
    start: { x: 40, y: 72 },
    end: { x: width - 40, y: 72 },
    thickness: 0.75,
    color: border,
  });
  page.drawText('Generated by JL Platform API — Noto Sans Khmer & Inter Embedded', {
    x: 40,
    y: 52,
    size: 8.5,
    font: interRegular,
    color: muted,
  });

  return pdfDoc.save();
}

interface OfficialVoucherParams {
  companyName: string;
  companyLegalName: string;
  accentColor: string;
  titleKm: string;
  titleEn: string;
  docNo: string;
  status: string;
  dateIso: string;
  departmentName: string;
  payeeName: string;
  description: string;
  subtotalAmount: string;
  taxAmount: string;
  totalAmount: string;
  currencyCode: string;
  exchangeRateToBase: string;
  baseCurrencyCode: string;
  baseAmount: string;
  taxInvoiceNo: string | null;
  referenceLabel: string;
  referenceValue: string;
  verificationUrl: string;
  extraNotes?: string[];
}

async function renderOfficialDocumentPdf(params: OfficialVoucherParams): Promise<Uint8Array> {
  const fonts = await loadFonts();
  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);

  const interRegular = await pdfDoc.embedFont(fonts.interRegular, { subset: false });
  const interBold = await pdfDoc.embedFont(fonts.interBold, { subset: false });
  const khmerRegular = await pdfDoc.embedFont(fonts.khmerRegular, { subset: false });
  const khmerBold = await pdfDoc.embedFont(fonts.khmerBold, { subset: false });

  const qrPngBuffer = await QRCode.toBuffer(params.verificationUrl, {
    width: 140,
    margin: 1,
    color: { dark: '#1E293B', light: '#FFFFFF' },
  });
  const qrImage = await pdfDoc.embedPng(qrPngBuffer);

  const page = pdfDoc.addPage([595.28, 841.89]);
  const { width, height } = page.getSize();
  const accent = parseHexColor(params.accentColor);
  const slate = rgb(0.118, 0.161, 0.231);
  const gold = rgb(0.788, 0.604, 0.18);
  const muted = rgb(0.392, 0.455, 0.545);
  const border = rgb(0.886, 0.91, 0.941);

  // Header band
  page.drawRectangle({ x: 0, y: height - 108, width, height: 108, color: slate });
  page.drawRectangle({
    x: 0,
    y: height - 112,
    width,
    height: 4,
    color: rgb(accent.r, accent.g, accent.b),
  });
  page.drawRectangle({ x: 40, y: height - 30, width: 48, height: 3, color: gold });

  page.drawText(params.companyName, {
    x: 40,
    y: height - 58,
    size: 19,
    font: khmerBold,
    color: rgb(1, 1, 1),
  });
  page.drawText(params.companyLegalName, {
    x: 40,
    y: height - 84,
    size: 9.5,
    font: interBold,
    color: rgb(0.88, 0.91, 0.95),
  });

  // Verification QR code in top-right header box
  page.drawRectangle({
    x: width - 112,
    y: height - 96,
    width: 72,
    height: 72,
    color: rgb(1, 1, 1),
  });
  page.drawImage(qrImage, {
    x: width - 108,
    y: height - 92,
    width: 64,
    height: 64,
  });

  // Document Title & Status
  page.drawText(`${params.titleKm} / ${params.titleEn}`, {
    x: 40,
    y: height - 148,
    size: 13.5,
    font: khmerBold,
    color: slate,
  });
  page.drawText(`No: ${params.docNo}   |   Status: ${params.status}   |   Date: ${params.dateIso.slice(0, 10)}`, {
    x: 40,
    y: height - 168,
    size: 9.5,
    font: interBold,
    color: rgb(accent.r, accent.g, accent.b),
  });

  // Detail card
  page.drawRectangle({
    x: 40,
    y: height - 470,
    width: width - 80,
    height: 284,
    borderColor: border,
    borderWidth: 1,
    color: rgb(0.984, 0.988, 0.992),
  });

  const rows: Array<{ labelKm: string; labelEn: string; value: string; useKhmer?: boolean }> = [
    { labelKm: 'នាយកដ្ឋាន', labelEn: 'Department', value: params.departmentName, useKhmer: true },
    { labelKm: 'អ្នកទទួលប្រាក់', labelEn: 'Payee', value: params.payeeName, useKhmer: true },
    { labelKm: 'បរិយាយ', labelEn: 'Description', value: params.description.slice(0, 80), useKhmer: true },
    { labelKm: 'លេខយោង', labelEn: params.referenceLabel, value: params.referenceValue },
    { labelKm: 'វិក្កយបត្រពន្ធ', labelEn: 'Tax Invoice No.', value: params.taxInvoiceNo ?? 'N/A' },
    {
      labelKm: 'ទឹកប្រាក់មុនពន្ធ',
      labelEn: 'Subtotal',
      value: `${params.subtotalAmount} ${params.currencyCode}`,
    },
    {
      labelKm: 'ពន្ធបន្ថែម',
      labelEn: 'Tax (Manual)',
      value: `${params.taxAmount} ${params.currencyCode}`,
    },
    {
      labelKm: 'ទឹកប្រាក់សរុប',
      labelEn: 'Total Amount',
      value: `${params.totalAmount} ${params.currencyCode}`,
    },
    {
      labelKm: 'សមមូលរូបិយប័ណ្ណគោល',
      labelEn: 'Locked FX Snapshot',
      value: `${params.baseAmount} ${params.baseCurrencyCode} (Rate: ${params.exchangeRateToBase})`,
    },
  ];

  let y = height - 212;
  for (const r of rows) {
    page.drawText(r.labelKm, {
      x: 54,
      y,
      size: 9.5,
      font: khmerRegular,
      color: muted,
    });
    page.drawText(`(${r.labelEn})`, {
      x: 162,
      y,
      size: 8.5,
      font: interRegular,
      color: muted,
    });
    page.drawText(r.value, {
      x: 270,
      y,
      size: 9.5,
      font: r.useKhmer ? khmerRegular : interBold,
      color: slate,
    });
    y -= 28;
  }

  // Extra notes if any
  let sigBaseY = 230;
  if (params.extraNotes && params.extraNotes.length > 0) {
    let noteY = height - 498;
    for (const note of params.extraNotes.slice(0, 3)) {
      page.drawText(note, {
        x: 40,
        y: noteY,
        size: 9,
        font: khmerRegular,
        color: muted,
      });
      noteY -= 16;
    }
    sigBaseY = 210;
  }

  // Signature Blocks
  const sigWidth = (width - 100) / 3;
  const sigBlocks = [
    { km: 'រៀបចំដោយ', en: 'Prepared By' },
    { km: 'ត្រួតពិនិត្យដោយ', en: 'Checked By' },
    { km: 'អនុម័តដោយ', en: 'Approved By' },
  ];

  sigBlocks.forEach((sig, idx) => {
    const x = 40 + idx * (sigWidth + 10);
    page.drawRectangle({
      x,
      y: sigBaseY - 84,
      width: sigWidth,
      height: 84,
      borderColor: border,
      borderWidth: 1,
    });
    page.drawText(sig.km, {
      x: x + 10,
      y: sigBaseY - 22,
      size: 9.5,
      font: khmerBold,
      color: slate,
    });
    page.drawText(sig.en, {
      x: x + 10,
      y: sigBaseY - 36,
      size: 8.5,
      font: interRegular,
      color: muted,
    });
    page.drawLine({
      start: { x: x + 12, y: sigBaseY - 68 },
      end: { x: x + sigWidth - 12, y: sigBaseY - 68 },
      thickness: 0.75,
      color: muted,
    });
  });

  // Footer
  page.drawLine({
    start: { x: 40, y: 68 },
    end: { x: width - 40, y: 68 },
    thickness: 0.75,
    color: border,
  });
  page.drawText(`Verify: ${params.verificationUrl}`, {
    x: 40,
    y: 48,
    size: 8,
    font: interRegular,
    color: muted,
  });

  return pdfDoc.save();
}

export async function generatePaymentVoucherPdf(
  basePrisma: BasePrismaClient,
  paymentId: string,
): Promise<{ bytes: Uint8Array; filename: string }> {
  const ctx = requireTenantContext();
  const data = await runWithTenantDb(basePrisma, async (tx) => {
    const payment = await tx.payment.findFirst({
      where: { id: paymentId, company_id: ctx.companyId },
      include: {
        company: true,
        department: true,
        payee: true,
        commitment: true,
      },
    });
    if (!payment) {
      throw new AppError('NOT_FOUND', 'Payment not found');
    }
    return payment;
  });

  const bytes = await renderOfficialDocumentPdf({
    companyName: data.company.name,
    companyLegalName: data.company.legal_name,
    accentColor: data.company.accent_color,
    titleKm: 'ប័ណ្ណទូទាត់ប្រាក់',
    titleEn: `PAYMENT VOUCHER (${data.payment_type})`,
    docNo: data.voucher_no,
    status: data.status,
    dateIso: data.paid_at.toISOString(),
    departmentName: data.department.name,
    payeeName: data.payee?.name ?? 'N/A',
    description: data.description ?? 'Payment disbursement',
    subtotalAmount: formatMoney(data.subtotal_amount),
    taxAmount: formatMoney(data.tax_amount),
    totalAmount: formatMoney(data.total_amount),
    currencyCode: data.currency_code,
    exchangeRateToBase: formatRate(data.exchange_rate_to_base),
    baseCurrencyCode: data.base_currency_code,
    baseAmount: formatMoney(data.base_amount),
    taxInvoiceNo: data.tax_invoice_no,
    referenceLabel: 'Method / Bank Ref',
    referenceValue: `${data.payment_method}${data.bank_reference ? ` (${data.bank_reference})` : ''}`,
    verificationUrl: `${env.WEB_APP_URL}/payments/${data.id}`,
    extraNotes: data.commitment
      ? [`Linked Commitment / PO: ${data.commitment.commitment_no}`]
      : undefined,
  });

  return {
    bytes,
    filename: `${data.voucher_no}.pdf`,
  };
}

export async function generatePurchaseOrderPdf(
  basePrisma: BasePrismaClient,
  commitmentId: string,
): Promise<{ bytes: Uint8Array; filename: string }> {
  const ctx = requireTenantContext();
  const data = await runWithTenantDb(basePrisma, async (tx) => {
    const commitment = await tx.commitment.findFirst({
      where: { id: commitmentId, company_id: ctx.companyId },
      include: {
        company: true,
        department: true,
        payee: true,
        installments: { orderBy: { sequence_no: 'asc' } },
      },
    });
    if (!commitment) {
      throw new AppError('NOT_FOUND', 'Commitment not found');
    }
    return commitment;
  });

  const bytes = await renderOfficialDocumentPdf({
    companyName: data.company.name,
    companyLegalName: data.company.legal_name,
    accentColor: data.company.accent_color,
    titleKm: 'ប័ណ្ណបញ្ជាទិញ / កិច្ចសន្យា',
    titleEn: 'PURCHASE ORDER / COMMITMENT',
    docNo: data.commitment_no,
    status: data.status,
    dateIso: data.created_at.toISOString(),
    departmentName: data.department.name,
    payeeName: data.payee.name,
    description: data.title,
    subtotalAmount: formatMoney(data.subtotal_amount),
    taxAmount: formatMoney(data.tax_amount),
    totalAmount: formatMoney(data.total_amount),
    currencyCode: data.currency_code,
    exchangeRateToBase: formatRate(data.exchange_rate_to_base),
    baseCurrencyCode: data.base_currency_code,
    baseAmount: formatMoney(data.base_amount),
    taxInvoiceNo: data.tax_invoice_no,
    referenceLabel: 'Retention %',
    referenceValue: `${data.retention_percent.toFixed(2)}% (${formatMoney(data.retention_amount)} ${data.currency_code})`,
    verificationUrl: `${env.WEB_APP_URL}/commitments/${data.id}`,
    extraNotes: data.installments
      .slice(0, 3)
      .map(
        (inst) =>
          `Milestone #${inst.sequence_no}: ${inst.title} — ${formatMoney(inst.amount)} ${data.currency_code} (Due ${inst.due_date.toISOString().slice(0, 10)})`,
      ),
  });

  return {
    bytes,
    filename: `${data.commitment_no}.pdf`,
  };
}

export async function generatePayrollSummaryPdf(
  basePrisma: BasePrismaClient,
  batchId: string,
): Promise<{ bytes: Uint8Array; filename: string }> {
  const ctx = requireTenantContext();
  const data = await runWithTenantDb(basePrisma, async (tx) => {
    await requireHrSalaryAccess(tx, ctx);
    const batch = await tx.payrollBatch.findFirst({
      where: { id: batchId, company_id: ctx.companyId },
      include: {
        company: true,
        department: true,
        payment_request: { select: { request_no: true, status: true } },
        lines: {
          include: {
            employee: {
              select: {
                employee_code: true,
                name: true,
                department: { select: { name: true } },
              },
            },
          },
          orderBy: { created_at: 'asc' },
        },
      },
    });
    if (!batch) {
      throw new AppError('NOT_FOUND', 'Payroll batch not found');
    }
    return batch;
  });

  const fonts = await loadFonts();
  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);

  const interRegular = await pdfDoc.embedFont(fonts.interRegular, { subset: false });
  const interBold = await pdfDoc.embedFont(fonts.interBold, { subset: false });
  const khmerRegular = await pdfDoc.embedFont(fonts.khmerRegular, { subset: false });
  const khmerBold = await pdfDoc.embedFont(fonts.khmerBold, { subset: false });

  const verificationUrl = `${env.WEB_APP_URL}/hr/payroll/${data.id}`;
  const qrPngBuffer = await QRCode.toBuffer(verificationUrl, {
    width: 140,
    margin: 1,
    color: { dark: '#1E293B', light: '#FFFFFF' },
  });
  const qrImage = await pdfDoc.embedPng(qrPngBuffer);

  const page = pdfDoc.addPage([595.28, 841.89]);
  const { width, height } = page.getSize();
  const accent = parseHexColor(data.company.accent_color);
  const slate = rgb(0.118, 0.161, 0.231);
  const gold = rgb(0.788, 0.604, 0.18);
  const muted = rgb(0.392, 0.455, 0.545);
  const border = rgb(0.886, 0.91, 0.941);

  page.drawRectangle({ x: 0, y: height - 108, width, height: 108, color: slate });
  page.drawRectangle({
    x: 0,
    y: height - 112,
    width,
    height: 4,
    color: rgb(accent.r, accent.g, accent.b),
  });
  page.drawRectangle({ x: 40, y: height - 30, width: 48, height: 3, color: gold });

  page.drawText(data.company.name, {
    x: 40,
    y: height - 58,
    size: 19,
    font: khmerBold,
    color: rgb(1, 1, 1),
  });
  page.drawText(data.company.legal_name, {
    x: 40,
    y: height - 84,
    size: 9.5,
    font: interBold,
    color: rgb(0.88, 0.91, 0.95),
  });

  page.drawRectangle({ x: width - 112, y: height - 96, width: 72, height: 72, color: rgb(1, 1, 1) });
  page.drawImage(qrImage, { x: width - 108, y: height - 92, width: 64, height: 64 });

  page.drawText('តារាងសង្ខេបប្រាក់បៀវត្សប្រចាំខែ / MONTHLY PAYROLL SUMMARY', {
    x: 40,
    y: height - 146,
    size: 12.5,
    font: khmerBold,
    color: slate,
  });
  page.drawText(
    `Batch: ${data.batch_no}  |  Period: ${data.period_year}-${String(data.period_month).padStart(2, '0')}  |  Status: ${data.status}  |  Staff: ${data.lines.length}`,
    {
      x: 40,
      y: height - 166,
      size: 9,
      font: interBold,
      color: rgb(accent.r, accent.g, accent.b),
    },
  );

  // Batch Totals Summary Card
  page.drawRectangle({
    x: 40,
    y: height - 270,
    width: width - 80,
    height: 88,
    borderColor: border,
    borderWidth: 1,
    color: rgb(0.984, 0.988, 0.992),
  });

  page.drawText(
    `Total Base: ${formatMoney(data.total_base_salary)} ${data.currency_code}   |   Allowances: ${formatMoney(data.total_allowances)} ${data.currency_code}`,
    { x: 52, y: height - 204, size: 9, font: interRegular, color: slate },
  );
  page.drawText(
    `Deductions: ${formatMoney(data.total_deductions)} ${data.currency_code}   |   Net Payroll: ${formatMoney(data.total_net_amount)} ${data.currency_code}`,
    { x: 52, y: height - 224, size: 9.5, font: interBold, color: slate },
  );
  page.drawText(
    `Locked FX: ${formatMoney(data.base_amount)} ${data.base_currency_code} (Rate ${formatRate(data.exchange_rate_to_base)})   |   Finance Req: ${data.payment_request?.request_no ?? 'Not Submitted'}`,
    { x: 52, y: height - 246, size: 8.5, font: interRegular, color: muted },
  );

  // Employee Payroll Lines Table Header
  let tableY = height - 298;
  page.drawRectangle({ x: 40, y: tableY - 6, width: width - 80, height: 22, color: slate });
  page.drawText('Code', { x: 46, y: tableY, size: 8.5, font: interBold, color: rgb(1, 1, 1) });
  page.drawText('Employee / បុគ្គលិក', { x: 102, y: tableY, size: 8.5, font: khmerBold, color: rgb(1, 1, 1) });
  page.drawText('Base', { x: 280, y: tableY, size: 8.5, font: interBold, color: rgb(1, 1, 1) });
  page.drawText('Allow.', { x: 350, y: tableY, size: 8.5, font: interBold, color: rgb(1, 1, 1) });
  page.drawText('Deduct.', { x: 410, y: tableY, size: 8.5, font: interBold, color: rgb(1, 1, 1) });
  page.drawText('Net Pay', { x: 478, y: tableY, size: 8.5, font: interBold, color: rgb(1, 1, 1) });

  tableY -= 22;
  for (const line of data.lines.slice(0, 14)) {
    const deductions = line.advance_deductions.plus(line.other_deductions);
    page.drawText(line.employee.employee_code, { x: 46, y: tableY, size: 8.5, font: interRegular, color: slate });
    page.drawText(line.employee.name.slice(0, 26), { x: 102, y: tableY, size: 8.5, font: khmerRegular, color: slate });
    page.drawText(formatMoney(line.base_salary), { x: 280, y: tableY, size: 8.5, font: interRegular, color: slate });
    page.drawText(formatMoney(line.allowances), { x: 350, y: tableY, size: 8.5, font: interRegular, color: slate });
    page.drawText(formatMoney(deductions), { x: 410, y: tableY, size: 8.5, font: interRegular, color: slate });
    page.drawText(formatMoney(line.net_amount), { x: 478, y: tableY, size: 8.5, font: interBold, color: slate });
    page.drawLine({
      start: { x: 40, y: tableY - 5 },
      end: { x: width - 40, y: tableY - 5 },
      thickness: 0.5,
      color: border,
    });
    tableY -= 20;
  }

  // Signature Blocks
  const sigBaseY = 175;
  const sigWidth = (width - 100) / 3;
  const sigBlocks = [
    { km: 'រៀបចំដោយ (HR)', en: 'Prepared By' },
    { km: 'ត្រួតពិនិត្យដោយ', en: 'Checked By' },
    { km: 'អនុម័តដោយ', en: 'Approved By' },
  ];
  sigBlocks.forEach((sig, idx) => {
    const x = 40 + idx * (sigWidth + 10);
    page.drawRectangle({
      x,
      y: sigBaseY - 76,
      width: sigWidth,
      height: 76,
      borderColor: border,
      borderWidth: 1,
    });
    page.drawText(sig.km, { x: x + 10, y: sigBaseY - 20, size: 9, font: khmerBold, color: slate });
    page.drawText(sig.en, { x: x + 10, y: sigBaseY - 34, size: 8, font: interRegular, color: muted });
    page.drawLine({
      start: { x: x + 12, y: sigBaseY - 62 },
      end: { x: x + sigWidth - 12, y: sigBaseY - 62 },
      thickness: 0.75,
      color: muted,
    });
  });

  page.drawText(`Restricted HR/Manager Export | Verify: ${verificationUrl}`, {
    x: 40,
    y: 48,
    size: 8,
    font: interRegular,
    color: muted,
  });

  return {
    bytes: await pdfDoc.save(),
    filename: `${data.batch_no}-summary.pdf`,
  };
}
