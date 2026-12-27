import { getDb } from "../database/connection";
import type { WriteOffKind } from "../types/invoice";
import { round2 } from "../utils/currency";
import { todayIso } from "../utils/date";
import type { StoredLineTax } from "../utils/tax-calculator";
import { getDefaultMethod } from "./customer-payment-method.service";
import { discountsTaken, discountTaxEffect } from "./discount-taken";
import { plainText } from "./document-text";
import { getBaseCurrency } from "./exchange-rate.service";
import { copyTotal, getInvoice } from "./invoice.service";
import { invoiceLines } from "./line-shares.service";
import {
  KEPT_TOTAL,
  MONEY_CAME_IN,
  MONEY_KEPT,
  OPEN_AMOUNT,
  SETTLED,
  WENT_BACK,
} from "./open-amount";
import { autoExpireQuotes } from "./quote.service";
import { advanceDate, dateDiffDays } from "./recurring.service";
import { getSetting } from "./settings.service";

export interface DateRangeParams {
  date_from?: string;
  date_to?: string;
}

interface TaxSummaryRow {
  tax_name: string;
  tax_rate: number;
  taxable_amount: number;
  tax_collected: number;
}

/** An amount in the base currency with the taxes on it. */
interface Taxed {
  taxable: number;
  taxes: StoredLineTax[];
}

/**
 * Adds amounts up, one row per tax and rate. A line with a combined tax (such
 * as GST + QST) adds to a row per part, each on the line's full net amount, but
 * is taxable once in the totals.
 */
function sumByTax(amounts: Iterable<Taxed>): {
  rows: TaxSummaryRow[];
  totals: Pick<TaxSummaryRow, "taxable_amount" | "tax_collected">;
} {
  const byTax = new Map<string, TaxSummaryRow>();
  const totals = { taxable_amount: 0, tax_collected: 0 };
  for (const { taxable, taxes } of amounts) {
    totals.taxable_amount += taxable;
    for (const { tax_name, tax_rate, tax_amount } of taxes) {
      const name = tax_name ?? "No Tax";
      const key = JSON.stringify([tax_rate, name]);
      const row = byTax.get(key) ?? {
        tax_name: name,
        tax_rate,
        taxable_amount: 0,
        tax_collected: 0,
      };
      row.taxable_amount += taxable;
      row.tax_collected += tax_amount;
      totals.tax_collected += tax_amount;
      byTax.set(key, row);
    }
  }
  const rows = [...byTax.values()].sort(
    (a, b) => a.tax_rate - b.tax_rate || (a.tax_name < b.tax_name ? -1 : 1),
  );
  for (const sums of [...rows, totals]) {
    // Adding up many amounts leaves floating-point dust behind.
    sums.taxable_amount = Number(sums.taxable_amount.toFixed(6));
    sums.tax_collected = Number(sums.tax_collected.toFixed(6));
  }
  return { rows, totals };
}

const inBase = (taxable: number, taxes: StoredLineTax[], rate: number): Taxed => ({
  taxable: taxable * rate,
  taxes: taxes.map((tax) => ({ ...tax, tax_amount: tax.tax_amount * rate })),
});

interface TaxSummary extends ReturnType<typeof sumByTax> {
  written_off_tax: number;
  /** The card fees that customers paid, for a business in New Zealand that had some. */
  card_fees?: number;
  early_payment_discount?: NonNullable<ReturnType<typeof getDiscountTax>>;
}

export function getTaxSummary(params: DateRangeParams): TaxSummary {
  const db = getDb();
  const conditions = [
    "i.status IN ('sent', 'paid', 'partially_paid', 'overdue', 'written_off', 'complete')",
    "i.deleted_at IS NULL",
  ];
  const queryParams: string[] = [];

  if (params.date_from) {
    conditions.push("i.issue_date >= ?");
    queryParams.push(params.date_from);
  }
  if (params.date_to) {
    conditions.push("i.issue_date <= ?");
    queryParams.push(params.date_to);
  }

  const where = `WHERE ${conditions.join(" AND ")}`;
  // Every line counts with what is left of it after the document discount.
  const { rows, totals } = sumByTax(
    (function* () {
      for (const { exchange_rate, lines } of invoiceLines(where, queryParams)) {
        for (const { taxes, share } of lines) {
          const charged = taxes.map((tax, i) => ({ ...tax, tax_amount: share.taxes[i] }));
          yield inBase(share.taxable, charged, exchange_rate);
        }
      }
    })(),
  );

  // Tax is due when the invoice is issued, so a write-off leaves it above.
  const written_off_tax = getWrittenOff(params).totals.all.tax;
  // In New Zealand the card fees have GST in them, which no invoice shows.
  const fees =
    getSetting("company_country")?.toUpperCase() === "NZ"
      ? sumOf(cardFeesByMonth(params).values())
      : 0;
  const discounts = getDiscountTax(params);
  const summary: TaxSummary = {
    rows,
    totals,
    written_off_tax,
    ...(fees > 0 && { card_fees: round2(fees) }),
  };
  if (!discounts) return summary;
  if (discounts.in_totals) {
    for (const key of ["taxable_amount", "tax_collected"] as const) {
      totals[key] = Number((totals[key] + discounts.totals[key]).toFixed(6));
    }
  }
  return { ...summary, early_payment_discount: discounts };
}

