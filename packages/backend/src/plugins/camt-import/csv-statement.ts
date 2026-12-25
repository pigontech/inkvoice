// The CSV files of banks have nothing in common but the rows: every bank has
// its own columns, names, decimal sign, order of day and month, and often a
// letterhead above and a disclaimer below. So the file is looked at first, a
// layout is proposed, and the user confirms or corrects it once. Files with
// the same header row are then read the same way.

import { type CsvRow, csvRows } from "../../utils/csv-parser";
import { bareDate, columnDecimal, type DateOrder, parseDate } from "../../utils/csv-values";
import { round2 } from "../../utils/currency";
import { currencyCode } from "../../utils/currency-code";
import { plainLetters } from "../../utils/plain-letters";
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
  // Which way the money of "amount" went: "Af" and "Bij", "S" and "H", "CR" and "DB".
  "sign",
  "text",
  "name",
  "name_out",
  "account",
  "currency",
] as const;
export type ColumnRole = (typeof COLUMN_ROLES)[number];
export type { DateOrder };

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
  plainLetters(text)
    .replaceAll("ß", "ss")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** What can stand beside a number: a sign such as €, or a code. */
const CURRENCY = /^([-+−(]?\s*)(\p{Sc}|[A-Z]{2,3})|(\p{Sc}|[A-Z]{2,3})(\s*[-)]?)$/u;
const CURRENCY_CODES = new Set([...Intl.supportedValuesOf("currency"), "TL"]);

/** The way the money went behind its amount: "1,250.50 CR", "800.00DB". */
const WAY_BEHIND = /(?<=\d)\s?\(?(CR|DR|DB)\.?\)?$/i;

