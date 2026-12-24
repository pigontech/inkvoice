import { getDb } from "../database/connection";
import { round2 } from "../utils/currency";
import type { LineShare } from "../utils/line-shares";
import { plainText } from "./document-text";
import { invoiceLines } from "./line-shares.service";

/**
 * Accounting export — one-way CSV hand-off of invoices, payments and expenses
 * for import into QuickBooks Online or Xero. These builders return *normalized*
 * rows (native amounts, ISO dates); the column layout per target format lives in
 * `accounting-export.formats.ts`. Date filtering mirrors `report.service.ts`.
 */

export interface AccountingDateRange {
  date_from?: string;
  date_to?: string;
}

/** Invoice statuses considered finalized enough to book (drafts/voided excluded). */
const FINALIZED_STATUSES = ["sent", "paid", "partially_paid", "overdue", "written_off", "complete"];

/**
 * One row per invoice line item; invoice-header fields repeat per line. Price,
 * amount and tax are after the document discount, spread over the lines: a line
 * of its own for it is refused by QuickBooks, and Xero only knows a percentage.
 * On a credit note the quantity is positive, and price, amount and tax are
 * negative. A line that takes back a discount line has them the other way round.
 */
export interface InvoiceExportRow {
  type: "invoice" | "credit_note";
  /** Of a credit note: the invoice it belongs to. */
  reference_invoice_number: string | null;
  invoice_number: string;
  issue_date: string;
  due_date: string | null;
  status: string;
  currency: string;
  exchange_rate: number;
  notes: string | null;
  customer_name: string | null;
  customer_email: string | null;
  customer_address1: string | null;
  customer_city: string | null;
  customer_region: string | null;
  customer_postal_code: string | null;
  customer_country: string | null;
  item_description: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  tax_name: string | null;
  tax_rate: number;
  tax_amount: number;
}

/** Invoices and credit notes, or only the `type` that is asked for. */
export function getInvoiceExportRows(
  params: AccountingDateRange,
  type?: InvoiceExportRow["type"],
): InvoiceExportRow[] {
  const db = getDb();
  const conditions = [
    `i.status IN (${FINALIZED_STATUSES.map(() => "?").join(", ")})`,
    "i.deleted_at IS NULL",
  ];
  const queryParams: string[] = [...FINALIZED_STATUSES];
  if (type) {
    conditions.push("COALESCE(i.type, 'invoice') = ?");
    queryParams.push(type);
  }
  if (params.date_from) {
    conditions.push("i.issue_date >= ?");
    queryParams.push(params.date_from);
  }
  if (params.date_to) {
    conditions.push("i.issue_date <= ?");
    queryParams.push(params.date_to);
  }
  const where = `WHERE ${conditions.join(" AND ")}`;

  const rows = db
    .query(
      `SELECT
        ii.id,
        i.discount_amount,
        COALESCE(i.type, 'invoice') as type,
        r.invoice_number as reference_invoice_number,
        i.invoice_number,
        i.issue_date,
        i.due_date,
        i.status,
        i.currency,
        COALESCE(i.exchange_rate, 1) as exchange_rate,
        i.notes,
        i.markdown,
        c.name as customer_name,
        c.email as customer_email,
        c.address_line1 as customer_address1,
        c.city as customer_city,
        c.state as customer_region,
        c.postal_code as customer_postal_code,
        c.country as customer_country,
        ii.description as item_description,
        ii.quantity,
        ii.unit_price,
        ii.line_total,
        ii.tax_rate,
        ii.tax_amount,
        t.name as tax_name
       FROM invoice_items ii
       JOIN invoices i ON ii.invoice_id = i.id AND ii.kind = 'item'
       LEFT JOIN invoices r ON i.reference_invoice_id = r.id
       LEFT JOIN customers c ON i.customer_id = c.id
       LEFT JOIN tax_definitions t ON ii.tax_id = t.id
       ${where}
       ORDER BY i.issue_date, i.invoice_number, ii.sort_order, ii.created_at`,
    )
    .all(...queryParams) as (InvoiceExportRow & {
    id: string;
    discount_amount: number;
    markdown: number;
  })[];

  const shares = new Map<string, LineShare>();
  for (const { lines } of invoiceLines(where, queryParams)) {
    for (const line of lines) shares.set(line.id, line.share);
  }
  return rows.map(({ id, discount_amount, markdown, ...row }) => {
    const share = shares.get(id)!;
    if (row.type === "credit_note" && row.quantity < 0) {
      row.quantity = -row.quantity;
      row.unit_price = -row.unit_price;
    }
    return {
      ...row,
      notes: row.notes && plainText(row.notes, !!markdown),
      item_description: plainText(row.item_description, !!markdown),
      unit_price: discount_amount && row.quantity ? share.net / row.quantity : row.unit_price,
      line_total: share.net,
      tax_amount: round2(share.taxes.reduce((sum, tax) => sum + tax, 0)),
    };
  });
}

