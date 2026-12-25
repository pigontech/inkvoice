import { getDb } from "../database/connection";
import { todayIso } from "../utils/date";
import { getBaseCurrency } from "./exchange-rate.service";
import { getLatestPeppolStatuses } from "./invoice.service";
import { KEPT_TOTAL, OPEN_AMOUNT, SETTLED } from "./open-amount";
import { cardFeesByMonth, sumOf, unratedInvoices } from "./report.service";

/** YYYY-MM keys for the trailing 12 months ending at the current month. */
function trailingMonthKeys(): string[] {
  const now = new Date();
  const keys: string[] = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    keys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  }
  return keys;
}

/** Map per-month rows to a dense 12-element series, filling missing months with 0. */
function densifyMonthly(rows: { month: string; value: number }[]): {
  keys: string[];
  values: number[];
} {
  const keys = trailingMonthKeys();
  const byMonth = new Map(rows.map((r) => [r.month, r.value]));
  return { keys, values: keys.map((k) => byMonth.get(k) ?? 0) };
}

/** Month-over-month percentage change. Returns 0 when both are 0; 100 when going from 0 to a positive value. */
function deltaPct(current: number, previous: number): number {
  if (previous === 0) return current === 0 ? 0 : 100;
  return ((current - previous) / Math.abs(previous)) * 100;
}

