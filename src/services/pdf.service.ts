import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fontkit from 'fontkit';
import { PDFDocument, rgb } from 'pdf-lib';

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
  const slate = rgb(0.118, 0.161, 0.231); // #1E293B
  const gold = rgb(0.788, 0.604, 0.18); // #C99A2E
  const muted = rgb(0.392, 0.455, 0.545);
  const border = rgb(0.886, 0.91, 0.941);

  // Header band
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

  // Khmer + English Company Title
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

  // Document Title
  page.drawText('ប័ណ្ណទូទាត់ប្រាក់ / PAYMENT VOUCHER (PREVIEW)', {
    x: 40,
    y: height - 154,
    size: 14,
    font: khmerBold,
    color: slate,
  });

  // Summary box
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

  // Footer
  page.drawLine({
    start: { x: 40, y: 72 },
    end: { x: width - 40, y: 72 },
    thickness: 0.75,
    color: border,
  });
  page.drawText('Generated by JL Platform API (M0-API) — Noto Sans Khmer & Inter Embedded', {
    x: 40,
    y: 52,
    size: 8.5,
    font: interRegular,
    color: muted,
  });

  return pdfDoc.save();
}
