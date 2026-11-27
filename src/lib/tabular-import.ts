import ExcelJS from 'exceljs';
import { AppError } from './errors.js';

export type TabularFormat = 'JSON' | 'CSV' | 'XLSX';

/**
 * RFC-4180 compliant CSV parser handling quoted fields, escaped quotes (""),
 * embedded commas/newlines, and UTF-8 BOM.
 */
export function parseCsvRows(csvText: string): Array<Record<string, unknown>> {
  const cleaned = csvText.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (cleaned[i + 1] === '\n') {
        i += 1;
      }
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        records.push(row);
      }
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        records.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) {
      records.push(row);
    }
  }

  if (records.length < 2) {
    return [];
  }

  const headers = records[0]!.map((h, idx) => (h.length > 0 ? h : `column_${idx + 1}`));
  const result: Array<Record<string, unknown>> = [];

  for (let r = 1; r < records.length; r += 1) {
    const values = records[r]!;
    const obj: Record<string, unknown> = {};
    for (let c = 0; c < headers.length; c += 1) {
      obj[headers[c]!] = values[c] ?? '';
    }
    result.push(obj);
  }
  return result;
}

export function scalarToTrimmedString(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value).trim();
  }
  if (value instanceof Date) return value.toISOString();
  return '';
}

function normalizeExcelCellValue(value: ExcelJS.CellValue): unknown {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    if ('result' in value && value.result !== undefined) {
      return normalizeExcelCellValue(value.result);
    }
    if ('text' in value && typeof value.text === 'string') {
      return value.text;
    }
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('');
    }
  }
  return value;
}

export async function parseXlsxRows(bytes: Uint8Array): Promise<Array<Record<string, unknown>>> {
  const workbook = new ExcelJS.Workbook();
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  await workbook.xlsx.load(ab);
  const sheet = workbook.worksheets[0];
  if (!sheet || sheet.rowCount < 2) {
    return [];
  }

  const headerRow = sheet.getRow(1);
  const headers: string[] = [];
  headerRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
    const label = scalarToTrimmedString(normalizeExcelCellValue(cell.value));
    headers[colNumber - 1] = label.length > 0 ? label : `column_${colNumber}`;
  });

  const rows: Array<Record<string, unknown>> = [];
  for (let r = 2; r <= sheet.rowCount; r += 1) {
    const sheetRow = sheet.getRow(r);
    const obj: Record<string, unknown> = {};
    let hasAnyValue = false;
    for (let c = 0; c < headers.length; c += 1) {
      const val = normalizeExcelCellValue(sheetRow.getCell(c + 1).value);
      if (val !== '' && val !== null && val !== undefined) {
        hasAnyValue = true;
      }
      obj[headers[c]!] = val;
    }
    if (hasAnyValue) {
      rows.push(obj);
    }
  }
  return rows;
}

export function inferTabularFormat(filename: string, explicit?: TabularFormat): TabularFormat {
  if (explicit) return explicit;
  const lower = filename.toLowerCase();
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) return 'XLSX';
  if (lower.endsWith('.csv')) return 'CSV';
  return 'JSON';
}

export async function extractRowsFromPayload(input: {
  filename: string;
  source_format?: TabularFormat;
  rows?: Array<Record<string, unknown>>;
  csv_text?: string;
  content_base64?: string;
  file_bytes?: Uint8Array;
}): Promise<{ format: TabularFormat; rows: Array<Record<string, unknown>> }> {
  if (input.rows) {
    return { format: input.source_format ?? 'JSON', rows: input.rows };
  }

  if (input.csv_text !== undefined) {
    return { format: 'CSV', rows: parseCsvRows(input.csv_text) };
  }

  const format = inferTabularFormat(input.filename, input.source_format);
  let bytes = input.file_bytes;
  if (!bytes && input.content_base64) {
    const cleaned = input.content_base64.includes(',')
      ? input.content_base64.split(',')[1]!
      : input.content_base64;
    bytes = new Uint8Array(Buffer.from(cleaned, 'base64'));
  }

  if (!bytes) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Provide rows, csv_text, content_base64, or a multipart file upload',
    );
  }

  if (format === 'XLSX') {
    return { format: 'XLSX', rows: await parseXlsxRows(bytes) };
  }

  const text = Buffer.from(bytes).toString('utf8');
  if (format === 'CSV') {
    return { format: 'CSV', rows: parseCsvRows(text) };
  }

  try {
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed)) {
      throw new AppError('VALIDATION_ERROR', 'JSON import payload must be an array of row objects');
    }
    return {
      format: 'JSON',
      rows: parsed.filter(
        (item): item is Record<string, unknown> =>
          typeof item === 'object' && item !== null && !Array.isArray(item),
      ),
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError('VALIDATION_ERROR', 'Invalid JSON import file');
  }
}

export function normalizeColumnKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/[^a-z0-9_]/g, '');
}

export function applyColumnMapping(
  rawRow: Record<string, unknown>,
  columnMapping?: Record<string, string>,
): Record<string, unknown> {
  const mapped: Record<string, unknown> = {};
  const reverseOrForward = columnMapping ?? {};

  // Support both { sourceCol: targetField } and normalized matching
  for (const [rawKey, value] of Object.entries(rawRow)) {
    const targetFromMap =
      reverseOrForward[rawKey] ?? reverseOrForward[normalizeColumnKey(rawKey)];
    const targetKey = targetFromMap ? normalizeColumnKey(targetFromMap) : normalizeColumnKey(rawKey);
    mapped[targetKey] = value;
  }

  return mapped;
}
