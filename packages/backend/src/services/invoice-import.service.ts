import { getDb } from "../database/connection";
import type { FieldValue } from "../types/custom-field";
import { suggestMapping } from "../utils/csv-mapping";
import { cellAt } from "../utils/csv-parser";
import { round2 } from "../utils/currency";
import { currencyCode } from "../utils/currency-code";
import { calculateInvoiceTotals } from "../utils/tax-calculator";
import { type FieldColumn, fieldReader, suggestFieldColumns } from "./custom-field-csv";
import * as customerService from "./customer.service";
import * as invoiceService from "./invoice.service";
import { knownInvoiceExport } from "./invoice-import-formats";
import { BY_SYSTEM } from "./invoice-paid";
import * as paymentService from "./payment.service";
import { getAllSettings } from "./settings.service";
import { writeOffInvoice } from "./write-off.service";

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
  /** The other app closed it without the money: the open rest is a bad debt. */
  written_off: boolean;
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
  ],
  customer_name: [
    "client name",
    "client",
    "customer name",
    "customer",
    "organization",
    "company",
    "contact name",
  ],
  customer_email: ["client email", "customer email", "contact email", "email"],
  issue_date: [
    "invoice date",
    "issue date",
    "date issued",
    "issued date",
    "issued",
    "create date",
    "invoiced at",
    "date",
  ],
  due_date: ["invoice due date", "due date", "date due", "due at", "due"],
  status: ["invoice status", "status"],
  currency: ["client currency", "currency code", "currency"],
  item_name: ["item name"],
  description: ["item notes", "item description", "line description", "description", "item"],
  quantity: ["item quantity", "quantity", "qty", "hours"],
  unit_price: ["item cost", "item unit price", "unit price", "rate", "price"],
  tax_rate: ["item tax rate 1", "item tax rate", "tax rate"],
  line_discount: ["line discount"],
  line_discount_percent: ["line discount percent"],
  line_tax: ["line tax"],
  line_tax_2: ["line tax 2"],
  line_total: ["line total"],
  subtotal: ["invoice subtotal", "subtotal", "sub total", "net amount"],
  discount: ["discount"],
  tax: ["invoice tax amount", "tax amount", "taxes", "tax total", "tax"],
  tax_2: ["tax 2"],
  total: ["invoice amount", "invoice total", "amount invoiced", "total amount", "total", "amount"],
  amount_paid: ["invoice paid to date", "paid to date", "amount paid", "paid amount", "paid"],
  balance: ["balance"],
  paid_date: ["paid date", "date paid", "payment date", "paid at"],
  notes: ["invoice public notes", "notes", "subject", "memo"],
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

/** Money or a quantity as exported: "$1,234.50", "1.234,50 €", "(12.00)", "-5". */
export function parseAmount(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  let s = raw.trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[^\d.,-]/g, "");
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  }
  s = s.replace(/-/g, "");
  if (!/\d/.test(s)) return null;
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  if (lastDot >= 0 && lastComma >= 0) {
    // Both present: the later one is the decimal separator.
    s = lastDot > lastComma ? s.replace(/,/g, "") : s.replace(/\./g, "").replace(",", ".");
  } else if (lastComma >= 0) {
    // "12,50" is a decimal comma; "1,250" and "1,250,000" are thousands.
    const decimals = s.length - lastComma - 1;
    s = decimals === 3 || s.split(",").length > 2 ? s.replace(/,/g, "") : s.replace(",", ".");
  } else if (s.split(".").length > 2) {
    s = s.replace(/\./g, "");
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

type DateOrder = "mdy" | "dmy";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function iso(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}

/** A date as exported, to YYYY-MM-DD. Numeric day/month order comes from
 *  `order`; "2026-03-04", "2026-03-04T10:00:00Z" and "Mar 4, 2026" need none. */
export function parseDate(raw: string | undefined, order: DateOrder): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
  if (m) {
    const [a, b] = [+m[1], +m[2]];
    return order === "mdy" ? iso(+m[3], a, b) : iso(+m[3], b, a);
  }
  // "Mar 4, 2026", "4 Mar 2026", "March 4 2026"
  m = s.match(/^([A-Za-z]{3,})\.? (\d{1,2}),? (\d{4})$/);
  if (m) {
    const mon = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
    return mon < 0 ? null : iso(+m[3], mon + 1, +m[2]);
  }
  m = s.match(/^(\d{1,2}) ([A-Za-z]{3,})\.?,? (\d{4})$/);
  if (m) {
    const mon = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    return mon < 0 ? null : iso(+m[3], mon + 1, +m[1]);
  }
  return null;
}

