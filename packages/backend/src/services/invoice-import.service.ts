import { getDb } from "../database/connection";
import { round2 } from "../utils/currency";
import * as customerService from "./customer.service";
import * as invoiceService from "./invoice.service";
import * as paymentService from "./payment.service";
import { getAllSettings } from "./settings.service";

// Import invoice history from another invoicing app's CSV export. The caller
// maps CSV columns to the fields below (the preview suggests a mapping from
// the header names Harvest, FreshBooks, Wave and Invoice Ninja use). A file
// may hold one row per invoice or one row per line item: rows that share an
// invoice number become one invoice.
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
  "description",
  "quantity",
  "unit_price",
  "tax_rate",
  "subtotal",
  "tax",
  "total",
  "amount_paid",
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
  items: PlannedItem[];
  total: number;
  amount_paid: number;
  paid_date: string | null;
}

export interface ImportPlan {
  invoices: PlannedInvoice[];
  skipped_existing: string[];
  errors: { row: number; reason: string }[];
  new_customers: number;
}

// ---- Suggested mapping ---------------------------------------------------

// Header names, lowercased with punctuation folded to spaces. Invoice Ninja
// v5's names come from its export code (app/Export/CSV); Harvest's and
// FreshBooks' columns are not published, so their likely names are covered
// by the common ones. The person checks the mapping before importing.
const HEADER_ALIASES: Record<InvoiceImportField, string[]> = {
  invoice_number: [
    "invoice invoice number",
    "invoice number",
    "invoice no",
    "invoice",
    "invoice id",
    "number",
  ],
  customer_name: ["client name", "client", "customer name", "customer", "organization", "company"],
  customer_email: ["client email", "customer email", "contact email", "email"],
  issue_date: [
    "invoice date",
    "issue date",
    "date issued",
    "issued date",
    "issued",
    "create date",
    "date",
  ],
  due_date: ["invoice due date", "due date", "due"],
  status: ["invoice status", "status"],
  currency: ["client currency", "currency code", "currency"],
  description: ["item notes", "item description", "line description", "description", "item"],
  quantity: ["item quantity", "quantity", "qty", "hours"],
  unit_price: ["item cost", "item unit price", "unit price", "rate", "price"],
  tax_rate: ["item tax rate 1", "item tax rate", "tax rate"],
  subtotal: ["invoice subtotal", "subtotal", "sub total", "net amount"],
  tax: ["invoice tax amount", "tax amount", "taxes", "tax total", "tax"],
  total: ["invoice amount", "invoice total", "amount invoiced", "total amount", "total", "amount"],
  amount_paid: ["invoice paid to date", "paid to date", "amount paid", "paid amount", "paid"],
  paid_date: ["paid date", "date paid", "payment date", "paid at"],
  notes: ["invoice public notes", "notes", "subject", "memo"],
};

const normHeader = (h: string) =>
  h
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Column index to field, for headers that match a known name. Each field
 *  goes to one column, and each column gets the field it names most exactly. */
export function suggestInvoiceImportMapping(headers: string[]): Record<string, InvoiceImportField> {
  const normalized = headers.map(normHeader);
  const out: Record<string, InvoiceImportField> = {};
  const taken = new Set<InvoiceImportField>();
  // Rank every (column, field) match by alias position, best first.
  const matches: { col: number; field: InvoiceImportField; rank: number }[] = [];
  normalized.forEach((h, col) => {
    for (const field of INVOICE_IMPORT_FIELDS) {
      const rank = HEADER_ALIASES[field].indexOf(h);
      if (rank >= 0) matches.push({ col, field, rank });
    }
  });
  matches.sort((a, b) => a.rank - b.rank || a.col - b.col);
  for (const m of matches) {
    if (taken.has(m.field) || out[String(m.col)]) continue;
    out[String(m.col)] = m.field;
    taken.add(m.field);
  }
  return out;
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
  if (/^paid|fully paid|^closed$|^complete/.test(s)) return "paid";
  return "sent";
}

// ---- Planning ------------------------------------------------------------

export function planInvoiceImport(
  headers: string[],
  rows: string[][],
  mapping: Record<string, InvoiceImportField>,
): ImportPlan {
  const fieldByIndex = headers.map((_, i) => mapping[String(i)] ?? null);
  const records: { row: number; data: Row }[] = rows.map((r, idx) => {
    const data: Row = {};
    fieldByIndex.forEach((field, col) => {
      const v = (r[col] ?? "").trim();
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
    const tax = pick("tax");

    // Line items: rows with a description or a unit price.
    const items: PlannedItem[] = [];
    let itemError: string | null = null;
    recs.forEach((r) => {
      const price = parseAmount(r.data.unit_price);
      if (price === null && !r.data.description) return;
      const qty = parseAmount(r.data.quantity) ?? 1;
      if (price === null) {
        itemError = `Line "${r.data.description}" has no unit price`;
        return;
      }
      items.push({
        description: r.data.description || "Item",
        quantity: qty,
        unit_price: price,
        tax_rate: parseAmount(r.data.tax_rate) ?? 0,
      });
    });
    if (itemError) {
      fail(itemError);
      continue;
    }

    if (items.length === 0) {
      // No lines in the file: one line carries the amount, with the tax rate
      // worked out from the subtotal and tax when both are there.
      const net = subtotal ?? (total !== null && tax !== null ? total - tax : total);
      if (net === null) {
        fail("No line items and no total");
        continue;
      }
      const rate = tax !== null && net > 0 ? round2((tax / net) * 100) : 0;
      items.push({
        description: head.description || `Invoice ${number}`,
        quantity: 1,
        unit_price: round2(net),
        tax_rate: rate > 100 ? 0 : rate,
      });
    }

    const computed = round2(
      items.reduce((s, i) => s + i.quantity * i.unit_price * (1 + i.tax_rate / 100), 0),
    );
    if (items.some((i) => i.unit_price < 0 || i.quantity < 0)) {
      fail("Negative amounts (credit notes) are not imported");
      continue;
    }
    if (total !== null && Math.abs(computed - total) > 0.05 + total * 0.001) {
      fail(`Line items add up to ${computed}, but the total is ${total}`);
      continue;
    }

    const paidAmount = pick("amount_paid");
    let status = mapStatus(head.status) ?? "sent";
    const invoiceTotal = total ?? computed;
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
      currency: head.currency ? head.currency.toUpperCase().slice(0, 3) : null,
      notes: head.notes || null,
      items,
      total: invoiceTotal,
      amount_paid: round2(amountPaid),
      paid_date: parseDate(head.paid_date, order),
    });
  }

  return { invoices, skipped_existing: skipped, errors, new_customers: newCustomers.size };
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
          items: inv.items.map((i, n) => ({ ...i, sort_order: n })),
        });
        if (inv.status === "draft") return;

        // Out of draft by hand rather than markSent, which would also start
        // a PEPPOL transmission. The invoice keeps its number from the
        // other app, and nothing is emailed.
        markImported.run("sent", invoice.id);
        if (inv.amount_paid > 0) {
          const paid = paymentService.recordPayment(invoice.id, {
            amount: Math.min(inv.amount_paid, invoice.total),
            payment_date: inv.paid_date ?? inv.due_date ?? inv.issue_date,
            notes: "Imported",
          });
          if (!paid.success) throw new Error(paid.error);
        }
        if (inv.status === "void") markImported.run("voided", invoice.id);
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
