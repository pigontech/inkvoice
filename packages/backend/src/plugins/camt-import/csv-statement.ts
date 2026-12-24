// The CSV files of banks have nothing in common but the rows: every bank has
// its own columns, names, decimal sign, order of day and month, and often a
// letterhead above and a disclaimer below. So the file is looked at first, a
// layout is proposed, and the user confirms or corrects it once. Files with
// the same header row are then read the same way.

import { parseDate } from "../../services/invoice-import.service";
import { type CsvRow, csvRows } from "../../utils/csv-parser";
import { round2 } from "../../utils/currency";
import { currencyCode } from "../../utils/currency-code";
import type { TextEncoding } from "./bank-file";
import {
  type LineProblem,
  MAX_LINES,
  noStatement,
  type Statement,
  type StatementLine,
  StatementRefused,
  textsOf,
  tooManyLines,
} from "./statement";

export const COLUMN_ROLES = [
  "date",
  "amount",
  "in",
  "out",
  "text",
  "name",
  "name_out",
  "account",
  "currency",
] as const;
export type ColumnRole = (typeof COLUMN_ROLES)[number];
export type DateOrder = "dmy" | "mdy";

/** How the rows of a file are read. */
export interface CsvLayout {
  encoding: TextEncoding;
  separator: string;
  /** Whether the row above the first booking names the columns. */
  header: boolean;
  /** Column index to what is in it. Only "text" can stand on several. */
  columns: Record<string, ColumnRole>;
  decimal: "." | ",";
  date_order: DateOrder;
  /** For a file that doesn't say its currency. */
  currency: string;
}

/** What the file leaves open, so that somebody has to say it. */
export type LayoutQuestion = "columns" | "date_order" | "decimal" | "currency";

export interface CsvLook {
  /** Null for what the file does not tell. */
  layout: Omit<CsvLayout, "date_order" | "decimal" | "currency"> & {
    date_order: DateOrder | null;
    decimal: CsvLayout["decimal"] | null;
    currency: string | null;
  };
  questions: LayoutQuestion[];
  columns: { index: number; name: string | null; samples: string[] }[];
  /** Recognises another file of the same bank. */
  signature: string;
}

const SEPARATORS = [";", ",", "\t", "|"];

/** Enough of a file to see how it is built. */
const SAMPLE_ROWS = 400;

/** No bank writes this many, and every one of them is looked at. */
const MAX_COLUMNS = 100;

// ---- Cells ---------------------------------------------------------------

/**
 * A longer cell is neither a number nor a date. The patterns below try every
 * way to read one, which takes minutes on a cell as long as a book.
 */
const LONGEST_VALUE = 64;

/** For comparing names of columns: small letters without accents, words with one space between. */
const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll("ı", "i")
    .replaceAll("ß", "ss")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** What can stand beside a number: a sign such as €, or a code. */
const CURRENCY = /^([-+−(]?\s*)(\p{Sc}|[A-Z]{2,3})|(\p{Sc}|[A-Z]{2,3})(\s*[-)]?)$/u;
const CURRENCY_CODES = new Set([...Intl.supportedValuesOf("currency"), "TL"]);

