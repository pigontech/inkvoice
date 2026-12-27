import { getDb } from "../database/connection";
import type { FieldValue } from "../types/custom-field";
import { suggestMapping } from "../utils/csv-mapping";
import { cellAt } from "../utils/csv-parser";
import { type DateRead, detectDateOrder, parseAmount, parseDate } from "../utils/csv-values";
import { round2 } from "../utils/currency";
import { currencyCode } from "../utils/currency-code";
import { latestToday } from "../utils/date";
import { plainLetters } from "../utils/plain-letters";
import { nameKey } from "../utils/search-text";
import { calculateInvoiceTotals } from "../utils/tax-calculator";
import { numberReaders, readDateOrder } from "./csv-reader";
import {
  type FieldColumn,
  fieldReader,
  numberFieldColumns,
  suggestFieldColumns,
} from "./custom-field-csv";
import * as customerService from "./customer.service";
import * as invoiceService from "./invoice.service";
import { knownInvoiceExport } from "./invoice-import-formats";
import { BY_SYSTEM } from "./invoice-paid";
import * as paymentService from "./payment.service";
import { writeOffInvoice } from "./write-off.service";

export { detectDateOrder, parseAmount, parseDate };

// Import invoice history from another invoicing app's CSV export. The caller
// maps CSV columns to the fields below (the preview suggests a mapping: the
// exact one for Harvest and FreshBooks, else from the header names Wave,
// Invoice Ninja and others use). A file may hold one row per invoice or one
// row per line item: rows that share an invoice number become one invoice.
//
// Imported invoices keep their original number, dates and status. Nothing is
// emailed and no webhook fires. An invoice number that already exists is
// skipped, so the same file can be imported twice safely.

export const INVOICE_IMPORT_FIELDS = [
  "invoice_number",
  "customer_name",
  "customer_email",
  "issue_date",
  "due_date",
  "status",
  "currency",
  "item_name",
  "description",
  "quantity",
  "unit_price",
  "tax_rate",
  "line_discount",
  "line_discount_percent",
  "line_tax",
  "line_tax_2",
  "line_total",
  "subtotal",
  "discount",
  "tax",
  "tax_2",
  "total",
  "amount_paid",
  "balance",
  "paid_date",
  "notes",
] as const;
export type InvoiceImportField = (typeof INVOICE_IMPORT_FIELDS)[number];

export const REQUIRED_INVOICE_IMPORT_FIELDS: InvoiceImportField[] = [
  "invoice_number",
  "customer_name",
  "issue_date",
];

type Row = Partial<Record<InvoiceImportField, string>>;

const NUMBER_FIELDS = [
  "quantity",
  "unit_price",
  "tax_rate",
  "line_discount",
  "line_discount_percent",
  "line_tax",
  "line_tax_2",
  "line_total",
  "subtotal",
  "discount",
  "tax",
  "tax_2",
  "total",
  "amount_paid",
  "balance",
] as const satisfies InvoiceImportField[];
type NumberField = (typeof NUMBER_FIELDS)[number];
type Numbers = Record<NumberField, number | null>;

/** No rate has thousands: 8.875 and 9,975 are below ten. */
const PERCENT_FIELDS: NumberField[] = ["tax_rate", "line_discount_percent"];

interface ImportRecord {
  row: number;
  data: Row;
  numbers: Numbers;
}

interface PlannedItem {
  description: string;
  quantity: number;
  unit_price: number;
  tax_rate: number;
}

export interface PlannedInvoice {
  row: number;
  invoice_number: string;
  customer_name: string;
  customer_email: string | null;
  customer_exists: boolean;
  issue_date: string;
  due_date: string | null;
  status: "draft" | "sent" | "paid" | "partially_paid" | "void";
  currency: string | null;
  notes: string | null;
  custom_fields: Record<string, FieldValue>;
  items: PlannedItem[];
  discount: Discount | null;
  total: number;
  amount_paid: number;
  paid_date: string | null;
  /** The day of the write-off when the other app closed it without the money: the open rest is a bad debt. */
  written_off_at: string | null;
}

