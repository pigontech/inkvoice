import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import { getLanguage, type Language } from "@/i18n";
import { currencyDecimals } from "@/lib/currency-decimals";
import { formatNamedMonth, namesMonth } from "@/lib/date-format";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Settings echo the locale field on every keystroke, so a half-typed value
// like "de-" reaches Intl, which throws on invalid tags. Fall back instead.
export function safeLocale(locale: string | null | undefined, fallback = "en-US"): string {
  const tag = (locale || "").trim();
  if (!tag) return fallback;
  try {
    return Intl.getCanonicalLocales(tag)[0] || fallback;
  } catch {
    return fallback;
  }
}

const LOCALES: Record<Language, string> = {
  en: "en-US",
  tr: "tr-TR",
  de: "de-DE",
  es: "es-ES",
  fr: "fr-FR",
};

/** The locale screens write dates and amounts in: that of the interface language. */
export function getCurrentLocale(): string {
  return LOCALES[getLanguage()];
}

/**
 * The date and number formats from Settings (Region and formats). Screens
 * write dates and amounts with them, as documents do. The server sends them in
 * the public config, so every role has them, and the settings store refreshes
 * them when an admin saves. Where none are set, the interface language decides.
 */
let displayFormats: { dateFormat?: string; numberFormat?: string } = {};

export function setDisplayFormats(
  formats: { date_format?: string | null; number_format?: string | null } | null | undefined,
): void {
  displayFormats = {
    dateFormat: formats?.date_format || undefined,
    numberFormat: formats?.number_format || undefined,
  };
}

/**
 * A page for a customer writes amounts and quantities as the document beside
 * them does: in the `amount_locale` the server sends with it. The page sets it
 * with what it loaded and takes it back when it is left.
 */
let amountLocale: string | undefined;

export function setAmountLocale(locale: string | null | undefined): void {
  amountLocale = locale || undefined;
}

/** The locale numbers on screen are written in, before the number format from Settings. */
const numberLocale = () => amountLocale ?? getCurrentLocale();

/** The group and decimal marks of each number format Settings offers. */
const NUMBER_MARKS: Record<string, { group: string; decimal: string }> = {
  "1,000.00": { group: ",", decimal: "." },
  "1.000,00": { group: ".", decimal: "," },
  "1 000,00": { group: "\u202f", decimal: "," },
};

function activeMarks() {
  if (amountLocale || !displayFormats.numberFormat) return undefined;
  return NUMBER_MARKS[displayFormats.numberFormat];
}

/**
 * Building an Intl.NumberFormat takes far longer than using it, and a form with
 * many lines writes hundreds of amounts for each letter typed. So each one is
 * built once and kept. There are only a few dozen, and they never change.
 */
const keptFormats = new Map<string, Intl.NumberFormat>();

/** Throws like the constructor for a currency or locale that Intl refuses, and keeps nothing then. */
function keptFormat(locale: string, options: Intl.NumberFormatOptions = {}): Intl.NumberFormat {
  const key = `${locale} ${JSON.stringify(options)}`;
  let format = keptFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, options);
    keptFormats.set(key, format);
  }
  return format;
}

const decimalMarks = new Map<string, string>();

/** The decimal mark amounts are shown with: that of the number format, else of the interface language. */
export function decimalMark(): string {
  const locale = numberLocale();
  let mark = activeMarks()?.decimal ?? decimalMarks.get(locale);
  if (mark === undefined) {
    const parts = keptFormat(locale).formatToParts(0.5);
    mark = parts.find((p) => p.type === "decimal")?.value ?? ".";
    decimalMarks.set(locale, mark);
  }
  return mark;
}

// "always" groups four-digit numbers too; the ES2020 typings only know booleans.
const ALWAYS_GROUP = { useGrouping: "always" } as unknown as Intl.NumberFormatOptions;

/**
 * A formatter for screens. Every number format in Settings groups from four
 * digits ("1,000.00"), which some languages skip ("4515,34" in Spanish, "5000"
 * in compact German), so grouping is forced while one is set.
 */
function screenFormatter(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  return keptFormat(locale, activeMarks() ? { ...ALWAYS_GROUP, ...options } : options);
}

/** A number in the interface language, with the marks of the number format from Settings. */
function formatWithMarks(formatter: Intl.NumberFormat, value: number): string {
  const marks = activeMarks();
  if (!marks) return formatter.format(value);
  return formatter
    .formatToParts(value)
    .map((part) =>
      part.type === "group" ? marks.group : part.type === "decimal" ? marks.decimal : part.value,
    )
    .join("");
}