/**
 * The early-payment discounts that were taken in the range, by the day of the
 * payment, as amounts below zero. Null when there are none, and in a country
 * where they leave the tax alone.
 */
function getDiscountTax(params: DateRangeParams) {
  const effect = discountTaxEffect(getSetting("company_country"));
  if (effect === "none") return null;
  const amounts = discountsTaken(params).flatMap(({ parts, exchange_rate }) =>
    parts.map(({ net, taxes }) => inBase(net, taxes, -exchange_rate)),
  );
  if (amounts.length === 0) return null;
  return { ...sumByTax(amounts), in_totals: effect === "lower" };
}

export function getAgingReport() {
  const db = getDb();
  const today = todayIso();

  const invoices = db
    .query(
      `SELECT i.id, i.invoice_number, i.due_date, i.total, i.amount_paid,
              ${OPEN_AMOUNT} AS open_amount, i.currency,
              i.exchange_rate, c.name as customer_name
       FROM invoices i
       LEFT JOIN customers c ON i.customer_id = c.id
       WHERE i.status IN ('sent', 'partially_paid', 'overdue')
         AND i.deleted_at IS NULL
         AND (i.type = 'invoice' OR i.type IS NULL)
       ORDER BY i.due_date ASC`,
    )
    .all() as {
    id: string;
    invoice_number: string;
    due_date: string | null;
    total: number;
    amount_paid: number;
    open_amount: number;
    currency: string;
    exchange_rate: number | null;
    customer_name: string;
  }[];

  // Invoice rows keep their own currency; bucket totals are in the base currency.
  type Bucket = {
    key: string;
    label: string;
    invoices: typeof invoices;
    count: number;
    total: number;
  };
  const buckets: Record<string, Bucket> = {
    current: {
      key: "current",
      label: "Current (Not Yet Due)",
      invoices: [],
      count: 0,
      total: 0,
    },
    "1-30": { key: "1-30", label: "1-30 Days", invoices: [], count: 0, total: 0 },
    "31-60": { key: "31-60", label: "31-60 Days", invoices: [], count: 0, total: 0 },
    "61-90": { key: "61-90", label: "61-90 Days", invoices: [], count: 0, total: 0 },
    "90+": { key: "90+", label: "90+ Days", invoices: [], count: 0, total: 0 },
  };

  for (const inv of invoices) {
    if (inv.open_amount <= 0) continue;

    const dueDate = inv.due_date || today;
    const diffMs = new Date(today).getTime() - new Date(dueDate).getTime();
    const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));

    let key: string;
    if (days <= 0) key = "current";
    else if (days <= 30) key = "1-30";
    else if (days <= 60) key = "31-60";
    else if (days <= 90) key = "61-90";
    else key = "90+";

    buckets[key].invoices.push(inv);
    buckets[key].count++;
    buckets[key].total += inv.open_amount * (inv.exchange_rate || 1);
  }

  return Object.values(buckets);
}