/** The number in a cell without its currency and spaces, or null when it is something else. */
function bareNumber(cell: string): string | null {
  if (cell.length > LONGEST_VALUE) return null;
  const plain = cell
    .replace(CURRENCY, (all, before = "", first, last, after = "") => {
      const word = first ?? last;
      return /[A-Z]/.test(word) && !CURRENCY_CODES.has(word) ? all : before + after;
    })
    .replace(/[\s'’]/g, "")
    .replace("−", "-");
  return /^[+-]?\(?[\d.,]*\d[\d.,]*\)?-?$/.test(plain) ? plain : null;
}

/** The decimal sign that a number proves, or null when it can be read both ways, as 1.250. */
function provenDecimal(plain: string): "." | "," | null {
  const digits = plain.replace(/[^\d.,]/g, "");
  const [dot, comma] = [digits.lastIndexOf("."), digits.lastIndexOf(",")];
  if (dot >= 0 && comma >= 0) return dot > comma ? "." : ",";
  if (dot < 0 && comma < 0) return null;
  const sign = dot >= 0 ? "." : ",";
  const other = sign === "." ? "," : ".";
  const groups = digits.split(sign);
  if (groups.length > 2) return other;
  return groups[1].length === 3 && groups[0].length > 0 && groups[0].length <= 3 ? null : sign;
}

/** The amount in a cell. The decimal sign belongs to the file: 1.250 is 1250 where it is a comma. */
export function amountOf(cell: string, decimal: "." | ","): number | null {
  const plain = bareNumber(cell.trim());
  if (plain === null) return null;
  const negative = /^-|-$|^[+-]?\(/.test(plain);
  const thousands = decimal === "." ? "," : ".";
  const [whole, cents = "", ...more] = plain.replace(/[+()-]/g, "").split(decimal);
  if (more.length || cents.includes(thousands)) return null;
  // The first group can be short, the others have three digits (two in India).
  if (!/^\d*$/.test(whole) && !/^\d{1,3}([.,]\d{2,3})*[.,]\d{3}$/.test(whole)) return null;
  const amount = Number(`${whole.replaceAll(thousands, "") || "0"}.${cents || "0"}`);
  return negative ? -amount : amount;
}

const NUMERIC_DATE = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{2}|\d{4})$/;

/** A date without the time that some banks write behind it. */
const dayPart = (cell: string) => {
  const day = cell.trim();
  if (day.length > LONGEST_VALUE) return "";
  return day
    .replace(/[T ]\d{1,2}:\d{2}.*$/, "")
    .replace(/^(\d{1,2})-([A-Za-z]{3,})-(\d{4})$/, "$1 $2 $3")
    .replace(/^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/, "$1-$2-$3")
    .replace(/^((?:19|20)\d{2})(\d{2})(\d{2})$/, "$1-$2-$3");
};

const dateOf = (cell: string, order: DateOrder) => parseDate(dayPart(cell), order);
const isDate = (cell: string) => !!(dateOf(cell, "dmy") ?? dateOf(cell, "mdy"));

/** Day or month first, or null when every date can be read both ways. */
function provenOrder(cells: string[]): DateOrder | null {
  const dates = cells.map((cell) => dayPart(cell).match(NUMERIC_DATE)).filter((m) => m !== null);
  // The same day either way, or written as in ISO 8601 or with the month's name.
  if (dates.every((m) => m[1] === m[3])) return "dmy";
  const dayFirst = dates.some((m) => m[2] === "." || +m[1] > 12);
  const monthFirst = dates.some((m) => +m[3] > 12);
  return dayFirst === monthFirst ? null : dayFirst ? "dmy" : "mdy";
}

// ---- Columns -------------------------------------------------------------

/** What banks call their columns, folded, best first. */
const NAMES: Record<ColumnRole, string[]> = {
  date: [
    "booking date",
    "buchungstag",
    "buchungsdatum",
    "buchung",
    "posting date",
    "posted date",
    "transaction date",
    "date comptable",
    "date operation",
    "date de l operation",
    "date d operation",
    "fecha operacion",
    "fecha de operacion",
    "fecha contable",
    "islem tarihi",
    "date",
    "datum",
    "fecha",
    "tarih",
    "value date",
    "valutadatum",
    "wertstellung",
    "wertstellungsdatum",
    "valuta",
    "date de valeur",
    "fecha valor",
    "valor tarihi",
  ],
  amount: [
    "betrag",
    "amount",
    "transaction amount",
    "umsatz",
    "montant",
    "importe",
    "tutar",
    "islem tutari",
    "bedrag",
    "importo",
    "value",
  ],
  in: [
    "credit amount",
    "credit",
    "paid in",
    "money in",
    "deposits",
    "gutschrift",
    "gutschriften",
    "haben",
    "abono",
    "abonos",
    "ingreso",
    "ingresos",
    "haber",
    "alacak",
  ],
  out: [
    "debit amount",
    "debit",
    "paid out",
    "money out",
    "withdrawals",
    "lastschrift",
    "lastschriften",
    "belastung",
    "soll",
    "cargo",
    "cargos",
    "gasto",
    "gastos",
    "debe",
    "borc",
  ],
  text: [
    "verwendungszweck",
    "payment reference",
    "remittance information",
    "transaction description",
    "avisierungstext",
    "libelle",
    "libelle operation",
    "concepto",
    "aciklama",
    "description",
    "narrative",
    "details",
    "reference",
    "text",
    "memo",
    "buchungstext",
  ],
  name: [
    "beguenstigter zahlungspflichtiger",
    "name zahlungsbeteiligter",
    "auftraggeber empfanger",
    "zahlungspflichtige r",
    "zahlungspflichtiger",
    "partner name",
    "counterparty name",
    "counterparty",
    "counter party",
    "payer payee",
    "payee",
    "name",
    "contrepartie",
    "ordenante",
    "gonderen",
  ],
  name_out: ["zahlungsempfanger in", "zahlungsempfanger", "beneficiario", "alici"],
  account: [
    "partner iban",
    "kontonummer iban",
    "iban zahlungsbeteiligter",
    "counterparty iban",
    "counterparty account",
    "iban",
  ],
  currency: [
    "currency",
    "wahrung",
    "waehrung",
    "devise",
    "divisa",
    "moneda",
    "para birimi",
    "doviz",
  ],
};

/** The currency that a header names, as in "Betrag (€)", "Amount (EUR)" and "Débit euros". */
function currencyIn(text: string): string | null {
  const sign = text.match(/[€£₺]/)?.[0];
  if (sign) return { "€": "EUR", "£": "GBP", "₺": "TRY" }[sign]!;
  if (/\beuros?\b/i.test(text)) return "EUR";
  const code = text.match(/\b[A-Z]{3}\b/)?.[0];
  return code === "TL" || /\bTL\b/.test(text) ? "TRY" : code ? currencyCode(code) : null;
}

/** A folded header without its currency: "betrag", "gutschrift in chf" to "gutschrift". */
const headerName = (cell: string) =>
  fold(
    cell.replace(/\p{Sc}/gu, " ").replace(/\(?\b(?:[A-Z]{3}|TL|[Ee]uros?)\b\)?\s*$/, ""),
  ).replace(/ in$/, "");

/** A column that only has a name when the money came in: there the payer is the customer. */
const PAYER_ONLY =
  /^(zahlungspflichtige( r|r)?|auftraggeber|payer|payer name|remitter|ordenante|gonderen)$/;

interface Table {
  header: CsvRow | null;
  /** Everything below the header, also what is no booking. */
  rows: CsvRow[];
}

/** Whether a row has a date and a number, as every booking has. */
const looksBooked = ({ cells }: CsvRow) =>
  cells.length > 1 &&
  cells.some(isDate) &&
  cells.some((cell) => !isDate(cell) && bareNumber(cell.trim()) !== null);

/**
 * The bookings of a file and the row that names their columns. Most bookings
 * have as many cells as the others.
 */
function findTable(rows: CsvRow[]): Table | null {
  const widths = new Map<number, number>();
  const sample = rows.slice(0, SAMPLE_ROWS).filter(looksBooked);
  for (const { cells } of sample) widths.set(cells.length, (widths.get(cells.length) ?? 0) + 1);
  const width = [...widths].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0];
  if (!width) return null;

  const first = rows.findIndex((row) => row.cells.length === width && looksBooked(row));
  // Some rows can come between the names and the first booking, such as the old balance.
  let header: CsvRow | null = null;
  for (let i = first - 1; i >= 0 && i >= first - 5 && !header; i--) {
    const { cells } = rows[i];
    const filled = cells.filter((cell) => cell.trim());
    if (Math.abs(cells.length - width) > 1 || filled.length < 2) continue;
    if (filled.some((cell) => isDate(cell) || bareNumber(cell.trim()) !== null)) continue;
    header = rows[i];
  }
  return { header, rows: rows.slice(header ? rows.indexOf(header) + 1 : first) };
}

/** The separator that gives the most bookings with the most cells. */
function findSeparator(text: string): string {
  // A long file repeats itself: its start shows how it is built.
  const start = text.slice(0, 100_000);
  const score = (separator: string) => {
    const table = findTable(csvRows(start, separator));
    if (!table) return 0;
    const width = table.rows[0].cells.length;
    return table.rows.filter((row) => row.cells.length === width).length * (width - 1);
  };
  return SEPARATORS.map((s) => [s, score(s)] as const).sort((a, b) => b[1] - a[1])[0][0];
}

/** Proposes what is in which column, from the names of the columns or else from the cells. */
function suggestColumns(table: Table, width: number): Record<string, ColumnRole> {
  const columns: Record<string, ColumnRole> = {};
  const booked = table.rows.slice(0, SAMPLE_ROWS).filter(looksBooked);
  const cells = (index: number) =>
    booked.map((row) => row.cells[index]?.trim() ?? "").filter(Boolean);
  const mostly = (index: number, test: (cell: string) => boolean) => {
    const all = cells(index);
    return all.length > 0 && all.filter(test).length >= all.length * 0.6;
  };
  const dates = [...Array(width).keys()].filter((i) => mostly(i, isDate));
  const numbers = [...Array(width).keys()].filter(
    (i) => !dates.includes(i) && mostly(i, (cell) => bareNumber(cell) !== null),
  );
  const free = (index: number) => !(index in columns);

  if (table.header) {
    const names = table.header.cells.map(headerName);
    const find = (role: ColumnRole, among?: number[], from = 0) => {
      for (const name of NAMES[role]) {
        const index = names.findIndex(
          (n, i) => n === name && i >= from && free(i) && (!among || among.includes(i)),
        );
        if (index >= 0) return index;
      }
      return -1;
    };
    const put = (role: ColumnRole, index: number) => {
      if (index >= 0) columns[index] = role;
      return index;
    };
    put("date", find("date", dates));
    const amount = put("amount", find("amount", numbers));
    if (amount < 0) {
      // A column can be empty in a file with money in one direction only.
      const [moneyIn, moneyOut] = [find("in"), find("out")];
      if (moneyIn >= 0 && moneyOut >= 0) {
        columns[moneyIn] = "in";
        columns[moneyOut] = "out";
      }
    }
    // Beside the balance there can be a currency of its own, so the one after the amount first.
    if (put("currency", find("currency", undefined, amount + 1)) < 0) {
      put("currency", find("currency"));
    }
    put("text", find("text"));
    put("name", find("name"));
    put("name_out", find("name_out"));
    put("account", find("account"));
  } else {
    if (dates.length) columns[dates[0]] = "date";
    if (numbers.length) columns[numbers[0]] = "amount";
    const longest = [...Array(width).keys()]
      .filter((i) => free(i) && !dates.includes(i) && !numbers.includes(i))
      .map((i) => [i, Math.max(0, ...cells(i).map((cell) => cell.length))] as const)
      .sort((a, b) => b[1] - a[1])[0];
    if (longest?.[1]) columns[longest[0]] = "text";
  }
  return columns;
}

const columnsOf = (columns: Record<string, ColumnRole>, ...roles: ColumnRole[]) =>
  Object.keys(columns)
    .filter((index) => roles.includes(columns[index]))
    .map(Number);

const isComplete = (columns: Record<string, ColumnRole>) =>
  columnsOf(columns, "date").length === 1 &&
  (columnsOf(columns, "amount").length === 1 ||
    (columnsOf(columns, "in").length === 1 && columnsOf(columns, "out").length === 1));

// ---- Look and read -------------------------------------------------------

const noLines = () =>
  new StatementRefused("NO_LINES", "No row with a date and an amount found in this file");

const widthOf = ({ rows }: Table) =>
  Math.max(...rows.slice(0, SAMPLE_ROWS).map((row) => row.cells.length));

function tableOf(text: string, separator: string, header: boolean | undefined): Table {
  const rows = csvRows(text, separator);
  const table = findTable(rows);
  if (!table) throw noLines();
  if (widthOf(table) > MAX_COLUMNS) throw noStatement();
  if (header === false && table.header) {
    return { header: null, rows: rows.slice(rows.indexOf(table.header)) };
  }
  return table;
}

/** Looks at a file: how it is built, what is in it, and what somebody has to say about it. */
export function lookAtCsv(
  text: string,
  encoding: TextEncoding,
  chosen: Partial<CsvLayout> = {},
): CsvLook {
  const separator = chosen.separator ?? findSeparator(text);
  const table = tableOf(text, separator, chosen.header);
  const width = widthOf(table);
  const columns = chosen.columns ?? suggestColumns(table, width);
  const booked = table.rows.filter(looksBooked);
  const cells = (indexes: number[]) =>
    indexes.flatMap((i) => booked.map((row) => row.cells[i]?.trim() ?? "")).filter(Boolean);

  const amounts = columnsOf(columns, "amount", "in", "out");
  const signs = new Set(
    cells(amounts)
      .map((cell) => bareNumber(cell))
      .map((plain) => (plain === null ? null : provenDecimal(plain)))
      .filter((sign) => sign !== null),
  );
  // Whole numbers only: either sign reads them the same.
  const whole = cells(amounts).every((cell) => !/[.,]/.test(cell));
  const decimal = signs.size === 1 ? [...signs][0] : whole ? "." : null;
  const date_order = provenOrder(cells(columnsOf(columns, "date")).filter(isDate));
  const currency = columnsOf(columns, "currency").length
    ? null
    : (amounts.map((i) => currencyIn(table.header?.cells[i] ?? "")).find(Boolean) ??
      currencyIn(cells(amounts)[0] ?? "") ??
      currencyAbove(text, separator, table));

  const layout = {
    encoding,
    separator,
    header: !!table.header,
    columns,
    decimal: chosen.decimal ?? decimal,
    date_order: chosen.date_order ?? date_order,
    currency: chosen.currency ?? currency,
  };
  const questions: LayoutQuestion[] = [];
  if (!isComplete(columns)) questions.push("columns");
  if (!layout.date_order) questions.push("date_order");
  if (!layout.decimal) questions.push("decimal");
  if (!layout.currency && !columnsOf(columns, "currency").length) questions.push("currency");

  return {
    layout,
    questions,
    columns: [...Array(width).keys()].map((index) => ({
      index,
      name: table.header?.cells[index]?.trim() || null,
      samples: cells([index]).slice(0, 3),
    })),
    signature: signatureOf(table, width),
  };
}

/** The currency of the account when it stands above the bookings, as "Währung:";"CHF". */
function currencyAbove(text: string, separator: string, table: Table): string | null {
  const first = (table.header ?? table.rows[0]).line;
  for (const { cells, line } of csvRows(text, separator)) {
    if (line >= first) break;
    if (!NAMES.currency.includes(headerName(cells[0]))) continue;
    // Some write it as a formula, so that Excel keeps it as text: ="CHF".
    const code = currencyCode(cells.slice(1).join(" "));
    if (code) return code;
  }
  return null;
}

const signatureOf = (table: Table, width: number) =>
  table.header ? table.header.cells.map(fold).join("|") : `${width} columns`;

/** Bookings the bank has only noted: they come again, with another day or text, once booked. */
const NOTED =
  /^(umsatz )?(vorgemerkt|pending|en attente|a venir|pendiente|beklemede|bekleyen)( umsatz| transaction)?$/;

/** Reads the bookings of a file by its layout. */
export function readCsv(text: string, layout: CsvLayout): Statement {
  const { columns, decimal, date_order } = layout;
  if (!isComplete(columns)) {
    throw new StatementRefused(
      "BAD_COLUMNS",
      "Choose one column for the date, and one for the amount or two for money in and out",
    );
  }
  const table = tableOf(text, layout.separator, layout.header);
  const one = (role: ColumnRole): number | null => columnsOf(columns, role)[0] ?? null;
  const [date, amount, moneyIn, moneyOut] = [one("date")!, one("amount"), one("in"), one("out")];
  const [name, nameOut, account, currency] = [
    one("name"),
    one("name_out"),
    one("account"),
    one("currency"),
  ];
  const texts = columnsOf(columns, "text");
  const payerOnly = name !== null && PAYER_ONLY.test(headerName(table.header?.cells[name] ?? ""));

  const lines: StatementLine[] = [];
  let pending = 0;
  for (const { cells, line: position } of table.rows) {
    const cell = (index: number | null) =>
      index === null ? "" : (cells[index] ?? "").replace(/\s+/g, " ").trim();
    const day = dateOf(cell(date), date_order);
    const value = signedAmount(
      { amount: cell(amount), in: cell(moneyIn), out: cell(moneyOut) },
      decimal,
    );
    // Words below the last booking, or a row without any money in it.
    if (value === undefined ? !day || !hasAnyAmount(cells) : value === 0) continue;
    if (cells.some((c, i) => !(i in columns) && NOTED.test(fold(c)))) {
      pending++;
      continue;
    }
    const code = currency === null ? layout.currency : currencyCode(currencyWord(cell(currency)));
    const money = value ?? 0;
    const other = money < 0 ? cell(nameOut) || (payerOnly ? "" : cell(name)) : cell(name);
    lines.push({
      position,
      date: day ?? "",
      amount: round2(money),
      currency: code ?? "",
      refs: textsOf(texts.map(cell)),
      name: other || null,
      account: cell(account).replace(/^'/, "") || null,
      bankId: null,
      own: null,
      marks: textsOf(cells.map(markOf)),
      problem: problemOf(day, value, code),
    });
    if (lines.length > MAX_LINES) throw tooManyLines();
  }
  if (!lines.length) throw noLines();
  return { format: "csv", lines, pending };
}

/**
 * A cell as it helps to recognise its booking in another file. The balance
 * beside it can change, and other letters come out when somebody corrects the
 * character set, so neither counts.
 */
const markOf = (cell: string): string | null =>
  isDate(cell) || (bareNumber(cell.trim()) !== null && !/^\d{8,}$/.test(cell.trim()))
    ? null
    : fold(cell.replace(/[^\x20-\x7e]+/g, ""));

const hasAnyAmount = (cells: string[]) =>
  cells.some((cell) => !isDate(cell) && bareNumber(cell.trim()) !== null);

const currencyWord = (cell: string) => currencyIn(cell.toUpperCase()) ?? cell;

const problemOf = (
  day: string | null,
  value: number | undefined,
  currency: string | null,
): LineProblem | null =>
  !day ? "date" : value === undefined ? "amount" : !currency ? "currency" : null;

/** The amount of a row, above 0 for money in, or undefined when there is none to read. */
function signedAmount(
  cells: { amount: string; in: string; out: string },
  decimal: "." | ",",
): number | undefined {
  if (cells.amount) return amountOf(cells.amount, decimal) ?? undefined;
  if (!cells.in && !cells.out) return undefined;
  const moneyIn = cells.in ? amountOf(cells.in, decimal) : 0;
  const moneyOut = cells.out ? amountOf(cells.out, decimal) : 0;
  if (moneyIn === null || moneyOut === null) return undefined;
  // Money out has a minus in some files, although it has a column of its own.
  return moneyIn - Math.abs(moneyOut);
}