export function getStats() {
  const db = getDb();

  // All monetary aggregates are consolidated into the base currency via each
  // row's frozen exchange_rate (1 for same-as-base rows), so mixed-currency
  // installs get a meaningful single total instead of summing raw amounts.
  const baseCurrency = getBaseCurrency();

  // Revenue includes settled credit notes (negative totals subtract automatically)
  const revenue = db
    .query(
      `SELECT COALESCE(SUM(${KEPT_TOTAL} * COALESCE(i.exchange_rate, 1)), 0) as total FROM invoices i WHERE ${SETTLED} AND i.deleted_at IS NULL`,
    )
    .get() as { total: number };

  // Outstanding is what is still open on each invoice. A credit note counts
  // there, on the invoice it corrects, and not as a document of its own.
  const outstanding = db
    .query(
      `SELECT COALESCE(SUM(${OPEN_AMOUNT} * COALESCE(i.exchange_rate, 1)), 0) as total FROM invoices i WHERE i.status IN ('sent', 'partially_paid', 'overdue') AND i.deleted_at IS NULL`,
    )
    .get() as { total: number };

  // The part of it past the due date: sent and partially paid invoices turn
  // overdue on the hourly run, so the date decides, as it does there.
  const overdue = db
    .query(
      `SELECT COALESCE(SUM(${OPEN_AMOUNT} * COALESCE(i.exchange_rate, 1)), 0) as total
       FROM invoices i
       WHERE i.status IN ('sent', 'partially_paid', 'overdue') AND i.deleted_at IS NULL
         AND i.due_date IS NOT NULL AND i.due_date < ?`,
    )
    .get(todayIso()) as { total: number };

  // Status counts for invoices only (exclude credit notes)
  const statusCounts = db
    .query(
      "SELECT status, COUNT(*) as count FROM invoices WHERE deleted_at IS NULL AND (type = 'invoice' OR type IS NULL) GROUP BY status",
    )
    .all() as { status: string; count: number }[];

  const creditNoteStats = db
    .query(
      "SELECT COUNT(*) as count, COALESCE(SUM(total), 0) as total FROM invoices WHERE type = 'credit_note' AND deleted_at IS NULL",
    )
    .get() as { count: number; total: number };

  // Total expenses (all-time) for the net-income figure. Revenue uses paid
  // invoices above, so net income = realised revenue + card fees − all recorded
  // expenses, as in profit and loss.
  const expenses = db
    .query("SELECT COALESCE(SUM(total * COALESCE(exchange_rate, 1)), 0) as total FROM expenses")
    .get() as {
    total: number;
  };

  const cardFees = cardFeesByMonth({});

  const customerCount = db.query("SELECT COUNT(*) as count FROM customers").get() as {
    count: number;
  };
  const productCount = db
    .query("SELECT COUNT(*) as count FROM products WHERE is_active = 1")
    .get() as { count: number };

  // Per-month trends for the last 12 months, used for sparklines on stat cards.
  // Each metric uses a per-period aggregation so the sparkline tells a story
  // (when did revenue spike? when did outstanding pile up?).
  const revenuePerMonth = db
    .query(
      `SELECT strftime('%Y-%m', i.issue_date) as month, COALESCE(SUM(${KEPT_TOTAL} * COALESCE(i.exchange_rate, 1)), 0) as value
       FROM invoices i
       WHERE ${SETTLED} AND i.deleted_at IS NULL
         AND i.issue_date >= date('now', '-12 months')
       GROUP BY month`,
    )
    .all() as { month: string; value: number }[];
  const outstandingPerMonth = db
    .query(
      `SELECT strftime('%Y-%m', i.issue_date) as month, COALESCE(SUM(${OPEN_AMOUNT} * COALESCE(i.exchange_rate, 1)), 0) as value
       FROM invoices i
       WHERE i.status IN ('sent', 'partially_paid', 'overdue') AND i.deleted_at IS NULL
         AND i.issue_date >= date('now', '-12 months')
       GROUP BY month`,
    )
    .all() as { month: string; value: number }[];
  const invoicesPerMonth = db
    .query(
      `SELECT strftime('%Y-%m', issue_date) as month, COUNT(*) as value
       FROM invoices
       WHERE deleted_at IS NULL AND (type = 'invoice' OR type IS NULL)
         AND issue_date >= date('now', '-12 months')
       GROUP BY month`,
    )
    .all() as { month: string; value: number }[];
  const customersPerMonth = db
    .query(
      `SELECT strftime('%Y-%m', created_at) as month, COUNT(*) as value
       FROM customers
       WHERE created_at >= date('now', '-12 months')
       GROUP BY month`,
    )
    .all() as { month: string; value: number }[];

  const expensesPerMonth = db
    .query(
      `SELECT strftime('%Y-%m', expense_date) as month, COALESCE(SUM(total * COALESCE(exchange_rate, 1)), 0) as value
       FROM expenses
       WHERE expense_date >= date('now', '-12 months')
       GROUP BY month`,
    )
    .all() as { month: string; value: number }[];

  const revenueSeries = densifyMonthly(revenuePerMonth);
  const expensesSeries = densifyMonthly(expensesPerMonth);
  const outstandingSeries = densifyMonthly(outstandingPerMonth);
  const invoicesSeries = densifyMonthly(invoicesPerMonth);
  const customersSeries = densifyMonthly(customersPerMonth);

  // Compute month-over-month deltas from the last two points of each series.
  function lastTwo(values: number[]): { current: number; previous: number } {
    return { current: values[values.length - 1] ?? 0, previous: values[values.length - 2] ?? 0 };
  }
  const r = lastTwo(revenueSeries.values);
  const o = lastTwo(outstandingSeries.values);
  const i = lastTwo(invoicesSeries.values);
  const c = lastTwo(customersSeries.values);

  return {
    base_currency: baseCurrency,
    unrated_invoices: unratedInvoices(),
    total_revenue: revenue.total,
    total_outstanding: outstanding.total,
    total_overdue: overdue.total,
    total_expenses: expenses.total,
    net_income: revenue.total + sumOf(cardFees.values()) - expenses.total,
    invoice_counts: Object.fromEntries(statusCounts.map((row) => [row.status, row.count])),
    total_invoices: statusCounts.reduce((sum, row) => sum + row.count, 0),
    total_credit_notes: creditNoteStats.count,
    total_credit_note_value: creditNoteStats.total,
    total_customers: customerCount.count,
    total_products: productCount.count,
    trends: {
      total_revenue: revenueSeries.values,
      total_outstanding: outstandingSeries.values,
      total_invoices: invoicesSeries.values,
      total_customers: customersSeries.values,
      // Revenue and card fees less expenses per month, the way net income is counted.
      net_income: revenueSeries.values.map(
        (v, idx) =>
          v + (cardFees.get(revenueSeries.keys[idx]) ?? 0) - (expensesSeries.values[idx] ?? 0),
      ),
    },
    deltas: {
      total_revenue: deltaPct(r.current, r.previous),
      total_outstanding: deltaPct(o.current, o.previous),
      total_invoices: deltaPct(i.current, i.previous),
      total_customers: deltaPct(c.current, c.previous),
    },
  };
}