/** Day/month order for a file's numeric dates: a first part above 12 means
 *  day first, a second part above 12 month first. When no date settles it,
 *  the workspace's date format decides, and month first if it has none. */
export function detectDateOrder(values: string[], workspaceFormat?: string): DateOrder {
  let dayFirst = false;
  let monthFirst = false;
  for (const v of values) {
    const m = v.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}$/);
    if (!m) continue;
    if (+m[1] > 12) dayFirst = true;
    if (+m[2] > 12) monthFirst = true;
  }
  if (dayFirst !== monthFirst) return dayFirst ? "dmy" : "mdy";
  const f = (workspaceFormat ?? "").toUpperCase();
  return f.indexOf("D") >= 0 && f.indexOf("D") < f.indexOf("M") ? "dmy" : "mdy";
}

/** An exported status to the nearest Inkvoice status. Unknown values count as sent. */
export function mapStatus(raw: string | undefined): PlannedInvoice["status"] | null {
  const s = (raw ?? "").trim().toLowerCase();
  if (!s) return null;
  if (/draft/.test(s)) return "draft";
  if (/partial/.test(s)) return "partially_paid";
  if (/void|cancel|deleted|writ(e|ten)[- ]?off|reversed/.test(s)) return "void";
  if (/^(auto-?)?paid|fully paid|^closed$|^complete/.test(s)) return "paid";
  return "sent";
}

// ---- Amounts -------------------------------------------------------------

const roundTo = (n: number, decimals: number) => Number(n.toFixed(decimals));

/** An amount and the taxes on it, each rounded to the cent. */
interface TaxedAmount {
  net: number;
  taxes: number[];
}