export function getRevenueByCustomer(params: DateRangeParams) {
  const db = getDb();
  // What was paid back comes off on the date of the credit note.
  const conditions = [`(${MONEY_CAME_IN} OR ${WENT_BACK})`, "i.deleted_at IS NULL"];
  const queryParams: string[] = [];

  if (params.date_from) {
    conditions.push("i.issue_date >= ?");
    queryParams.push(params.date_from);
  }
  if (params.date_to) {
    conditions.push("i.issue_date <= ?");
    queryParams.push(params.date_to);
  }

  const where = `WHERE ${conditions.join(" AND ")}`;
  return db
    .query(
      `SELECT c.name as customer_name, SUM(${MONEY_CAME_IN}) as invoice_count,
              SUM(${MONEY_KEPT} * COALESCE(i.exchange_rate, 1)) as total_revenue,
              COALESCE(ROUND(SUM(${MONEY_KEPT} * COALESCE(i.exchange_rate, 1)) * 1.0
                             / NULLIF(SUM(${MONEY_CAME_IN}), 0), 2), 0) as average_invoice
       FROM invoices i
       JOIN customers c ON i.customer_id = c.id
       ${where}
       GROUP BY i.customer_id
       ORDER BY total_revenue DESC`,
    )
    .all(...queryParams) as {
    customer_name: string;
    invoice_count: number;
    total_revenue: number;
    average_invoice: number;
  }[];
}

export interface PaymentTimesRow {
  customer_name: string;
  paid_count: number;
  /** Whole days from the issue date to the last payment, on average. */
  days_to_pay: number;
  late_count: number;
  /** Whole days past the due date, on average over the late ones; null when none was late. */
  days_late: number | null;
}

/**
 * How long customers take to pay, over the invoices whose last payment is in
 * the range: what is still open says nothing yet. The latest payers come first.
 */
export function getPaymentTimes(params: DateRangeParams): PaymentTimesRow[] {
  // Using a customer's credit is no payment by the customer. The invoice import
  // enters the due date, or else the issue date, for a payment without a date, so
  // an imported payment on that very day says nothing about the customer.
  return getDb()
    .query(
      `WITH paid AS (
         SELECT i.customer_id, date(i.issue_date) AS issued, date(i.due_date) AS due,
                MAX(date(p.payment_date)) AS paid_on, MAX(p.notes IS 'Imported') AS imported
         FROM invoices i
         JOIN payments p ON p.invoice_id = i.id AND p.method IS NOT 'credit'
         WHERE i.status IN ('paid', 'complete')
           AND i.deleted_at IS NULL
           AND (i.type = 'invoice' OR i.type IS NULL)
         GROUP BY i.id
       )
       SELECT c.name AS customer_name, COUNT(*) AS paid_count,
              ROUND(AVG(MAX(0, julianday(paid_on) - julianday(issued)))) AS days_to_pay,
              COUNT(IIF(paid_on > due, 1, NULL)) AS late_count,
              ROUND(AVG(IIF(paid_on > due, julianday(paid_on) - julianday(due), NULL))) AS days_late
       FROM paid
       JOIN customers c ON c.id = paid.customer_id
       WHERE paid_on >= COALESCE(?1, '') AND paid_on <= COALESCE(?2, '9999-12-31')
         AND NOT (imported AND paid_on = COALESCE(due, issued))
       GROUP BY paid.customer_id
       ORDER BY days_late DESC, days_to_pay DESC, customer_name`,
    )
    .all(params.date_from || null, params.date_to || null) as PaymentTimesRow[];
}

export interface QuoteResultsRow {
  currency: string;
  open_count: number;
  open_total: number;
  /** Accepted, or already turned into an invoice. */
  won_count: number;
  won_total: number;
  rejected_count: number;
  rejected_total: number;
  expired_count: number;
  expired_total: number;
  /** Percent of the won, rejected and expired quotes that were won; null when there are none. */
  win_rate: number | null;
  /** The same by amount; null when they add up to nothing. */
  win_rate_by_value: number | null;
  /** Expired without ever being sent or shared from here. In none of the other numbers. */
  expired_unsent_count: number;
}

/**
 * What became of the quotes issued in the range, one row per currency: a quote
 * has no exchange rate, so amounts in two currencies can't be added up.
 */