interface Discount {
  type: "percentage" | "amount";
  value: number;
}

export interface ImportPlan {
  invoices: PlannedInvoice[];
  skipped_existing: string[];
  errors: { row: number; reason: string }[];
  new_customers: number;
  /** Partly paid in the file, which does not say how much: they come in as unpaid. */
  paid_amount_unknown: string[];
  /** What the file calls a status and no list here knows: these come in as unpaid too. */
  unknown_statuses: string[];
  date_read: DateRead | null;
}

// ---- Suggested mapping ---------------------------------------------------

// Header names, lowercased with punctuation folded to spaces. Invoice Ninja
// v5's names come from its export code (app/Export/CSV); Harvest's and
// FreshBooks' are in invoice-import-formats.ts. The person checks the mapping
// before importing.
const HEADER_ALIASES: Record<InvoiceImportField, string[]> = {
  invoice_number: [
    "invoice invoice number",
    "invoice number",
    "invoice no",
    "invoice",
    "invoice id",
    "number",
    "rechnungsnummer",
    "rechnungs nr",
    "re nr",
    "belegnummer",
    "numero de facture",
    "n facture",
    "n de facture",
    "facture",
    "numero de factura",
    "n factura",
    "n de factura",
    "factura",
    "fatura no",
    "fatura numarasi",
  ],
  customer_name: [
    "client name",
    "client",
    "customer name",
    "customer",
    "organization",
    "company",
    "contact name",
    "kunde",
    "kundenname",
    "firma",
    "nom du client",
    "societe",
    "cliente",
    "nombre del cliente",
    "empresa",
    "musteri",
    "musteri adi",
  ],
  customer_email: [
    "client email",
    "customer email",
    "contact email",
    "email",
    "e mail",
    "correo electronico",
    "e posta",
  ],
  issue_date: [
    "invoice date",
    "issue date",
    "date issued",
    "issued date",
    "issued",
    "create date",
    "invoiced at",
    "date",
    "rechnungsdatum",
    "belegdatum",
    "datum",
    "date de facture",
    "date d emission",
    "fecha de factura",
    "fecha de emision",
    "fecha",
    "fatura tarihi",
    "duzenleme tarihi",
  ],
  due_date: [
    "invoice due date",
    "due date",
    "date due",
    "due at",
    "due",
    "falligkeitsdatum",
    "fallig am",
    "zahlungsziel",
    "echeance",
    "date d echeance",
    "vencimiento",
    "fecha de vencimiento",
    "vade tarihi",
  ],
  status: ["invoice status", "status", "statut", "estado", "durum"],
  currency: [
    "client currency",
    "currency code",
    "currency",
    "wahrung",
    "devise",
    "moneda",
    "para birimi",
  ],
  item_name: ["item name", "artikel", "article", "producto", "urun"],
  description: [
    "item notes",
    "item description",
    "line description",
    "description",
    "item",
    "beschreibung",
    "position",
    "bezeichnung",
    "designation",
    "descripcion",
    "concepto",
    "aciklama",
  ],
  quantity: [
    "item quantity",
    "quantity",
    "qty",
    "hours",
    "menge",
    "anzahl",
    "quantite",
    "qte",
    "cantidad",
    "miktar",
    "adet",
  ],
  unit_price: [
    "item cost",
    "item unit price",
    "unit price",
    "rate",
    "price",
    "einzelpreis",
    "stuckpreis",
    "prix unitaire",
    "precio unitario",
    "birim fiyat",
    "birim fiyati",
  ],
  tax_rate: [
    "item tax rate 1",
    "item tax rate",
    "tax rate",
    "steuersatz",
    "ust satz",
    "taux tva",
    "taux de tva",
    "iva",
    "kdv orani",
  ],
  line_discount: ["line discount"],
  line_discount_percent: ["line discount percent"],
  line_tax: ["line tax"],
  line_tax_2: ["line tax 2"],
  line_total: ["line total", "zeilensumme", "total ligne", "total linea", "satir toplami"],
  subtotal: [
    "invoice subtotal",
    "subtotal",
    "sub total",
    "net amount",
    "zwischensumme",
    "nettobetrag",
    "sous total",
    "total ht",
    "subtotal neto",
    "ara toplam",
  ],
  discount: ["discount", "rabatt", "remise", "descuento", "indirim"],
  tax: [
    "invoice tax amount",
    "tax amount",
    "taxes",
    "tax total",
    "tax",
    "steuerbetrag",
    "montant tva",
    "impuestos",
    "kdv tutari",
  ],
  tax_2: ["tax 2"],
  total: [
    "invoice amount",
    "invoice total",
    "amount invoiced",
    "total amount",
    "total",
    "amount",
    "gesamtbetrag",
    "bruttobetrag",
    "rechnungsbetrag",
    "summe",
    "total ttc",
    "montant total",
    "importe total",
    "genel toplam",
  ],
  amount_paid: [
    "invoice paid to date",
    "paid to date",
    "amount paid",
    "paid amount",
    "paid",
    "bezahlter betrag",
    "bezahlt",
    "montant paye",
    "importe pagado",
    "odenen tutar",
  ],
  balance: ["balance", "offener betrag", "solde", "reste a payer", "saldo", "bakiye"],
  paid_date: [
    "paid date",
    "date paid",
    "payment date",
    "paid at",
    "zahlungsdatum",
    "bezahlt am",
    "date de paiement",
    "fecha de pago",
    "odeme tarihi",
  ],
  notes: [
    "invoice public notes",
    "notes",
    "subject",
    "memo",
    "notizen",
    "bemerkungen",
    "remarques",
    "notas",
    "notlar",
  ],
};

