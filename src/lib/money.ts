import { Prisma } from '../generated/prisma/client.js';
import { AppError } from './errors.js';

export function toDecimal(value: string | number | Prisma.Decimal): Prisma.Decimal {
  try {
    return value instanceof Prisma.Decimal ? value : new Prisma.Decimal(value);
  } catch {
    throw new AppError('VALIDATION_ERROR', `Invalid decimal value: ${String(value)}`);
  }
}

export function formatMoney(value: Prisma.Decimal | string | number): string {
  return toDecimal(value).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP).toFixed(4);
}

export function formatRate(value: Prisma.Decimal | string | number): string {
  return toDecimal(value).toDecimalPlaces(6, Prisma.Decimal.ROUND_HALF_UP).toFixed(6);
}

export function computeBaseAmount(
  amount: Prisma.Decimal | string | number,
  rateToBase: Prisma.Decimal | string | number,
): Prisma.Decimal {
  const amt = toDecimal(amount);
  const rate = toDecimal(rateToBase);
  if (rate.lte(0)) {
    throw new AppError('VALIDATION_ERROR', 'Exchange rate must be greater than zero');
  }
  return amt.div(rate).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
}

export function convertBaseToDisplay(
  baseAmount: Prisma.Decimal | string | number,
  displayRateToBase: Prisma.Decimal | string | number,
): Prisma.Decimal {
  const amt = toDecimal(baseAmount);
  const rate = toDecimal(displayRateToBase);
  if (rate.lte(0)) {
    throw new AppError('VALIDATION_ERROR', 'Display exchange rate must be greater than zero');
  }
  return amt.mul(rate).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
}

export function validateManualTax(input: {
  subtotal: string | number | Prisma.Decimal;
  tax?: string | number | Prisma.Decimal;
  total?: string | number | Prisma.Decimal;
}): {
  subtotal: Prisma.Decimal;
  tax: Prisma.Decimal;
  total: Prisma.Decimal;
} {
  const subtotal = toDecimal(input.subtotal).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
  const tax = toDecimal(input.tax ?? '0').toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
  const computedTotal = subtotal.plus(tax).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
  const total =
    input.total !== undefined
      ? toDecimal(input.total).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
      : computedTotal;

  if (subtotal.lt(0) || tax.lt(0) || total.lt(0)) {
    throw new AppError('VALIDATION_ERROR', 'Amounts cannot be negative');
  }

  if (computedTotal.minus(total).abs().gt(new Prisma.Decimal('0.01'))) {
    throw new AppError(
      'VALIDATION_ERROR',
      'total_amount must equal subtotal_amount + tax_amount',
      {
        subtotal: subtotal.toFixed(4),
        tax: tax.toFixed(4),
        total: total.toFixed(4),
        expectedTotal: computedTotal.toFixed(4),
      },
    );
  }

  return { subtotal, tax, total };
}

export interface CurrencySnapshot {
  currencyCode: string;
  exchangeRateToBase: Prisma.Decimal;
  baseCurrencyCode: string;
  baseAmount: Prisma.Decimal;
}

export async function resolveCurrencySnapshot(
  tx: Prisma.TransactionClient,
  companyId: string,
  currencyCode: string,
  amount: Prisma.Decimal | string | number,
): Promise<CurrencySnapshot> {
  const normalizedCode = currencyCode.trim().toUpperCase();
  const [targetCurrency, baseCurrency] = await Promise.all([
    tx.currency.findFirst({
      where: { company_id: companyId, code: normalizedCode },
    }),
    tx.currency.findFirst({
      where: { company_id: companyId, is_base: true },
    }),
  ]);

  if (!targetCurrency || !targetCurrency.is_active) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Currency '${normalizedCode}' is not active or configured for this company`,
    );
  }
  if (!baseCurrency) {
    throw new AppError('VALIDATION_ERROR', 'No base currency configured for this company');
  }

  const exchangeRateToBase = targetCurrency.is_base
    ? new Prisma.Decimal('1.000000')
    : targetCurrency.rate_to_base.toDecimalPlaces(6, Prisma.Decimal.ROUND_HALF_UP);

  const baseAmount = targetCurrency.is_base
    ? toDecimal(amount).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
    : computeBaseAmount(amount, exchangeRateToBase);

  return {
    currencyCode: targetCurrency.code,
    exchangeRateToBase,
    baseCurrencyCode: baseCurrency.code,
    baseAmount,
  };
}