export function getQuoteResults(params: DateRangeParams, now = new Date()): QuoteResultsRow[] {
  // As in the list of quotes, one that is over is no longer open.
  autoExpireQuotes(now);
  // Sending or sharing publishes a quote. A draft that nobody was shown expires
  // too, but no customer turned it down.
  return getDb()
    .query(
      `WITH results AS (
         SELECT COALESCE(currency, 'USD') AS currency, total,
                CASE
                  WHEN status IN ('accepted', 'converted') THEN 'won'
                  WHEN status = 'expired' AND is_published = 0 THEN 'expired_unsent'
                  WHEN status IN ('rejected', 'expired') THEN status
                  ELSE 'open'
                END AS result
         FROM quotes
         WHERE kind = 'quote' AND deleted_at IS NULL
           AND NOT (status = 'draft' AND is_published = 0)
           AND issue_date >= COALESCE(?1, '') AND issue_date <= COALESCE(?2, '9999-12-31')
       ), sums AS (
         SELECT currency,
                COUNT(IIF(result = 'open', 1, NULL)) AS open_count,
                ROUND(SUM(IIF(result = 'open', total, 0)), 2) AS open_total,
                COUNT(IIF(result = 'won', 1, NULL)) AS won_count,
                ROUND(SUM(IIF(result = 'won', total, 0)), 2) AS won_total,
                COUNT(IIF(result = 'rejected', 1, NULL)) AS rejected_count,
                ROUND(SUM(IIF(result = 'rejected', total, 0)), 2) AS rejected_total,
                COUNT(IIF(result = 'expired', 1, NULL)) AS expired_count,
                ROUND(SUM(IIF(result = 'expired', total, 0)), 2) AS expired_total,
                COUNT(IIF(result = 'expired_unsent', 1, NULL)) AS expired_unsent_count
         FROM results
         GROUP BY currency
       )
       SELECT *,
              ROUND(100.0 * won_count / NULLIF(won_count + rejected_count + expired_count, 0), 1)
                AS win_rate,
              ROUND(100.0 * won_total / NULLIF(won_total + rejected_total + expired_total, 0), 1)
                AS win_rate_by_value
       FROM sums
       ORDER BY won_count + rejected_count + expired_count + open_count DESC, currency`,
    )
    .all(params.date_from || null, params.date_to || null) as QuoteResultsRow[];
}

export interface ProductRevenueRow {
  product_name: string;
  quantity_sold: number;
  total_revenue: number;
  average_price: number;
  monthly_quantities: number[];
}

interface NamedLine {
  product_name: string;
  markdown: number;
}

