// Reads the amounts and dates of a CSV file, whatever the country and the
// spreadsheet that wrote it.

export type DecimalSign = "." | ",";
export type DateOrder = "mdy" | "dmy";

/** The decimal sign that a number proves, or null when it can be read both ways, as 1.250. */
export function provenDecimal(number: string): DecimalSign | null {
  const digits = number.replace(/[^\d.,]/g, "");
  const [dot, comma] = [digits.lastIndexOf("."), digits.lastIndexOf(",")];
  if (dot >= 0 && comma >= 0) return dot > comma ? "." : ",";
  if (dot < 0 && comma < 0) return null;
  const sign = dot >= 0 ? "." : ",";
  const other = sign === "." ? "," : ".";
  const groups = digits.split(sign);
  if (groups.length > 2) return other;
  // 0,035 has no thousands.
  return groups[1].length === 3 && /^[1-9]\d{0,2}$/.test(groups[0]) ? null : sign;
}

/** The decimal sign that a column of numbers proves, or null when none does or two say different things. */
export function columnDecimal(numbers: string[]): DecimalSign | null {
  const signs = new Set(numbers.map(provenDecimal).filter((sign) => sign !== null));
  return signs.size === 1 ? [...signs][0] : null;
}

/** Without the currency, whose dot would count as one of the number: "Fr. 12.50", "12.50 Rs.". */
const withoutWords = (text: string) => text.replace(/\p{L}+\.?/gu, "");

/** One number and its currency. "12,50 / 14,00" and "12 per 100" are no amount, and neither is a whole sentence. */
const isAmount = (cell: string) => cell.length <= 64 && /^\D*\d[\d.,\s'’]*\D*$/.test(cell);

/** The minus behind the number: "12,50-", "12,50- EUR", "12,50 €-". The one of "12,-" is for no cents. */
const MINUS_BEHIND = /\d\s*(\p{Sc}|\p{L}+)?\s*-$|\d-\s/u;

/**
 * Money or a quantity as exported: "$1,234.50", "1.234,50 €", "(12.00)", "-5".
 * `decimal` reads what can be read both ways: "1.250" is 1250 with a comma.
 */
export function parseAmount(raw: string | undefined, decimal: DecimalSign = "."): number | null {
  if (raw === undefined || !isAmount(raw)) return null;
  // A spreadsheet may turn the minus into U+2212 or a dash.
  let s = raw.trim().replace(/[\u2212\u2013]/g, "-");
  let negative = MINUS_BEHIND.test(s);
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = withoutWords(s).replace(/[^\d.,-]/g, "");
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  }
  s = s.replace(/-/g, "");
  const sign = provenDecimal(s) ?? decimal;
  const n = Number(s.replaceAll(sign === "." ? "," : ".", "").replace(sign, "."));
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

const amountsDecimal = (column: string[]) =>
  columnDecimal(column.filter(isAmount).map(withoutWords));

/** The decimal sign that the number columns of a file prove together, or null when none does or two say different things. */
export function fileDecimal(columns: string[][]): DecimalSign | null {
  const signs = new Set(columns.map(amountsDecimal).filter((sign) => sign !== null));
  return signs.size === 1 ? [...signs][0] : null;
}

/**
 * Reads the amounts of one column, null for a cell that is none. The decimal
 * sign belongs to the column: with "12,50" in it, "1.250" is 1250. When the
 * column doesn't prove it, `inFile` does, what the file's other columns prove,
 * and else the workspace's own number format.
 */
export function amountReader(
  column: string[],
  inFile: DecimalSign | null = null,
  inFormat: DecimalSign = ".",
): (cell: string) => number | null {
  const decimal = amountsDecimal(column) ?? inFile ?? inFormat;
  return (cell) => parseAmount(cell, decimal);
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "05.12.2026", "5/12/26", "12/05/2026 1:00 PM" */
const NUMERIC_DATE = /^(\d{1,2})([/.-])(\d{1,2})[/.-](\d{2}|\d{4})(?:,?\s+\d{1,2}:\d{2}.*)?$/;

function iso(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}

/** A date as exported, to YYYY-MM-DD. Numeric day/month order comes from
 *  `order`; "2026-03-04", "2026-03-04T10:00:00Z", "20260304", "Mar 4, 2026" and
 *  "4-Mar-26" need none. */
export function parseDate(raw: string | undefined, order: DateOrder): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:[T ].*)?$/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/^(19\d{2}|20\d{2}|2100)(\d{2})(\d{2})$/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(NUMERIC_DATE);
  if (m) {
    const [a, b] = [+m[1], +m[3]];
    return order === "mdy" ? iso(+m[4], a, b) : iso(+m[4], b, a);
  }
  // "Mar 4, 2026", "4 Mar 2026", "March 4 2026"
  m = s.match(/^([A-Za-z]{3,})\.? (\d{1,2}),? (\d{4})$/);
  if (m) {
    const mon = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
    return mon < 0 ? null : iso(+m[3], mon + 1, +m[2]);
  }
  // Excel writes "4-Mar-26".
  m =
    s.match(/^(\d{1,2}) ([A-Za-z]{3,})\.?,? (\d{4})$/) ??
    s.match(/^(\d{1,2})-([A-Za-z]{3,})-(\d{2}|\d{4})$/);
  if (m) {
    const mon = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    return mon < 0 ? null : iso(+m[3], mon + 1, +m[1]);
  }
  return null;
}

/** The order that a file's numeric dates prove, or null when they can all be
 *  read both ways: a first part above 12 means day first, a second part above
 *  12 month first, and when neither settles it, dots mean day first. */
function provenDateOrder(values: string[]): DateOrder | null {
  let dayFirst = false;
  let monthFirst = false;
  let dots = false;
  for (const v of values) {
    const m = v.trim().match(NUMERIC_DATE);
    if (!m) continue;
    if (+m[1] > 12) dayFirst = true;
    if (+m[3] > 12) monthFirst = true;
    if (m[2] === ".") dots = true;
  }
  if (dayFirst !== monthFirst) return dayFirst ? "dmy" : "mdy";
  return dots ? "dmy" : null;
}

/** Whether a region writes the day before the month. */
function isDayFirst(region: string | undefined): boolean {
  if (!region) return false;
  try {
    const parts = new Intl.DateTimeFormat(region, { day: "numeric", month: "numeric" })
      .formatToParts()
      .map((part) => part.type);
    return parts.indexOf("day") < parts.indexOf("month");
  } catch {
    return false;
  }
}

/** Day/month order for a file's numeric dates. When the file doesn't prove it,
 *  the workspace's date format decides, then its region if the format starts
 *  with the year, and month first if it has neither. */
export function detectDateOrder(
  values: string[],
  workspaceFormat?: string,
  region?: string,
): DateOrder {
  const proven = provenDateOrder(values);
  if (proven) return proven;
  const first = workspaceFormat?.trim()[0]?.toUpperCase();
  if (first === "D") return "dmy";
  if (first === "M") return "mdy";
  return isDayFirst(region) ? "dmy" : "mdy";
}

/** The first date that can be read both ways when nothing in the file says which, and the day it was read as. */
export interface DateRead {
  text: string;
  day: string;
}

export function firstUnprovenDate(values: string[], order: DateOrder): DateRead | null {
  if (provenDateOrder(values)) return null;
  for (const value of values) {
    const day = parseDate(value, order);
    const other = parseDate(value, order === "dmy" ? "mdy" : "dmy");
    if (day && other && day !== other) return { text: value.trim(), day };
  }
  return null;
}