/** Column index to field, for headers that match a known name. Each field
 *  goes to one column, and each column gets the field it names most exactly. */
export function suggestInvoiceImportMapping(
  headers: string[],
): Record<string, InvoiceImportField | FieldColumn> {
  const known = knownInvoiceExport(headers) ?? suggestMapping(headers, HEADER_ALIASES);
  return suggestFieldColumns("document", headers, known);
}

// ---- Value parsing -------------------------------------------------------

// What invoicing apps call a status in the app's languages, in plain letters and
// with a space for "-" and "_". The first that fits counts: "partially paid"
// holds "paid", and so does "not paid". Only what surely means it is in here,
// the dry run names every other word.
const STATUS_WORDS: [PlannedInvoice["status"], RegExp][] = [
  ["draft", /draft|entwurf|brouillon|borrador|taslak/],
  ["partially_paid", /partial|\bpart(ly)? paid|\bin part\b|\bdeposit paid/],
  ["partially_paid", /\bteil|\bangezahlt|partiel|\ben partie\b|parcial|\ben parte\b|\bkism[ie]/],
  ["void", /void|cancel|deleted|writ(e|ten) ?off|reversed|uncollectible/],
  ["void", /storn|abgebrochen|geloscht|uneinbringlich|annul|abandon|supprim|irrecouvrable/],
  ["void", /anulad|eliminad|incobrable|iptal|\bsilin(di|mis)\b/],
  ["paid", /^(auto ?|over|fully |marked as )?paid\b|^(closed|deposited)$|^completed?\b/],
  ["paid", /^((voll|vollstandig|komplett|ganz) |uber)?(be|ge)zahlt\b|^(aus|be)glichen\b/],
  // "Solde" alone or with more words is a balance, so "soldée" has to stand alone.
  ["paid", /^((entierement|integralement) )?(pay|regl|acquitt|encaiss)ee?s?\b|^soldee?s?$/],
  ["paid", /^((totalmente|completamente) )?(pag|cobr|liquid|sald)ad[oa]s?\b/],
  // An invoice that is "kapalı" was paid, one that is "açık" was not.
  ["paid", /^(tama(mi|men) )?(odendi|odenmis|tahsil edil(di|mis))\b|^kapa(li|ndi)\b/],
  ["sent", /open|sent\b|unpaid|\bnot .*paid|outstanding|due\b|\blate\b|viewed|pending|awaiting/],
  ["sent", /issued|approved|delivered|disputed|submitted|authori[sz]ed|\bretry|failed/],
  ["sent", /offen|unbezahlt|\bnicht .*zahlt|fallig|mahn|sendet|schickt|ausstehend/],
  ["sent", /impaye|\bnon (pay|regl|encaiss|sold)|\ba (payer|regler|encaisser)\b|attente/],
  ["sent", /envoye|retard|\bechue?\b|\bemise?\b|finalise|\bvalidee?\b/],
  ["sent", /pendiente|impagad|\b(no|sin|por) (pag|cobr)|vencid|enviad|emitid|abiert|atrasad/],
  ["sent", /odenme|odenecek|tahsil edil(me|ecek)|bekl|gonderil|gecik|vadesi|\bacik\b/],
];