export function getRevenueByProduct(params: DateRangeParams): {
  months: string[];
  rows: ProductRevenueRow[];
} {
  const db = getDb();
  // A document counts when money came in on it, or when it counts on the
  // dashboard and in profit and loss. So an invoice that is paid without a
  // payment on it counts in full, and a credit note takes its lines off again.
  // The document discount, one for paying early and what was written off come off
  // every line alike, while the quantity stays: it was sold.
  const revenue = `SUM(ii.line_total
                * COALESCE((i.subtotal - i.discount_amount) / NULLIF(i.subtotal, 0), 1)
                * COALESCE(${KEPT_TOTAL} / NULLIF(i.total, 0), 1)
                * COALESCE(i.exchange_rate, 1))`;
  // The lines of a credit note have a negative price and a positive quantity.
  const quantity = "SUM(IIF(i.type = 'credit_note', -ABS(ii.quantity), ii.quantity))";
  const conditions = [
    `(${MONEY_CAME_IN} OR ${SETTLED})`,
    "i.deleted_at IS NULL",
    "ii.kind = 'item'",
  ];
  const queryParams: string[] = [];

  if (params.date_from) {
    conditions.push("i.issue_date >= ?");
    queryParams.push(params.date_from);
  }
  if (params.date_to) {
    conditions.push("i.issue_date <= ?");
    queryParams.push(params.date_to);
  }

  const where = `WHERE ${conditions.join(" AND ")}`;
  // A line without a product goes by its words, which may be Markdown.
  const name = `COALESCE(p.name, ii.description) as product_name,
              p.name IS NULL AND i.markdown as markdown`;
  const aggregates = db
    .query(
      `SELECT ${name},
              ${quantity} as quantity_sold,
              ${revenue} as total_revenue,
              COALESCE(ROUND(${revenue} * 1.0 / ${quantity}, 2), 0) as average_price
       FROM invoice_items ii
       JOIN invoices i ON ii.invoice_id = i.id
       LEFT JOIN products p ON ii.product_id = p.id
       ${where}
       GROUP BY COALESCE(p.name, ii.description), markdown
       ORDER BY total_revenue DESC`,
    )
    .all(...queryParams) as (Omit<ProductRevenueRow, "monthly_quantities"> & NamedLine)[];

  // The same words with Markdown signs and without them are one row.
  const products = new Map<string, Omit<ProductRevenueRow, "monthly_quantities">>();
  for (const { markdown, ...row } of aggregates) {
    const product_name = plainText(row.product_name, !!markdown);
    const same = products.get(product_name);
    if (!same) {
      products.set(product_name, { ...row, product_name });
      continue;
    }
    same.quantity_sold += row.quantity_sold;
    same.total_revenue += row.total_revenue;
    same.average_price = same.quantity_sold ? round2(same.total_revenue / same.quantity_sold) : 0;
  }

  // Build month bucket labels covering the requested range. If range is open-ended,
  // anchor on the actual data so callers don't get a misleading empty axis.
  const monthly = db
    .query(
      `SELECT ${name},
              strftime('%Y-%m', i.issue_date) as month,
              ${quantity} as quantity
       FROM invoice_items ii
       JOIN invoices i ON ii.invoice_id = i.id
       LEFT JOIN products p ON ii.product_id = p.id
       ${where}
       GROUP BY product_name, markdown, month`,
    )
    .all(...queryParams) as (NamedLine & { month: string; quantity: number })[];

  const monthBoundsFrom = params.date_from
    ? new Date(`${params.date_from}T00:00:00`)
    : monthly.length > 0
      ? new Date(`${monthly.reduce((a, b) => (a.month < b.month ? a : b)).month}-01T00:00:00`)
      : null;
  const monthBoundsTo = params.date_to ? new Date(`${params.date_to}T00:00:00`) : new Date();

  const months: string[] = [];
  if (monthBoundsFrom) {
    let cursor = new Date(monthBoundsFrom.getFullYear(), monthBoundsFrom.getMonth(), 1);
    const end = new Date(monthBoundsTo.getFullYear(), monthBoundsTo.getMonth(), 1);
    let safety = 0;
    while (cursor <= end && safety < 60) {
      months.push(`${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}`);
      cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1);
      safety++;
    }
  }

  const byProductMonth = new Map<string, Map<string, number>>();
  for (const m of monthly) {
    const product = plainText(m.product_name, !!m.markdown);
    if (!byProductMonth.has(product)) byProductMonth.set(product, new Map());
    const quantities = byProductMonth.get(product)!;
    quantities.set(m.month, (quantities.get(m.month) ?? 0) + m.quantity);
  }

  const rows: ProductRevenueRow[] = [...products.values()]
    .sort((a, b) => b.total_revenue - a.total_revenue)
    .map((product) => ({
      ...product,
      monthly_quantities: months.map((m) => byProductMonth.get(product.product_name)?.get(m) ?? 0),
    }));

  return { months, rows };
}

export interface ExpensesByCategoryRow {
  category: string;
  count: number;
  total: number;
}