/**
 * SQL for the money that moved: every payment that came in and every credit
 * note that was paid back, each in its document's currency.
 */
export const MONEY_MOVED = `
  SELECT 'payment' AS kind, p.payment_date, p.amount, p.method, p.reference, p.notes,
         i.invoice_number, i.currency, COALESCE(i.exchange_rate, 1) AS rate, c.name AS customer_name
  FROM payments p
  JOIN invoices i ON p.invoice_id = i.id
  LEFT JOIN customers c ON i.customer_id = c.id
  WHERE i.deleted_at IS NULL AND i.type IS NOT 'credit_note' AND p.method IS NOT 'credit'
  UNION ALL
  SELECT 'refund', i.refunded_on, -i.refunded_amount, i.refund_method, NULL, NULL,
         i.invoice_number, i.currency, COALESCE(i.exchange_rate, 1), c.name
  FROM invoices i
  LEFT JOIN customers c ON i.customer_id = c.id
  WHERE i.deleted_at IS NULL AND i.refunded_amount > 0`;

/**
 * One row per payment that came in, and one with a negative amount per credit
 * note that was paid back (currency inherited from the document). A payment by
 * credit is no money on a bank account, so it is left out.
 */
export interface PaymentExportRow {
  kind: "payment" | "refund";
  payment_date: string;
  amount: number;
  customer_name: string | null;
  /** The number of the invoice, or of the credit note paid back. */
  invoice_number: string;
  method: string | null;
  reference: string | null;
  notes: string | null;
  currency: string;
}

export function getPaymentExportRows(params: AccountingDateRange): PaymentExportRow[] {
  const conditions: string[] = [];
  const queryParams: string[] = [];
  if (params.date_from) {
    conditions.push("payment_date >= ?");
    queryParams.push(params.date_from);
  }
  if (params.date_to) {
    conditions.push("payment_date <= ?");
    queryParams.push(params.date_to);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  return getDb()
    .query(`SELECT * FROM (${MONEY_MOVED}) ${where} ORDER BY payment_date, invoice_number`)
    .all(...queryParams) as PaymentExportRow[];
}

/** One row per expense (maps to a bill / purchase in QuickBooks / Xero). */
export interface ExpenseExportRow {
  expense_date: string;
  vendor: string | null;
  category: string | null;
  description: string | null;
  reference: string | null;
  amount: number;
  tax_name: string | null;
  tax_rate: number;
  tax_amount: number;
  total: number;
  currency: string;
  exchange_rate: number;
  customer_name: string | null;
  is_billable: number;
}

export function getExpenseExportRows(params: AccountingDateRange): ExpenseExportRow[] {
  const db = getDb();
  const conditions: string[] = [];
  const queryParams: string[] = [];
  if (params.date_from) {
    conditions.push("e.expense_date >= ?");
    queryParams.push(params.date_from);
  }
  if (params.date_to) {
    conditions.push("e.expense_date <= ?");
    queryParams.push(params.date_to);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  return db
    .query(
      `SELECT
        e.expense_date,
        e.vendor,
        e.category,
        e.description,
        e.receipt_reference as reference,
        e.amount,
        e.tax_rate,
        e.tax_amount,
        e.total,
        e.currency,
        COALESCE(e.exchange_rate, 1) as exchange_rate,
        e.is_billable,
        t.name as tax_name,
        c.name as customer_name
       FROM expenses e
       LEFT JOIN customers c ON e.customer_id = c.id
       LEFT JOIN tax_definitions t ON e.tax_id = t.id
       ${where}
       ORDER BY e.expense_date`,
    )
    .all(...queryParams) as ExpenseExportRow[];
}
