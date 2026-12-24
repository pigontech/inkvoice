import { logger } from "./logger";

function getLocaleForNumberFormat(numberFormat?: string): string {
  switch (numberFormat) {
    case "1.000,00":
      return "de-DE";
    case "1 000,00":
      return "fr-FR";
    case "1,000.00":
    default:
      return "en-US";
  }
}

/** The locale `formatCurrency` writes a document's amounts in, for a page beside the document. */
export function amountLocale(settings: Record<string, string>, localeOverride?: string): string {
  return localeOverride || getLocaleForNumberFormat(settings.number_format);
}

// Documents predating the currency dropdown can carry a half-typed code like
// "EU", which Intl rejects. Render the amount with the code appended rather
// than throwing, and log it so the bad data is discoverable.
function formatFallback(amount: number, currency: string, locale: string, decimals = 2): string {
  let formatted: string;
  try {
    formatted = new Intl.NumberFormat(locale, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(amount);
  } catch {
    formatted = amount.toFixed(decimals);
  }
  return `${formatted} ${currency}`.trim();
}

/** An amount with its currency, in the currency's usual decimals unless `decimals` says how many. */
export function formatCurrency(
  amount: number,
  currency = "USD",
  numberFormat?: string,
  localeOverride?: string,
  decimals?: number,
): string {
  const locale = localeOverride || getLocaleForNumberFormat(numberFormat);
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(amount);
  } catch (err) {
    logger.warn({ currency, locale, err }, "Falling back on unformattable currency");
    return formatFallback(amount, currency, locale, decimals);
  }
}

/** A plain number, such as a percentage, written like the amounts next to it. */
export function formatNumber(
  n: number,
  numberFormat?: string,
  localeOverride?: string,
  maximumFractionDigits = 4,
): string {
  const options = { maximumFractionDigits };
  try {
    return new Intl.NumberFormat(
      localeOverride || getLocaleForNumberFormat(numberFormat),
      options,
    ).format(n);
  } catch {
    return new Intl.NumberFormat("en-US", options).format(n);
  }
}

/** A quantity, written like the amounts next to it, with all of its decimals. */
export function formatQuantity(n: number, numberFormat?: string, localeOverride?: string): string {
  return formatNumber(n, numberFormat, localeOverride, 10);
}

/**
 * Decimal places a payment in this currency can carry, from ISO 4217 via Intl
 * (JPY 0, USD 2). Capped at 2 because amounts are stored to cents. An unknown
 * or malformed code counts as 2.
 */
export function currencyDecimals(currency: string): number {
  try {
    const { maximumFractionDigits } = new Intl.NumberFormat("en", {
      style: "currency",
      currency,
    }).resolvedOptions();
    return Math.min(maximumFractionDigits ?? 2, 2);
  } catch {
    return 2;
  }
}

/**
 * What is still owed on an invoice. Totals are computed to cents in every
 * currency, so a JPY total can carry a fractional yen (for example from a
 * percentage tax). A remainder of at most half the currency's smallest unit
 * cannot be paid in that currency, so it counts as nothing owed.
 */
export function outstandingBalance(total: number, paid: number, currency: string): number {
  const balance = total - paid;
  const halfUnit = 0.5 * 10 ** -currencyDecimals(currency);
  return balance <= halfUnit + 1e-9 ? 0 : balance;
}

/**
 * Rounds a money amount to cents, half away from zero: 77.805 is 77.81 and
 * -77.805 is -77.81. Binary floating point keeps many decimal amounts a hair
 * off (780 × 9.975 % comes out as 77.80499999999999), so Math.round(n * 100) /
 * 100 would turn some exact half cents into the lower cent. Reading the value
 * at 15 significant digits first drops that noise, and moving the decimal
 * point in the exponent instead of multiplying keeps it out.
 */
export function round2(n: number): number {
  if (!Number.isFinite(n)) return n;
  const [digits, exponent] = Math.abs(n).toExponential(14).split("e");
  const cents = Math.round(Number(`${digits}e${Number(exponent) + 2}`));
  return (Math.sign(n) * cents) / 100 || 0;
}