/** An exported status to the nearest Inkvoice status, null for a word that is none. */
export function mapStatus(text: string): PlannedInvoice["status"] | null {
  const plain = plainLetters(text)
    .replace(/[-_\s]+/g, " ")
    .trim();
  return STATUS_WORDS.find(([, words]) => words.test(plain))?.[0] ?? null;
}

// ---- Amounts -------------------------------------------------------------

const roundTo = (n: number, decimals: number) => Number(n.toFixed(decimals));

/** An amount and the taxes on it, each rounded to the cent. */
interface TaxedAmount {
  net: number;
  taxes: number[];
}

const amountsOf = (...amounts: (number | null)[]) =>
  amounts.map((amount) => amount ?? 0).filter((amount) => amount !== 0);

const sumOf = (amounts: number[]) => round2(amounts.reduce((sum, amount) => sum + amount, 0));

/**
 * Finds the tax rate behind an amount of tax. A small line fits many rates (3
 * cents on 0.50 may be 5, 6 or 7 %), so the rates of the file's larger amounts
 * come first, then the roundest one. Two taxes on one line become one rate.
 */
function taxRateFinder(amounts: TaxedAmount[]): (amount: TaxedAmount) => number {
  const known: number[] = [];
  const find = (net: number, tax: number): number => {
    if (net <= 0 || tax <= 0) return 0;
    // The tax is rounded to the cent, and `net` may be a cent off: a share of a discount is.
    const fits = (rate: number) =>
      Math.abs((net * rate) / 100 - tax) <= 0.005 + rate / 10000 + 1e-6;
    const exact = (tax / net) * 100;
    // Steps of 0.025 cover the rates with three decimals: 9.975 % and 8.875 %.
    const rounded = [1, 0.5, 0.1, 0.025, 0.01, 0.001, 0.0001].map((step) =>
      roundTo(Math.round(exact / step) * step, 4),
    );
    const rate = known.find(fits) ?? rounded.find(fits) ?? rounded[6];
    return rate > 100 ? 0 : rate;
  };
  for (const { net, taxes } of [...amounts].sort((a, b) => b.net - a.net)) {
    for (const tax of taxes) {
      const rate = find(net, tax);
      if (rate > 0 && !known.includes(rate)) known.push(rate);
    }
  }
  return ({ net, taxes }) =>
    roundTo(
      taxes.reduce((sum, tax) => sum + find(net, tax), 0),
      4,
    );
}

/** One row's line item, before its tax rate is known. */
interface ReadLine {
  description: string;
  quantity: number;
  unit_price: number;
  gross: number;
  /** What its own discount leaves of `gross`. */
  net: number;
  percent: number;
  tax_rate: number | null;
  taxes: number[];
  /** The total in the file, with or without the tax. */
  total: number | null;
}

/** The line item on a row, null when the row has none, or what is wrong with it. */
function readLine(data: Row, numbers: Numbers): ReadLine | string | null {
  const price = numbers.unit_price;
  const text = [data.item_name, data.description].filter(Boolean).join("\n");
  if (price === null) return text ? `Line "${text}" has no unit price` : null;
  const quantity = numbers.quantity ?? 1;
  const gross = round2(quantity * price);
  const percent = numbers.line_discount_percent ?? 0;
  const discount = Math.abs(numbers.line_discount ?? 0);
  return {
    description: text || "Item",
    quantity,
    unit_price: price,
    gross,
    net: round2(gross * (1 - percent / 100) - discount),
    percent,
    tax_rate: numbers.tax_rate,
    taxes: amountsOf(numbers.line_tax, numbers.line_tax_2),
    total: numbers.line_total,
  };
}