const amountsOf = (...cells: (string | undefined)[]) =>
  cells.map((c) => parseAmount(c) ?? 0).filter((amount) => amount !== 0);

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
function readLine(data: Row): ReadLine | string | null {
  const price = parseAmount(data.unit_price);
  const text = [data.item_name, data.description].filter(Boolean).join("\n");
  if (price === null) return text ? `Line "${text}" has no unit price` : null;
  const quantity = parseAmount(data.quantity) ?? 1;
  const gross = round2(quantity * price);
  const percent = parseAmount(data.line_discount_percent) ?? 0;
  const discount = Math.abs(parseAmount(data.line_discount) ?? 0);
  return {
    description: text || "Item",
    quantity,
    unit_price: price,
    gross,
    net: round2(gross * (1 - percent / 100) - discount),
    percent,
    tax_rate: parseAmount(data.tax_rate),
    taxes: amountsOf(data.line_tax, data.line_tax_2),
    total: parseAmount(data.line_total),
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
function headerTax(data: Row): TaxedAmount | null {
  const taxes = amountsOf(data.tax, data.tax_2);
  const total = parseAmount(data.total);
  const net = total !== null ? round2(total - sumOf(taxes)) : parseAmount(data.subtotal);
  return taxes.length > 0 && net !== null ? { net, taxes } : null;
}

export function planInvoiceImport(
  headers: string[],
  rows: string[][],
  mapping: Record<string, InvoiceImportField | FieldColumn>,
): ImportPlan {
  const readFields = fieldReader("document", rows, mapping);
  const fieldByIndex = headers.map((_, i) => {
    const field = mapping[String(i)];
    return INVOICE_IMPORT_FIELDS.find((known) => known === field) ?? null;
  });
  const records: { row: number; data: Row }[] = rows.map((r, idx) => {
    const data: Row = {};
    fieldByIndex.forEach((field, col) => {
      const v = cellAt(r, col);
      if (field && v && data[field] === undefined) data[field] = v;
    });
    return { row: idx + 2, data };
  });

  const dateValues = records.flatMap((r) =>
    [r.data.issue_date, r.data.due_date, r.data.paid_date].filter((v): v is string => !!v),
  );
  const order = detectDateOrder(dateValues, getAllSettings().date_format);

  const errors: ImportPlan["errors"] = [];
  const groups = new Map<string, { row: number; data: Row }[]>();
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
  for (const { data } of records) {
    const line = readLine(data);
    lineOf.set(data, line);
    // The tax of a line is on what the invoice's own discount leaves of it.
    if (line && typeof line !== "string" && line.tax_rate === null && !parseAmount(data.discount)) {
      taxed.push(line);
    }
    const totals = headerTax(data);
    if (totals) taxed.push(totals);
  }
  const rateOf = taxRateFinder(taxed);

  const db = getDb();
  const numberExists = db.prepare(
    "SELECT 1 FROM invoices WHERE invoice_number = ? AND deleted_at IS NULL",
  );
  const customerByName = db.prepare(
    "SELECT id FROM customers WHERE lower(name) = lower(?) LIMIT 1",
  );

  const invoices: PlannedInvoice[] = [];
  const skipped: string[] = [];
  const newCustomers = new Set<string>();
  const paidAmountUnknown: string[] = [];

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
      (r) => r.data.customer_name && r.data.customer_name.toLowerCase() !== customer.toLowerCase(),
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

    // Invoice-level money: the first row that has it.
    const pick = (f: InvoiceImportField) => {
      for (const r of recs) {
        const v = parseAmount(r.data[f]);
        if (v !== null) return v;
      }
      return null;
    };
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
      const taxes = headerTax(head);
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
    let status = mapStatus(head.status) ?? "sent";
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

    const exists = !!customerByName.get(customer);
    if (!exists) newCustomers.add(customer.toLowerCase());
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
      paid_date: parseDate(head.paid_date, order),
      // Nothing is open any more, and it was not all paid.
      written_off:
        balance === 0 &&
        paidAmount !== null &&
        (status === "sent" || status === "partially_paid") &&
        invoiceTotal > 0,
    });
  }

  return {
    invoices,
    skipped_existing: skipped,
    errors,
    new_customers: newCustomers.size,
    paid_amount_unknown: paidAmountUnknown,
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
  const customerIds = new Map<string, string>();
  let created = 0;
  let customersCreated = 0;
  const findCustomer = db.prepare("SELECT id FROM customers WHERE lower(name) = lower(?) LIMIT 1");
  const markImported = db.prepare(
    // late_fee_blocked: a fee for lateness in the other app is not ours to add.
    // markdown: the other app printed the texts as they are.
    "UPDATE invoices SET status = ?, late_fee_blocked = 1, markdown = 0, updated_at = datetime('now') WHERE id = ?",
  );

  const takeCents = db.prepare(
    "UPDATE invoices SET tax_total = round(tax_total + ?, 2), total = ? WHERE id = ?",
  );

  for (const inv of plan.invoices) {
    try {
      db.transaction(() => {
        const key = inv.customer_name.toLowerCase();
        let customerId = customerIds.get(key);
        if (!customerId) {
          const found = findCustomer.get(inv.customer_name) as { id: string } | null;
          if (found) customerId = found.id;
          else {
            customerId = customerService.createCustomer({
              name: inv.customer_name,
              email: inv.customer_email ?? undefined,
              currency: inv.currency ?? undefined,
            }).id;
            customersCreated++;
          }
          customerIds.set(key, customerId);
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
        if (inv.written_off) {
          const date = inv.paid_date ?? inv.issue_date;
          writeOffInvoice(invoice.id, { kind: "bad_debt", date, note: "Imported" }, BY_SYSTEM);
        }
        invoiceService.markImportedOverdue(invoice.id);
      })();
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