type AmountOptions = Pick<
  Intl.NumberFormatOptions,
  "signDisplay" | "notation" | "maximumFractionDigits" | "minimumFractionDigits" | "currencyDisplay"
>;

/** The currency's decimals, unless the caller says how many: a minimum above its maximum throws. */
function ownDigits(currency: string, options: AmountOptions): AmountOptions {
  if (options.minimumFractionDigits !== undefined || options.maximumFractionDigits !== undefined)
    return {};
  const decimals = currencyDecimals(currency);
  return { minimumFractionDigits: decimals, maximumFractionDigits: decimals };
}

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

/**
 * An amount with its currency. On screen it follows the interface language
 * with the number format from Settings; pass `numberFormat` to write it as a
 * document or email does instead, such as for a preview.
 */
export function formatCurrency(
  amount: number,
  currency = "USD",
  numberFormat?: string,
  options: AmountOptions = {},
): string {
  const locale = numberFormat ? getLocaleForNumberFormat(numberFormat) : numberLocale();
  try {
    const currencyOptions: Intl.NumberFormatOptions = {
      style: "currency",
      currency,
      ...ownDigits(currency, options),
      ...options,
    };
    if (numberFormat) return keptFormat(locale, currencyOptions).format(amount);
    return formatWithMarks(screenFormatter(locale, currencyOptions), amount);
  } catch {
    // Documents predating the currency dropdown can carry a half-typed code
    // like "EU", which Intl rejects — render the amount with the code appended
    let formatted: string;
    try {
      const plainOptions = { minimumFractionDigits: 2, maximumFractionDigits: 2, ...options };
      formatted = numberFormat
        ? keptFormat(locale, plainOptions).format(amount)
        : formatWithMarks(screenFormatter(locale, plainOptions), amount);
    } catch {
      formatted = amount.toFixed(2);
    }
    return `${formatted} ${currency}`.trim();
  }
}

/** A plain number, such as a count, in the interface language and the number format from Settings. */
export function formatNumber(value: number, options: AmountOptions = {}): string {
  return formatWithMarks(screenFormatter(numberLocale(), options), value);
}

/** A percentage given as 0 to 100, such as 33.5 written "33.5%" or "%33,5". */
export function formatPercent(value: number, fractionDigits = 1): string {
  return formatWithMarks(
    screenFormatter(numberLocale(), {
      style: "percent",
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }),
    value / 100,
  );
}

/**
 * A date as screens show it: in the date format from Settings when one is set,
 * otherwise in the interface language, which also names the months. Pass
 * `dateFormat` to use another pattern.
 */
export function formatDate(dateString: string, dateFormat?: string): string {
  // Date-only strings must be parsed as a local date — new Date("YYYY-MM-DD")
  // is midnight UTC, which renders as the previous day west of UTC.
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateString);
  const d = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : new Date(dateString);
  if (Number.isNaN(d.getTime())) return dateString;
  const pattern = dateFormat ?? displayFormats.dateFormat;
  if (pattern && namesMonth(pattern)) return formatNamedMonth(d, pattern, getLanguage());
  if (pattern) {
    const yyyy = d.getFullYear().toString();
    const mm = (d.getMonth() + 1).toString().padStart(2, "0");
    const dd = d.getDate().toString().padStart(2, "0");
    // "dd.MM.yyyy", which older onboarding saved, reads the same as "DD.MM.YYYY".
    return pattern.replace(/YYYY/i, yyyy).replace(/MM/, mm).replace(/DD/i, dd);
  }
  return d.toLocaleDateString(getCurrentLocale(), {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/**
 * Rounds a money amount to cents, half away from zero, like the server does
 * (backend utils/currency.ts): 77.805 is 77.81 and -77.805 is -77.81. Binary
 * floating point keeps many decimal amounts a hair off (780 × 9.975 % comes
 * out as 77.80499999999999), so Math.round(n * 100) / 100 would turn some
 * exact half cents into the lower cent. Reading the value at 15 significant
 * digits first drops that noise.
 */
export function round2(n: number): number {
  if (!Number.isFinite(n)) return n;
  const [digits, exponent] = Math.abs(n).toExponential(14).split("e");
  const cents = Math.round(Number(`${digits}e${Number(exponent) + 2}`));
  return (Math.sign(n) * cents) / 100 || 0;
}