/** Lines and a discount as createInvoice takes them, and the total they come to. */
interface Priced {
  items: PlannedItem[];
  discount: Discount | null;
  computed: number;
}

function priced(items: PlannedItem[], discount: Discount | null): Priced {
  const { total } = calculateInvoiceTotals(items, discount?.type, discount?.value);
  return { items, discount, computed: total };
}

/** How far the lines may be from the file's total: another app rounds in its own way. */
const tolerance = (total: number) => 0.05 + Math.abs(total) * 0.001;

// ---- Planning ------------------------------------------------------------

/** An invoice's own net and tax, from a file that has no line items. */
function headerTax({ tax, tax_2, total, subtotal }: Numbers): TaxedAmount | null {
  const taxes = amountsOf(tax, tax_2);
  const net = total !== null ? round2(total - sumOf(taxes)) : subtotal;
  return taxes.length > 0 && net !== null ? { net, taxes } : null;
}

/** Reads the numbers of a file's records. `columns` are those of NUMBER_FIELDS, and then any other. */
function numbersOf(records: Row[], columns: string[][]): Numbers[] {
  const readers = numberReaders(columns);
  const read = (field: NumberField, cell = "") =>
    PERCENT_FIELDS.includes(field)
      ? parseAmount(cell, cell.includes(",") ? "," : ".")
      : readers[NUMBER_FIELDS.indexOf(field)](cell);
  return records.map(
    (data) =>
      Object.fromEntries(
        NUMBER_FIELDS.map((field) => [field, read(field, data[field])]),
      ) as Numbers,
  );
}