export function getExpensesByCategory(params: DateRangeParams): {
  rows: ExpensesByCategoryRow[];
  total: number;
} {
  const db = getDb();
  const conditions: string[] = [];
  const queryParams: string[] = [];

  if (params.date_from) {
    conditions.push("expense_date >= ?");
    queryParams.push(params.date_from);
  }
  if (params.date_to) {
    conditions.push("expense_date <= ?");
    queryParams.push(params.date_to);
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const rows = db
    .query(
      `SELECT COALESCE(NULLIF(category, ''), 'Uncategorized') as category,
              COUNT(*) as count, COALESCE(SUM(total * COALESCE(exchange_rate, 1)), 0) as total
       FROM expenses ${where}
       GROUP BY COALESCE(NULLIF(category, ''), 'Uncategorized')
       ORDER BY total DESC`,
    )
    .all(...queryParams) as ExpensesByCategoryRow[];

  const total = rows.reduce((sum, r) => sum + r.total, 0);
  return { rows, total };
}

/**
 * The card fees that customers paid on top of their invoices in the range, by
 * the month of the payment, in the base currency. They are income, but no part
 * of what was invoiced.
 */
export function cardFeesByMonth(params: DateRangeParams): Map<string, number> {
  const rows = getDb()
    .query(
      `SELECT strftime('%Y-%m', p.payment_date) AS month,
              SUM(p.surcharge_amount * COALESCE(i.exchange_rate, 1)) AS value
       FROM payments p JOIN invoices i ON i.id = p.invoice_id
       WHERE p.surcharge_amount > 0 AND i.deleted_at IS NULL
         AND (?1 IS NULL OR p.payment_date >= ?1) AND (?2 IS NULL OR p.payment_date <= ?2)
       GROUP BY month`,
    )
    .all(params.date_from ?? null, params.date_to ?? null) as { month: string; value: number }[];
  return new Map(rows.map((r) => [r.month, r.value]));
}

export const sumOf = (values: Iterable<number>) =>
  [...values].reduce((sum, value) => sum + value, 0);

export interface ProfitLossMonthRow {
  month: string;
  revenue: number;
  /** Card fees that customers paid on top; part of the net, not of the revenue. */
  card_fees: number;
  expenses: number;
  net: number;
}

export function getProfitAndLoss(params: DateRangeParams): {
  base_currency: string;
  revenue: number;
  card_fees: number;
  expenses: number;
  net: number;
  /** What was written off in the range. The revenue is already without it. */
  written_off: number;
  months: ProfitLossMonthRow[];
} {
  const db = getDb();

  // Revenue: settled invoices less what was written off or given for paying
  // early, and settled credit notes in range.
  const revConditions = [SETTLED, "i.deleted_at IS NULL"];
  const revParams: string[] = [];
  if (params.date_from) {
    revConditions.push("i.issue_date >= ?");
    revParams.push(params.date_from);
  }
  if (params.date_to) {
    revConditions.push("i.issue_date <= ?");
    revParams.push(params.date_to);
  }
  const revWhere = `WHERE ${revConditions.join(" AND ")}`;
  const revByMonth = db
    .query(
      `SELECT strftime('%Y-%m', i.issue_date) as month, COALESCE(SUM(${KEPT_TOTAL} * COALESCE(i.exchange_rate, 1)), 0) as value
       FROM invoices i ${revWhere} GROUP BY month`,
    )
    .all(...revParams) as { month: string; value: number }[];

  const expConditions: string[] = [];
  const expParams: string[] = [];
  if (params.date_from) {
    expConditions.push("expense_date >= ?");
    expParams.push(params.date_from);
  }
  if (params.date_to) {
    expConditions.push("expense_date <= ?");
    expParams.push(params.date_to);
  }
  const expWhere = expConditions.length ? `WHERE ${expConditions.join(" AND ")}` : "";
  const expByMonth = db
    .query(
      `SELECT strftime('%Y-%m', expense_date) as month, COALESCE(SUM(total * COALESCE(exchange_rate, 1)), 0) as value
       FROM expenses ${expWhere} GROUP BY month`,
    )
    .all(...expParams) as { month: string; value: number }[];

  const revMap = new Map(revByMonth.map((r) => [r.month, r.value]));
  const expMap = new Map(expByMonth.map((r) => [r.month, r.value]));
  const feeMap = cardFeesByMonth(params);
  const allMonths = Array.from(
    new Set([...revMap.keys(), ...expMap.keys(), ...feeMap.keys()]),
  ).sort();

  const months: ProfitLossMonthRow[] = allMonths.map((month) => {
    const revenue = revMap.get(month) ?? 0;
    const card_fees = feeMap.get(month) ?? 0;
    const expenses = expMap.get(month) ?? 0;
    return { month, revenue, card_fees, expenses, net: revenue + card_fees - expenses };
  });

  const revenue = months.reduce((sum, m) => sum + m.revenue, 0);
  const card_fees = sumOf(feeMap.values());
  const expenses = months.reduce((sum, m) => sum + m.expenses, 0);
  return {
    base_currency: getBaseCurrency(),
    revenue,
    card_fees,
    expenses,
    net: revenue + card_fees - expenses,
    written_off: getWrittenOff(params).totals.all.amount,
    months,
  };
}

export interface WrittenOffRow {
  id: string;
  /** The day it was written off, ISO date. */
  date: string;
  invoice_number: string;
  customer_name: string;
  kind: WriteOffKind;
  currency: string;
  amount: number;
  /** The tax in the amount: the invoice's tax, in the share that was written off. */
  tax: number;
}

export interface WrittenOffTotal {
  count: number;
  amount: number;
  tax: number;
}

/**
 * What was written off in the range, by the day of the write-off. Rows are in
 * the invoice's currency, totals in the base currency.
 */
export function getWrittenOff(params: DateRangeParams): {
  base_currency: string;
  rows: WrittenOffRow[];
  totals: Record<WriteOffKind | "all", WrittenOffTotal>;
} {
  const conditions = ["i.write_off_kind IS NOT NULL", "i.deleted_at IS NULL"];
  const queryParams: string[] = [];
  if (params.date_from) {
    conditions.push("i.written_off_at >= ?");
    queryParams.push(params.date_from);
  }
  if (params.date_to) {
    conditions.push("i.written_off_at <= ?");
    queryParams.push(params.date_to);
  }
  const found = getDb()
    .query(
      `SELECT i.id, i.written_off_at AS date, i.invoice_number, c.name AS customer_name,
              i.write_off_kind AS kind, i.currency, i.written_off_amount AS amount,
              i.written_off_amount * i.tax_total / i.total AS tax,
              COALESCE(i.exchange_rate, 1) AS rate
       FROM invoices i
       JOIN customers c ON i.customer_id = c.id
       WHERE ${conditions.join(" AND ")}
       ORDER BY i.written_off_at DESC, i.invoice_number DESC`,
    )
    .all(...queryParams) as (WrittenOffRow & { rate: number })[];

  const totals = {
    small_difference: { count: 0, amount: 0, tax: 0 },
    bad_debt: { count: 0, amount: 0, tax: 0 },
    all: { count: 0, amount: 0, tax: 0 },
  };
  const rows = found.map(({ rate, ...row }) => {
    for (const total of [totals[row.kind], totals.all]) {
      total.count++;
      total.amount += row.amount * rate;
      total.tax += row.tax * rate;
    }
    return { ...row, tax: round2(row.tax) };
  });
  return { base_currency: getBaseCurrency(), rows, totals };
}

export interface CurrencyBreakdownRow {
  currency: string;
  invoice_count: number;
  native_total: number;
  base_total: number;
  /** Effective blended rate (base_total / native_total); 1 for the base currency. */
  exchange_rate: number;
  /** How many of them count 1:1 because they have no rate; 0 for the base currency. */
  unrated_count: number;
}

/** The invoices the breakdown by currency counts, as a WHERE clause. */
export function issuedInvoices(period: DateRangeParams): { where: string; params: string[] } {
  const conditions = [
    "status NOT IN ('draft', 'voided')",
    "deleted_at IS NULL",
    "(type = 'invoice' OR type IS NULL)",
  ];
  const params: string[] = [];
  if (period.date_from) {
    conditions.push("issue_date >= ?");
    params.push(period.date_from);
  }
  if (period.date_to) {
    conditions.push("issue_date <= ?");
    params.push(period.date_to);
  }
  return { where: `WHERE ${conditions.join(" AND ")}`, params };
}

/** An invoice in another currency counts 1:1 until someone gives it a rate. */
export const UNRATED = "COALESCE(exchange_rate, 1) = 1";

/** How many issued invoices count 1:1 for want of a rate, and the date of the first of them. */
export function unratedInvoices(): { count: number; since: string | null } {
  const { where } = issuedInvoices({});
  return getDb()
    .query(
      `SELECT COUNT(*) as count, MIN(issue_date) as since FROM invoices
       ${where} AND COALESCE(currency, 'USD') <> ? COLLATE NOCASE AND ${UNRATED}`,
    )
    .get(getBaseCurrency()) as { count: number; since: string | null };
}

/**
 * Exposure across currencies: issued (non-draft, non-voided) invoices grouped
 * by their own currency, with both the native total and its base-currency
 * equivalent so a mixed-currency user can see the split behind a consolidated
 * total.
 */
export function getCurrencyBreakdown(params: DateRangeParams): {
  base_currency: string;
  rows: CurrencyBreakdownRow[];
  base_total: number;
} {
  const db = getDb();
  const base = getBaseCurrency();
  const { where, params: queryParams } = issuedInvoices(params);
  const raw = db
    .query(
      `SELECT COALESCE(currency, 'USD') as currency,
              COUNT(*) as invoice_count,
              COALESCE(SUM(total), 0) as native_total,
              COALESCE(SUM(total * COALESCE(exchange_rate, 1)), 0) as base_total,
              SUM(${UNRATED}) as unrated_count
       FROM invoices ${where}
       GROUP BY COALESCE(currency, 'USD')
       ORDER BY base_total DESC`,
    )
    .all(...queryParams) as Omit<CurrencyBreakdownRow, "exchange_rate">[];

  const rows: CurrencyBreakdownRow[] = raw.map((r) => ({
    ...r,
    unrated_count: r.currency.toUpperCase() === base.toUpperCase() ? 0 : r.unrated_count,
    exchange_rate: r.native_total ? Math.round((r.base_total / r.native_total) * 1e6) / 1e6 : 1,
  }));
  const base_total = rows.reduce((sum, r) => sum + r.base_total, 0);
  return { base_currency: base, rows, base_total };
}

export interface CashFlowForecastRow {
  month: string;
  expected_invoiced: number;
  expected_recurring: number;
  total: number;
  overdue_receivables: number;
  /** Open on invoices without a due date; like the overdue ones on the first row only. */
  undated_receivables: number;
}

export function getCashFlowForecast(monthsAhead = 6): CashFlowForecastRow[] {
  const db = getDb();
  const today = new Date();
  const asOf = today.toISOString().slice(0, 10);
  const months: string[] = [];
  for (let i = 0; i < monthsAhead; i++) {
    const month = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + i, 1));
    months.push(month.toISOString().slice(0, 7));
  }

  // Past-due balances, and those without a due date, are collectible, but their
  // collection month is unknown.
  const outstandingRows = db
    .query(
      `SELECT CASE WHEN i.due_date IS NULL THEN 'undated'
                   WHEN i.due_date < ? THEN 'overdue'
                   ELSE strftime('%Y-%m', i.due_date) END AS bucket,
              COALESCE(SUM(${OPEN_AMOUNT} * COALESCE(i.exchange_rate, 1)), 0) AS expected
       FROM invoices i
       WHERE i.status IN ('sent', 'overdue', 'partially_paid')
         AND i.deleted_at IS NULL
         AND (i.type = 'invoice' OR i.type IS NULL)
       GROUP BY bucket`,
    )
    .all(asOf) as { bucket: string; expected: number }[];
  const outstandingByBucket = new Map(outstandingRows.map((row) => [row.bucket, row.expected]));

  // Active recurring invoices: project the runs and count what a copy of the
  // template invoice comes to in the month that copy is due.
  const recurringRows = db
    .query(
      `SELECT customer_id, frequency, interval_value, next_run_date, run_day, end_date, auto_bill,
              template_invoice_id
       FROM recurring_invoices WHERE status = 'active'`,
    )
    .all() as {
    customer_id: string;
    frequency: string;
    interval_value: number;
    next_run_date: string;
    run_day: number;
    end_date: string | null;
    auto_bill: number;
    template_invoice_id: string;
  }[];

  // Step each schedule with the scheduler's own advanceDate, so a run on the
  // 31st lands on the last day of a shorter month (31 Jan -> 28 Feb) here too.
  const lastMonth = months[months.length - 1];
  const recurringByMonth = new Map<string, number>();
  const monthSet = new Set(months);
  for (const r of recurringRows) {
    const template = getInvoice(r.template_invoice_id);
    const amount = template ? copyTotal(template) * (template.exchange_rate ?? 1) : 0;
    // A copy is due as long after its issue date as the template. Without a due
    // date (or with one that is no date) it counts in the month it is made, and so
    // does one that is charged to a saved card or bank account on that day.
    const charged = r.auto_bill === 1 && getDefaultMethod(r.customer_id) !== null;
    const daysToPay =
      template?.due_date && !charged
        ? dateDiffDays(template.issue_date, template.due_date) || 0
        : 0;
    let cursor = r.next_run_date;
    let safety = 0;
    while ((!r.end_date || cursor <= r.end_date) && safety < 365) {
      // A run that is late is made today.
      const issueDate = cursor < asOf ? asOf : cursor;
      const key = advanceDate(issueDate, "daily", daysToPay).slice(0, 7);
      if (key > lastMonth) break;
      if (monthSet.has(key)) {
        recurringByMonth.set(key, (recurringByMonth.get(key) ?? 0) + amount);
      }
      const next = advanceDate(cursor, r.frequency, r.interval_value, r.run_day);
      // Unknown frequency: advanceDate returns the same date, so stop.
      if (next <= cursor) break;
      cursor = next;
      safety++;
    }
  }

  return months.map((m, index) => {
    const expected_invoiced = outstandingByBucket.get(m) ?? 0;
    const expected_recurring = recurringByMonth.get(m) ?? 0;
    return {
      month: m,
      expected_invoiced,
      expected_recurring,
      total: expected_invoiced + expected_recurring,
      overdue_receivables: index === 0 ? (outstandingByBucket.get("overdue") ?? 0) : 0,
      undated_receivables: index === 0 ? (outstandingByBucket.get("undated") ?? 0) : 0,
    };
  });
}