export function getRevenueChart(compareYoy = false) {
  const db = getDb();
  // Include settled credit notes (negative totals subtract from revenue)
  const rows = db
    .query(`
    SELECT strftime('%Y-%m', i.issue_date) as month, COALESCE(SUM(${KEPT_TOTAL} * COALESCE(i.exchange_rate, 1)), 0) as revenue
    FROM invoices i WHERE ${SETTLED} AND i.deleted_at IS NULL AND i.issue_date >= date('now', '-12 months')
    GROUP BY month ORDER BY month
  `)
    .all() as { month: string; revenue: number }[];

  const byMonth = new Map(rows.map((r) => [r.month, r.revenue]));
  const series: { month: string; revenue: number; previous_revenue?: number }[] = [];
  const now = new Date();
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    series.push({ month: key, revenue: byMonth.get(key) ?? 0 });
  }

  if (!compareYoy) return series;

  // Pull prior-year revenue spanning 12-23 months back, then map each current
  // month to the same calendar month one year earlier.
  const prevRows = db
    .query(`
    SELECT strftime('%Y-%m', i.issue_date) as month, COALESCE(SUM(${KEPT_TOTAL} * COALESCE(i.exchange_rate, 1)), 0) as revenue
    FROM invoices i WHERE ${SETTLED} AND i.deleted_at IS NULL
      AND i.issue_date >= date('now', '-24 months')
      AND i.issue_date < date('now', '-12 months')
    GROUP BY month
  `)
    .all() as { month: string; revenue: number }[];
  const byPrevMonth = new Map(prevRows.map((r) => [r.month, r.revenue]));
  for (const point of series) {
    const [y, m] = point.month.split("-");
    const prevKey = `${Number(y) - 1}-${m}`;
    point.previous_revenue = byPrevMonth.get(prevKey) ?? 0;
  }
  return series;
}

/**
 * The customers who brought in the most revenue, counted as the stat strip and
 * the chart count it: settled invoices, less what was written off or given for
 * paying early and settled credit notes, in the base currency. invoice_count is
 * every invoice the customer has, the list a click on the row opens.
 */
export function getTopCustomersByRevenue(limit = 5) {
  const db = getDb();
  return db
    .query(
      `SELECT c.id, c.name,
              (SELECT COUNT(*) FROM invoices x
                WHERE x.customer_id = c.id AND x.deleted_at IS NULL
                  AND (x.type = 'invoice' OR x.type IS NULL)) as invoice_count,
              COALESCE(SUM(${KEPT_TOTAL} * COALESCE(i.exchange_rate, 1)), 0) as total_revenue
       FROM customers c
       JOIN invoices i ON i.customer_id = c.id
       WHERE i.deleted_at IS NULL
         AND ${SETTLED}
       GROUP BY c.id
       HAVING total_revenue > 0
       ORDER BY total_revenue DESC
       LIMIT ?`,
    )
    .all(limit) as { id: string; name: string; invoice_count: number; total_revenue: number }[];
}

/**
 * The five latest invoices by issue date (the date the table shows), newest
 * entry first on the same day, with what the invoice list shows beside the
 * number: published, viewed and the latest PEPPOL state.
 */
export function getRecentInvoices() {
  const db = getDb();
  const rows = db
    .query(`
    SELECT i.id, i.invoice_number, i.status, i.total, i.issue_date, i.due_date, i.currency,
           i.is_published, i.first_viewed_at, i.last_viewed_at, i.disputed_at,
           c.name as customer_name
    FROM invoices i LEFT JOIN customers c ON i.customer_id = c.id
    WHERE i.deleted_at IS NULL AND (i.type = 'invoice' OR i.type IS NULL)
    ORDER BY i.issue_date DESC, i.created_at DESC LIMIT 5
  `)
    .all() as { id: string }[];
  const peppol = getLatestPeppolStatuses(rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, peppol_status: peppol.get(r.id) ?? null }));
}