export function planInvoiceImport(
  headers: string[],
  rows: string[][],
  mapping: Record<string, InvoiceImportField | FieldColumn>,
): ImportPlan {
  const fieldByIndex = headers.map((_, i) => {
    const field = mapping[String(i)];
    return INVOICE_IMPORT_FIELDS.find((known) => known === field) ?? null;
  });
  const cells = rows.map((r) => {
    const data: Row = {};
    fieldByIndex.forEach((field, col) => {
      const v = cellAt(r, col);
      if (field && v && data[field] === undefined) data[field] = v;
    });
    return data;
  });
  const columns = NUMBER_FIELDS.map((field) => cells.map((data) => data[field] ?? ""));
  const numbers = numbersOf(cells, [...columns, ...numberFieldColumns("document", rows, mapping)]);
  const records: ImportRecord[] = cells.map((data, i) => ({
    row: i + 2,
    data,
    numbers: numbers[i],
  }));
  const readFields = fieldReader("document", rows, mapping, columns);

  const dateValues = records.flatMap((r) =>
    [r.data.issue_date, r.data.due_date, r.data.paid_date].filter((v): v is string => !!v),
  );
  const { order, date_read } = readDateOrder(dateValues);

  const errors: ImportPlan["errors"] = [];
  const groups = new Map<string, ImportRecord[]>();
  for (const rec of records) {
    if (Object.keys(rec.data).length === 0) continue; // blank line
    const number = rec.data.invoice_number;
    // A total or section row (no number, no customer) is not an invoice.
    if (!number && !rec.data.customer_name) continue;
    if (!number) {
      errors.push({ row: rec.row, reason: "Missing invoice number" });
      continue;
    }
    const list = groups.get(number);
    if (list) list.push(rec);
    else groups.set(number, [rec]);
  }

  // The tax rates behind the amounts, over the whole file.
  const lineOf = new Map<Row, ReturnType<typeof readLine>>();
  const taxed: TaxedAmount[] = [];
  for (const { data, numbers } of records) {
    const line = readLine(data, numbers);
    lineOf.set(data, line);
    // The tax of a line is on what the invoice's own discount leaves of it.
    if (line && typeof line !== "string" && line.tax_rate === null && !numbers.discount) {
      taxed.push(line);
    }
    const totals = headerTax(numbers);
    if (totals) taxed.push(totals);
  }
  const rateOf = taxRateFinder(taxed);

  const db = getDb();
  const numberExists = db.prepare(
    "SELECT 1 FROM invoices WHERE invoice_number = ? AND deleted_at IS NULL",
  );
  const customerIds = customerService.customerIdsByName();

  const invoices: PlannedInvoice[] = [];
  const skipped: string[] = [];
  const newCustomers = new Set<string>();
  const paidAmountUnknown: string[] = [];
  const unknownStatuses = new Set<string>();

  for (const [number, recs] of groups) {
    const first = recs[0];
    const head = first.data;
    const fail = (reason: string) =>
      errors.push({ row: first.row, reason: `${number}: ${reason}` });

    if (numberExists.get(number)) {
      skipped.push(number);
      continue;
    }
    const customer = head.customer_name;
    if (!customer) {
      fail("Missing customer name");
      continue;
    }
    const issueDate = parseDate(head.issue_date, order);
    if (!issueDate) {
      fail(head.issue_date ? `Unreadable issue date "${head.issue_date}"` : "Missing issue date");
      continue;
    }

    const other = recs.find(
      (r) => r.data.customer_name && nameKey(r.data.customer_name) !== nameKey(customer),
    );
    if (other) {
      fail(`The number belongs to two customers, ${customer} and ${other.data.customer_name}`);
      continue;
    }
    const currency = head.currency
      ? (currencyCode(head.currency) ?? currencyCode(head.currency.slice(0, 3)))
      : null;
    if (head.currency && !currency) {
      fail(`Unknown currency "${head.currency}"`);
      continue;
    }

    // Left out, a number would change the invoice without a word: no quantity is one.
    const unreadable = recs.flatMap(({ data, numbers }) =>
      NUMBER_FIELDS.filter((f) => numbers[f] === null && /\d/.test(data[f] ?? "")).map(
        (f) => data[f],
      ),
    );
    if (unreadable.length > 0) {
      fail(`Unreadable number "${unreadable[0]}"`);
      continue;
    }

    // Invoice-level money: the first row that has it.
    const pick = (f: NumberField) =>
      recs.map((r) => r.numbers[f]).find((amount) => amount !== null) ?? null;
    const total = pick("total");
    const subtotal = pick("subtotal");
    const discount = Math.abs(pick("discount") ?? 0);

    // Line items: rows with a description or a unit price.
    const read = recs.map((r) => lineOf.get(r.data) ?? null).filter((l) => l !== null);
    const broken = read.find((l) => typeof l === "string");
    if (broken) {
      fail(broken);
      continue;
    }
    const lines = read.filter((l) => typeof l !== "string");

    // The ways to read the amounts; the one that comes to the file's total counts.
    const ways: Priced[] = [];
    if (lines.length === 0) {
      // No lines in the file: one line carries the amount, with the tax rate
      // worked out from the subtotal and tax when both are there.
      const taxes = headerTax(first.numbers);
      const net = subtotal ?? taxes?.net ?? total;
      if (net === null) {
        fail("No line items and no total");
        continue;
      }
      const line = (off: number): PlannedItem => ({
        description: head.item_name || head.description || `Invoice ${number}`,
        quantity: 1,
        unit_price: round2(net),
        tax_rate: taxes ? rateOf({ ...taxes, net: round2(net - off) }) : 0,
      });
      ways.push(priced([line(0)], null));
      if (discount > 0) ways.push(priced([line(discount)], { type: "amount", value: discount }));
    } else {
      const gross = lines.reduce((sum, l) => sum + l.gross, 0);
      const ownDiscounts = lines.some((l) => l.net !== l.gross);
      const item = (l: ReadLine, unitPrice: number, net: number): PlannedItem => ({
        description: l.description,
        quantity: l.quantity,
        unit_price: unitPrice,
        tax_rate: l.tax_rate ?? rateOf({ ...l, net }),
      });
      if (discount > 0 && gross > 0) {
        // The discount on the whole invoice, which the lines may each name a part of.
        const share = (l: ReadLine) =>
          ownDiscounts ? l.net : round2(l.gross * (1 - discount / gross));
        ways.push(
          priced(
            lines.map((l) => item(l, l.unit_price, share(l))),
            { type: "amount", value: discount },
          ),
        );
      }
      const percent = lines[0].percent;
      if (percent > 0 && lines.every((l) => l.percent === percent)) {
        ways.push(
          priced(
            lines.map((l) => item(l, l.unit_price, l.net)),
            { type: "percentage", value: percent },
          ),
        );
      }
      // Lines have no discount here: one of their own lowers the unit price.
      const lowered = (l: ReadLine) =>
        l.net === l.gross || l.quantity === 0 ? l.unit_price : l.net / l.quantity;
      ways.push(
        priced(
          lines.map((l) => item(l, lowered(l), l.net)),
          null,
        ),
      );
    }

    // The total of a file that has one for each line: with the tax, or before it.
    const totals: number[] = [];
    if (total !== null) totals.push(total);
    else if (lines.some((l) => l.total !== null)) {
      const sum = lines.reduce((s, l) => s + (l.total ?? 0), 0);
      totals.push(round2(sum), round2(sum + sumOf(lines.flatMap((l) => l.taxes))));
    }
    let best = { way: ways[0], total: totals[0] ?? ways[0].computed };
    const off = (b: typeof best) => Math.abs(round2(b.way.computed - b.total));
    for (const way of ways) {
      for (const t of totals) if (off({ way, total: t }) < off(best)) best = { way, total: t };
    }
    const { items, computed } = best.way;
    if (computed < 0) {
      fail("Negative amounts (credit notes) are not imported");
      continue;
    }
    if (off(best) > tolerance(best.total)) {
      fail(`Line items add up to ${computed}, but the total is ${best.total}`);
      continue;
    }

    // Each of the custom fields from the first row that has it.
    const custom = recs.map((r) => readFields(rows[r.row - 2]));
    const unread = custom.find((own) => "error" in own);
    if (unread && "error" in unread) {
      fail(unread.error);
      continue;
    }
    const customFields = Object.assign(
      {},
      ...custom.map((own) => ("values" in own ? own.values : {})).reverse(),
    );

    const paidAmount = pick("amount_paid");
    const known = mapStatus(head.status ?? "");
    let status = known ?? "sent";
    const invoiceTotal = best.total;
    const balance = pick("balance");
    if (paidAmount !== null && status !== "void" && status !== "draft") {
      if (paidAmount >= invoiceTotal - 0.005 && invoiceTotal > 0) status = "paid";
      else if (paidAmount > 0) status = "partially_paid";
    }
    let amountPaid = 0;
    if (status === "paid") amountPaid = invoiceTotal;
    else if (status === "partially_paid") {
      if (!paidAmount || paidAmount <= 0) {
        // A "partial" status with no amount column: record nothing paid.
        status = "sent";
        paidAmountUnknown.push(number);
      } else amountPaid = paidAmount;
    }
    if (head.status && !known && status === "sent") unknownStatuses.add(head.status);

    // Nothing is open any more, and it was not all paid.
    const writtenOff =
      balance === 0 &&
      paidAmount !== null &&
      (status === "sent" || status === "partially_paid") &&
      invoiceTotal > 0;
    const paidDate = parseDate(head.paid_date, order);
    // A deposit can be older than the invoice, a write-off can't. Nor can it be in the future.
    const writeOffDate = paidDate && paidDate > issueDate ? paidDate : issueDate;

    const exists = customerIds.has(nameKey(customer));
    if (!exists) newCustomers.add(nameKey(customer));
    invoices.push({
      row: first.row,
      invoice_number: number,
      customer_name: customer,
      customer_email: head.customer_email || null,
      customer_exists: exists,
      issue_date: issueDate,
      due_date: parseDate(head.due_date, order),
      status,
      currency,
      notes: head.notes || null,
      custom_fields: customFields,
      items,
      discount: best.way.discount,
      total: invoiceTotal,
      amount_paid: round2(amountPaid),
      paid_date: paidDate,
      written_off_at: writtenOff && writeOffDate <= latestToday() ? writeOffDate : null,
    });
  }

  return {
    invoices,
    skipped_existing: skipped,
    errors,
    new_customers: newCustomers.size,
    paid_amount_unknown: paidAmountUnknown,
    unknown_statuses: [...unknownStatuses],
    date_read,
  };
}