/** The number in a cell without its currency and spaces, or null when it is something else. */
function bareNumber(cell: string): string | null {
  if (cell.length > LONGEST_VALUE) return null;
  const plain = cell
    .replace(WAY_BEHIND, "")
    .replace(CURRENCY, (all, before = "", first, last, after = "") => {
      const word = first ?? last;
      return /[A-Z]/.test(word) && !CURRENCY_CODES.has(word) ? all : before + after;
    })
    .replace(/[\s'’]/g, "")
    .replace("−", "-");
  return /^[+-]?\(?[\d.,]*\d[\d.,]*\)?-?$/.test(plain) ? plain : null;
}

/** Whether an amount says itself that the money went out. */
function isNegative(cell: string): boolean {
  const way = cell.match(WAY_BEHIND)?.[1];
  return way ? !/^c/i.test(way) : /^-|-$|^[+-]?\(/.test(bareNumber(cell) ?? "");
}

/** The amount in a cell. The decimal sign belongs to the file: 1.250 is 1250 where it is a comma. */
export function amountOf(cell: string, decimal: "." | ","): number | null {
  const plain = bareNumber(cell.trim());
  if (plain === null) return null;
  const thousands = decimal === "." ? "," : ".";
  const [whole, cents = "", ...more] = plain.replace(/[+()-]/g, "").split(decimal);
  if (more.length || cents.includes(thousands)) return null;
  // The first group can be short, the others have three digits (two in India).
  if (!/^\d*$/.test(whole) && !/^\d{1,3}([.,]\d{2,3})*[.,]\d{3}$/.test(whole)) return null;
  const amount = Number(`${whole.replaceAll(thousands, "") || "0"}.${cents || "0"}`);
  return isNegative(cell.trim()) ? -amount : amount;
}

const words = (text: string) => new Set(text.split(" "));
const MONEY_OUT = words(
  "s soll d dr db dt debit debet debito dbit af out outflow charge lastschrift belastung cargo debe dare borc",
);
const MONEY_IN = words(
  "h haben c cr k ct credit credito crdt kredit bij in inflow deposit gutschrift abono haber avere alacak",
);

/** What a cell beside the amount says: -1 for money out, 1 for money in, null for any other word. */
function wayOf(cell: string, header = ""): -1 | 1 | null {
  const word = fold(cell);
  if (/^[-\u2212\u2013]$/.test(cell) || MONEY_OUT.has(word)) return -1;
  if (cell === "+" || MONEY_IN.has(word)) return 1;
  // Borç and alacak, but only below those names.
  if (!/^[ab]$/.test(word) || !/\b(borc|alacak|b a)\b/.test(fold(header))) return null;
  return word === "b" ? -1 : 1;
}

const NUMERIC_DATE = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{2}|\d{4})$/;

const dateOf = (cell: string, order: DateOrder) =>
  cell.trim().length > LONGEST_VALUE ? null : parseDate(cell, order);
const isDate = (cell: string) => !!(dateOf(cell, "dmy") ?? dateOf(cell, "mdy"));

/** Day or month first, or null when every date can be read both ways. */
function provenOrder(cells: string[]): DateOrder | null {
  const dates = cells.map((cell) => bareDate(cell).match(NUMERIC_DATE)).filter((m) => m !== null);
  // The same day either way, or written as in ISO 8601 or with the month's name.
  if (dates.every((m) => m[1] === m[3])) return "dmy";
  const dayFirst = dates.some((m) => m[2] === "." || +m[1] > 12);
  const monthFirst = dates.some((m) => +m[3] > 12);
  return dayFirst === monthFirst ? null : dayFirst ? "dmy" : "mdy";
}

// ---- Columns -------------------------------------------------------------

/** What banks call their columns, folded, best first. */
const NAMES: Record<Exclude<ColumnRole, "sign">, string[]> = {
  date: [
    "booking date",
    "buchungstag",
    "buchungsdatum",
    "buchung",
    "posting date",
    "posted date",
    "transaction date",
    "date processed",
    "transactiedatum",
    "boekdatum",
    "date comptable",
    "date operation",
    "date de l operation",
    "date d operation",
    "dateop",
    "data contabile",
    "data operazione",
    "fecha operacion",
    "fecha de operacion",
    "fecha contable",
    "islem tarihi",
    "date",
    "datum",
    "fecha",
    "data",
    "tarih",
    "tarih saat",
    "date completed",
    "completed date",
    "finished on",
    "value date",
    "valutadatum",
    "wertstellung",
    "wertstellungsdatum",
    "valuta",
    "date de valeur",
    "fecha valor",
    "valor tarihi",
    "created",
    "created on",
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
    "valor",
    "gross",
    "brutto",
    "brut",
  ],
  in: [
    "credit amount",
    "credit",
    "paid in",
    "money in",
    "deposits",
    "deposit",
    "inflow",
    "gutschrift",
    "gutschriften",
    "haben",
    "abono",
    "abonos",
    "ingreso",
    "ingresos",
    "haber",
    "alacak",
    "accrediti",
    "entrate",
    "avere",
  ],
  out: [
    "debit amount",
    "debit",
    "paid out",
    "money out",
    "withdrawals",
    "withdrawal",
    "outflow",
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
    "debet",
    "addebiti",
    "uscite",
    "dare",
  ],
  text: [
    "verwendungszweck",
    "vorgang verwendungszweck",
    "buchungs details",
    "payment reference",
    "remittance information",
    "transaction description",
    "transaction details",
    "avisierungstext",
    "libelle",
    "libelle operation",
    "concepto",
    "aciklama",
    "mededelingen",
    "omschrijving",
    "omschrijving 1",
    "descrizione",
    "causale",
    "description",
    "description 1",
    "beschreibung",
    "beschreibung1",
    "narrative",
    "narration",
    "particulars",
    "details",
    "reference",
    "text",
    "memo",
    "buchungstext",
    "label",
  ],
  name: [
    "beguenstigter zahlungspflichtiger",
    "name zahlungsbeteiligter",
    "auftraggeber empfanger",
    "beguenstigter auftraggeber",
    "begunstigter auftraggeber",
    "empfanger zahlungspflichtiger",
    "zahlungspflichtige r",
    "zahlungspflichtiger",
    "partner name",
    "partnername",
    "counterparty name",
    "counterparty",
    "counter party",
    "payer payee",
    "payer name",
    "payee",
    "naam tegenpartij",
    "naam omschrijving",
    "tegenrekeninghouder",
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
    "iban kontonummer",
    "tegenrekening",
    "tegenrekening iban bban",
    "tegenrekeningnummer",
    "rekeningnummer tegenpartij",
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
    "munt",
    "valutacode",
    "payment currency",
  ],
};

/** Texts beside the best one, where the number of the invoice can be as well. */
const MORE_TEXTS = [
  "reference",
  "payment reference",
  "invoice number",
  "note",
  "notes",
  "comment",
  "bank description",
  "original description",
  "description 2",
  "beschreibung2",
  "beschreibung3",
  "omschrijving 2",
  "omschrijving 3",
  "vrije mededeling",
  "betalingskenmerk",
  "descrizione estesa",
  "descrizione completa",
  "zahlungszweck",
];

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

/** Bookings the bank has only noted: they come again, with another day or text, once booked. */
const NOTED =
  /^(umsatz )?(vorgemerkt|pending|en attente|a venir|pendiente|beklemede|bekleyen)( umsatz| transaction)?$/;
const isNoted = (cell: string) => NOTED.test(fold(cell));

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
  // Some rows can come between the names and the first booking, such as the old
  // balance, and any number that the bank has only noted.
  const isHeader = ({ cells }: CsvRow) => {
    const filled = cells.filter((cell) => cell.trim());
    return (
      Math.abs(cells.length - width) <= 1 &&
      filled.length > 1 &&
      !filled.some((cell) => isDate(cell) || bareNumber(cell.trim()) !== null)
    );
  };
  const above = rows
    .slice(0, first)
    .filter(({ cells }) => !(cells.some(isNoted) && hasAnyAmount(cells)));
  const header = above.slice(-5).findLast(isHeader) ?? null;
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

const IBAN = /^[A-Z]{2}\d{2}[A-Z\d ]{11,}$/;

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
  const all = [...Array(width).keys()];
  const dates = all.filter((i) => mostly(i, isDate));
  const numbers = all.filter(
    (i) => !dates.includes(i) && mostly(i, (cell) => bareNumber(cell) !== null),
  );
  const free = (index: number) => !(index in columns);
  const put = (role: ColumnRole, index = -1) => {
    if (index >= 0) columns[index] = role;
    return index;
  };
  /** A column that says which way the money went, when the amounts don't say it. */
  const putSign = (amount: number) => {
    const signed = (row: CsvRow) => looksBooked(row) && isNegative(row.cells[amount]?.trim() ?? "");
    if (amount < 0 || table.rows.some(signed)) return;
    const ways = all.map(
      (i) => new Set(free(i) ? cells(i).map((cell) => wayOf(cell, table.header?.cells[i])) : []),
    );
    const signs = all.filter((i) => ways[i].size > 0 && !ways[i].has(null));
    put("sign", signs.find((i) => ways[i].size === 2) ?? signs[0]);
  };
  const putLongestText = () => {
    const longest = all
      .filter((i) => free(i) && !dates.includes(i) && !numbers.includes(i))
      .map((i) => [i, cells(i).filter((cell) => !IBAN.test(cell))] as const)
      .map(([i, texts]) => [i, Math.max(0, ...texts.map((text) => text.length))] as const)
      .sort((a, b) => b[1] - a[1])[0];
    if (longest?.[1]) put("text", longest[0]);
  };

  if (!table.header) {
    put("date", dates[0]);
    const amount = put(
      "amount",
      numbers.find((i) => cells(i).some(isNegative)) ??
        numbers.find((i) => cells(i).some((cell) => /[.,]\d{2}$/.test(bareNumber(cell) ?? ""))) ??
        numbers[0],
    );
    putSign(amount);
    putLongestText();
    return columns;
  }

  const names = table.header.cells.map(headerName);
  const find = (role: keyof typeof NAMES, among = all) => {
    for (const name of NAMES[role]) {
      const index = names.findIndex((n, i) => n === name && free(i) && among.includes(i));
      if (index >= 0) return index;
    }
    return -1;
  };
  put("date", find("date", dates));
  let amount = put("amount", find("amount", numbers));
  if (amount < 0) {
    // A column can be empty in a file with money in one direction only.
    const [moneyIn, moneyOut] = [find("in"), find("out")];
    if (moneyIn >= 0 && moneyOut >= 0) {
      put("in", moneyIn);
      put("out", moneyOut);
    } else {
      // Some banks only write the currency above it: "CAD$".
      const isCurrency = (i: number) => !names[i] && currencyIn(table.header!.cells[i] ?? "");
      amount = put("amount", numbers.find(isCurrency));
    }
  }
  putSign(amount);
  // Beside the balance there can be a currency of its own, so the one after the amount first.
  const behind = all.filter((i) => i > amount);
  if (put("currency", find("currency", behind)) < 0) put("currency", find("currency"));
  put("name", find("name"));
  put("name_out", find("name_out"));
  put("account", find("account"));
  // One that is empty in this file can say something in the next one, which is read the same way.
  let text = -1;
  do text = put("text", find("text"));
  while (text >= 0 && !cells(text).length);
  for (const i of all) if (free(i) && MORE_TEXTS.includes(names[i])) put("text", i);
  if (!all.some((i) => columns[i] === "text" && cells(i).length)) putLongestText();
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
  const numbers = cells(amounts);
  const proven = columnDecimal(numbers.map(bareNumber).filter((plain) => plain !== null));
  // Whole numbers only: either sign reads them the same.
  const whole = numbers.every((cell) => !/[.,]/.test(cell));
  const decimal = proven ?? (whole ? "." : null);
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
  const sign = amount === null ? null : one("sign");
  const texts = columnsOf(columns, "text");
  const payerOnly = name !== null && PAYER_ONLY.test(headerName(table.header?.cells[name] ?? ""));

  const wayIn = (cells: string[]) => wayOf(cells[sign!].trim(), table.header?.cells[sign!]);
  const isSaid = ({ cells }: CsvRow) => sign !== null && !!cells[sign]?.trim();
  const said = new Set(
    table.rows.filter((row) => isSaid(row) && looksBooked(row)).map((row) => wayIn(row.cells)),
  );
  // Some banks only write "CR" beside money in: nothing there is money out.
  const [only] = said.size === 1 ? said : [];
  const unsaid = only ? (-only as -1 | 1) : null;

  const lines: StatementLine[] = [];
  let pending = 0;
  for (const row of table.rows) {
    const { cells, line: position } = row;
    const cell = (index: number | null) =>
      index === null ? "" : (cells[index] ?? "").replace(/\s+/g, " ").trim();
    const day = dateOf(cell(date), date_order);
    const value = signedAmount(
      { amount: cell(amount), in: cell(moneyIn), out: cell(moneyOut) },
      decimal,
      sign === null ? undefined : isSaid(row) ? wayIn(cells) : unsaid,
    );
    // Words below the last booking, or a row without any money in it.
    if (value === undefined ? !day || !hasAnyAmount(cells) : value === 0) continue;
    if (cells.some((c, i) => (i === date || !(i in columns)) && isNoted(c))) {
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

/**
 * The amount of a row, above 0 for money in, or undefined when there is none to
 * read. `way` is what another column says, null when nobody can tell.
 */
function signedAmount(
  cells: { amount: string; in: string; out: string },
  decimal: "." | ",",
  way?: -1 | 1 | null,
): number | undefined {
  if (cells.amount) {
    const amount = amountOf(cells.amount, decimal);
    if (!amount || way === undefined) return amount ?? undefined;
    return way ? way * Math.abs(amount) : undefined;
  }
  if (!cells.in && !cells.out) return undefined;
  const moneyIn = cells.in ? amountOf(cells.in, decimal) : 0;
  const moneyOut = cells.out ? amountOf(cells.out, decimal) : 0;
  if (moneyIn === null || moneyOut === null) return undefined;
  // Money out has a minus in some files, although it has a column of its own.
  return moneyIn - Math.abs(moneyOut);
}