// ---- Writing -------------------------------------------------------------

export function runInvoiceImport(plan: ImportPlan): {
  created: number;
  customers_created: number;
  errors: { row: number; reason: string }[];
} {
  const db = getDb();
  const errors = [...plan.errors];
  const customerIds = customerService.customerIdsByName();
  let created = 0;
  let customersCreated = 0;
  const markImported = db.prepare(
    // late_fee_blocked: a fee for lateness in the other app is not ours to add.
    // markdown: the other app printed the texts as they are.
    "UPDATE invoices SET status = ?, late_fee_blocked = 1, markdown = 0, updated_at = datetime('now') WHERE id = ?",
  );

  const takeCents = db.prepare(
    "UPDATE invoices SET tax_total = round(tax_total + ?, 2), total = ? WHERE id = ?",
  );

  for (const inv of plan.invoices) {
    const key = nameKey(inv.customer_name);
    let customerId = customerIds.get(key);
    let isNew = false;
    try {
      db.transaction(() => {
        if (!customerId) {
          customerId = customerService.createCustomer({
            name: inv.customer_name,
            email: inv.customer_email ?? undefined,
            currency: inv.currency ?? undefined,
          }).id;
          isNew = true;
        }

        const invoice = invoiceService.createInvoice({
          customer_id: customerId,
          invoice_number: inv.invoice_number,
          issue_date: inv.issue_date,
          due_date: inv.due_date,
          currency: inv.currency ?? undefined,
          notes: inv.notes,
          custom_fields: inv.custom_fields,
          discount_type: inv.discount?.type,
          discount_value: inv.discount?.value,
          items: inv.items.map((i, n) => ({ ...i, sort_order: n })),
        });
        // The other app may have rounded the tax its own way. A cent for each
        // line is rounding, and the invoice keeps the total the customer got.
        const cents = round2(inv.total - invoice.total);
        if (cents && invoice.tax_total > 0 && Math.abs(cents) <= 0.01 * inv.items.length) {
          takeCents.run(cents, inv.total, invoice.id);
          invoice.total = inv.total;
        }
        if (inv.status === "draft") return;

        // Out of draft by hand rather than markSent, which would also start
        // a PEPPOL transmission. The invoice keeps its number from the
        // other app, and nothing is emailed.
        markImported.run("sent", invoice.id);
        if (inv.amount_paid > 0) {
          const paid = paymentService.recordPayment(invoice.id, {
            amount:
              inv.status === "paid" ? invoice.total : Math.min(inv.amount_paid, invoice.total),
            payment_date: inv.paid_date ?? inv.due_date ?? inv.issue_date,
            notes: "Imported",
          });
          if (!paid.success) throw new Error(paid.error);
        }
        if (inv.status === "void") markImported.run("voided", invoice.id);
        // An amount in a currency without cents may leave nothing open.
        if (inv.written_off_at && invoiceService.getInvoice(invoice.id)!.open_amount > 0) {
          writeOffInvoice(
            invoice.id,
            { kind: "bad_debt", date: inv.written_off_at, note: "Imported" },
            BY_SYSTEM,
          );
        }
        invoiceService.markImportedOverdue(invoice.id);
      })();
      // Only now: with a row that fails, the customer it created is gone too.
      if (customerId) customerIds.set(key, customerId);
      if (isNew) customersCreated++;
      created++;
    } catch (err) {
      errors.push({
        row: inv.row,
        reason: `${inv.invoice_number}: ${err instanceof Error ? err.message : "Insert failed"}`,
      });
    }
  }
  return { created, customers_created: customersCreated, errors };
}
