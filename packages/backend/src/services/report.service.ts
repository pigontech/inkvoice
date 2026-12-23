import { getDb } from "../database/connection";
import { todayIso } from "../utils/date";
import { allocateProportionally, storedLineTaxes, taxByRate } from "../utils/tax-calculator";
import { getBaseCurrency } from "./exchange-rate.service";
import { withLineTaxes } from "./line-taxes";
import { MONEY_CAME_IN, OPEN_AMOUNT, SETTLED } from "./open-amount";
import { advanceDate } from "./recurring.service";

interface DateRangeParams {
  date_from?: string;
  date_to?: string;
}

const NO_TAX = "No Tax";

/**
 * What document discounts take off the tax summary, per tax and rate, in the
 * base currency. Lines are stored before the document discount, so each
 * invoice's discount comes off its rates the way its own total was worked out.
 * An invoice whose stored tax is still the tax of its full lines was charged
 * without that reduction, so it keeps its lines' amounts.
 */
function documentDiscounts(where: string, queryParams: string[]) {
  const db = getDb();
  const invoices = db
    .query(
      `SELECT i.id, i.discount_amount, i.tax_total, COALESCE(i.exchange_rate, 1) AS exchange_rate
       FROM invoices i ${where} AND i.discount_amount <> 0`,
    )
    .all(...queryParams) as {
    id: string;
    discount_amount: number;
    tax_total: number;
    exchange_rate: number;
  }[];
  const linesOf = db.prepare(
    "SELECT id, line_total, tax_amount, tax_rate, tax_id FROM invoice_items WHERE invoice_id = ?",
  );

  const byTax: { tax_name: string; tax_rate: number; taxable: number; tax: number }[] = [];
  let total = 0;
  for (const invoice of invoices) {
    const lines = withLineTaxes(
      "invoice",
      linesOf.all(invoice.id) as {
        id: string;
        line_total: number;
        tax_amount: number;
        tax_rate: number;
        tax_id: string | null;
      }[],
    );
    const rates = taxByRate(lines, invoice.discount_amount);
    const fullTax = lines.reduce((sum, line) => sum + line.tax_amount, 0);
    const reducedTax = rates.reduce((sum, r) => sum + r.tax, 0);
    if (Math.abs(fullTax - invoice.tax_total) < Math.abs(reducedTax - invoice.tax_total)) continue;

    total += invoice.discount_amount * invoice.exchange_rate;
    for (const rate of rates) {
      // Different taxes at one rate share its discount by their lines.
      const names = new Map<string, { net: number; tax: number }>();
      for (const line of lines) {
        for (const tax of storedLineTaxes(line)) {
          if (tax.tax_rate !== rate.rate) continue;
          const name = tax.tax_name ?? NO_TAX;
          const entry = names.get(name) ?? { net: 0, tax: 0 };
          entry.net += line.line_total;
          entry.tax += tax.tax_amount;
          names.set(name, entry);
        }
      }
      const entries = [...names.values()];
      const rateTax = entries.reduce((sum, e) => sum + e.tax, 0);
      const taxable = allocateProportionally(
        rate.discount,
        entries.map((e) => e.net),
      );
      const tax = allocateProportionally(
        rateTax - rate.tax,
        entries.map((e) => e.tax),
      );
      [...names.keys()].forEach((tax_name, i) => {
        byTax.push({
          tax_name,
          tax_rate: rate.rate,
          taxable: taxable[i] * invoice.exchange_rate,
          tax: tax[i] * invoice.exchange_rate,
        });
      });
    }
  }
  return { byTax, total };
}

export function getTaxSummary(params: DateRangeParams) {
  const db = getDb();
  const conditions = [
    "i.status IN ('sent', 'paid', 'partially_paid', 'overdue', 'complete')",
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
  // Lines with a combined tax (such as GST + QST) add a row per part, each
  // on the line's full net amount; every other line adds its one tax.
  const combined = `SELECT invoice_item_id, COUNT(*) AS parts FROM invoice_item_taxes
    GROUP BY invoice_item_id HAVING COUNT(*) > 1`;
  const rows = db
    .query(
      `SELECT tax_name, tax_rate, SUM(taxable) as taxable_amount, SUM(tax) as tax_collected
       FROM (
         SELECT
           COALESCE(t.name, '${NO_TAX}') as tax_name,
           ii.tax_rate as tax_rate,
           ii.line_total * COALESCE(i.exchange_rate, 1) as taxable,
           ii.tax_amount * COALESCE(i.exchange_rate, 1) as tax
         FROM invoice_items ii
         JOIN invoices i ON ii.invoice_id = i.id
         LEFT JOIN tax_definitions t ON ii.tax_id = t.id
         ${where} AND ii.id NOT IN (SELECT invoice_item_id FROM (${combined}))
         UNION ALL
         SELECT
           COALESCE(t.name, x.tax_name) as tax_name,
           x.tax_rate as tax_rate,
           ii.line_total * COALESCE(i.exchange_rate, 1) as taxable,
           x.tax_amount * COALESCE(i.exchange_rate, 1) as tax
         FROM invoice_item_taxes x
         JOIN (${combined}) c ON c.invoice_item_id = x.invoice_item_id
         JOIN invoice_items ii ON ii.id = x.invoice_item_id
         JOIN invoices i ON ii.invoice_id = i.id
         LEFT JOIN tax_definitions t ON x.tax_definition_id = t.id
         ${where}
       )
       GROUP BY tax_rate, tax_name
       ORDER BY tax_rate`,
    )
    .all(...queryParams, ...queryParams) as {
    tax_name: string;
    tax_rate: number;
    taxable_amount: number;
    tax_collected: number;
  }[];

  // A combined line's net is in each of its parts' rows, but taxable once.
  const { repeated } = db
    .query(
      `SELECT COALESCE(SUM(ii.line_total * COALESCE(i.exchange_rate, 1) * (c.parts - 1)), 0)
         as repeated
       FROM (${combined}) c
       JOIN invoice_items ii ON ii.id = c.invoice_item_id
       JOIN invoices i ON ii.invoice_id = i.id
       ${where}`,
    )
    .get(...queryParams) as { repeated: number };

  const totals = rows.reduce(
    (acc, r) => ({
      taxable_amount: acc.taxable_amount + r.taxable_amount,
      tax_collected: acc.tax_collected + r.tax_collected,
    }),
    { taxable_amount: -repeated, tax_collected: 0 },
  );

  // A discount on a combined line is in each of its parts' rows, but comes off
  // the total once.
  const discounts = documentDiscounts(where, queryParams);
  totals.taxable_amount -= discounts.total;
  for (const { tax_name, tax_rate, taxable, tax } of discounts.byTax) {
    totals.tax_collected -= tax;
    const row = rows.find((r) => r.tax_name === tax_name && r.tax_rate === tax_rate);
    if (!row) continue;
    row.taxable_amount -= taxable;
    row.tax_collected -= tax;
  }

  return { rows, totals };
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
  const conditions = [MONEY_CAME_IN, "i.deleted_at IS NULL"];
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
      `SELECT c.name as customer_name, COUNT(*) as invoice_count,
              SUM(i.amount_paid * COALESCE(i.exchange_rate, 1)) as total_revenue,
              ROUND(SUM(i.amount_paid * COALESCE(i.exchange_rate, 1)) * 1.0 / COUNT(*), 2) as average_invoice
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

export interface ProductRevenueRow {
  product_name: string;
  quantity_sold: number;
  total_revenue: number;
  average_price: number;
  monthly_quantities: number[];
}

export function getRevenueByProduct(params: DateRangeParams): {
  months: string[];
  rows: ProductRevenueRow[];
} {
  const db = getDb();
  // A credit note takes its lines off again when it counts on the dashboard
  // and in profit and loss.
  const conditions = [
    `(${MONEY_CAME_IN} OR (i.type = 'credit_note' AND ${SETTLED}))`,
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
  const aggregates = db
    .query(
      `SELECT COALESCE(p.name, ii.description) as product_name,
              SUM(ii.quantity) as quantity_sold,
              SUM(ii.line_total * COALESCE(i.exchange_rate, 1)) as total_revenue,
              ROUND(SUM(ii.line_total * COALESCE(i.exchange_rate, 1)) * 1.0 / SUM(ii.quantity), 2) as average_price
       FROM invoice_items ii
       JOIN invoices i ON ii.invoice_id = i.id
       LEFT JOIN products p ON ii.product_id = p.id
       ${where}
       GROUP BY COALESCE(p.name, ii.description)
       ORDER BY total_revenue DESC`,
    )
    .all(...queryParams) as Omit<ProductRevenueRow, "monthly_quantities">[];

  // Build month bucket labels covering the requested range. If range is open-ended,
  // anchor on the actual data so callers don't get a misleading empty axis.
  const monthly = db
    .query(
      `SELECT COALESCE(p.name, ii.description) as product_name,
              strftime('%Y-%m', i.issue_date) as month,
              SUM(ii.quantity) as quantity
       FROM invoice_items ii
       JOIN invoices i ON ii.invoice_id = i.id
       LEFT JOIN products p ON ii.product_id = p.id
       ${where}
       GROUP BY product_name, month`,
    )
    .all(...queryParams) as { product_name: string; month: string; quantity: number }[];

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
    if (!byProductMonth.has(m.product_name)) byProductMonth.set(m.product_name, new Map());
    byProductMonth.get(m.product_name)!.set(m.month, m.quantity);
  }

  const rows: ProductRevenueRow[] = aggregates.map((agg) => ({
    ...agg,
    monthly_quantities: months.map((m) => byProductMonth.get(agg.product_name)?.get(m) ?? 0),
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

export interface ProfitLossMonthRow {
  month: string;
  revenue: number;
  expenses: number;
  net: number;
}

export function getProfitAndLoss(params: DateRangeParams): {
  base_currency: string;
  revenue: number;
  expenses: number;
  net: number;
  months: ProfitLossMonthRow[];
} {
  const db = getDb();

  // Revenue: settled invoices less settled credit notes in range.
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
      `SELECT strftime('%Y-%m', i.issue_date) as month, COALESCE(SUM(i.total * COALESCE(i.exchange_rate, 1)), 0) as value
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
  const allMonths = Array.from(new Set([...revMap.keys(), ...expMap.keys()])).sort();

  const months: ProfitLossMonthRow[] = allMonths.map((month) => {
    const revenue = revMap.get(month) ?? 0;
    const expenses = expMap.get(month) ?? 0;
    return { month, revenue, expenses, net: revenue - expenses };
  });

  const revenue = months.reduce((sum, m) => sum + m.revenue, 0);
  const expenses = months.reduce((sum, m) => sum + m.expenses, 0);
  return { base_currency: getBaseCurrency(), revenue, expenses, net: revenue - expenses, months };
}

export interface CurrencyBreakdownRow {
  currency: string;
  invoice_count: number;
  native_total: number;
  base_total: number;
  /** Effective blended rate (base_total / native_total); 1 for the base currency. */
  exchange_rate: number;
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
  const conditions = [
    "status NOT IN ('draft', 'voided')",
    "deleted_at IS NULL",
    "(type = 'invoice' OR type IS NULL)",
  ];
  const queryParams: string[] = [];
  if (params.date_from) {
    conditions.push("issue_date >= ?");
    queryParams.push(params.date_from);
  }
  if (params.date_to) {
    conditions.push("issue_date <= ?");
    queryParams.push(params.date_to);
  }

  const where = `WHERE ${conditions.join(" AND ")}`;
  const raw = db
    .query(
      `SELECT COALESCE(currency, 'USD') as currency,
              COUNT(*) as invoice_count,
              COALESCE(SUM(total), 0) as native_total,
              COALESCE(SUM(total * COALESCE(exchange_rate, 1)), 0) as base_total
       FROM invoices ${where}
       GROUP BY COALESCE(currency, 'USD')
       ORDER BY base_total DESC`,
    )
    .all(...queryParams) as Omit<CurrencyBreakdownRow, "exchange_rate">[];

  const rows: CurrencyBreakdownRow[] = raw.map((r) => ({
    ...r,
    exchange_rate: r.native_total ? Math.round((r.base_total / r.native_total) * 1e6) / 1e6 : 1,
  }));
  const base_total = rows.reduce((sum, r) => sum + r.base_total, 0);
  return { base_currency: getBaseCurrency(), rows, base_total };
}

export interface CashFlowForecastRow {
  month: string;
  expected_invoiced: number;
  expected_recurring: number;
  total: number;
  overdue_receivables: number;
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

  // Past-due balances are collectible, but their collection month is unknown.
  const outstandingRows = db
    .query(
      `SELECT CASE WHEN i.due_date < ? THEN 'overdue' ELSE strftime('%Y-%m', i.due_date) END AS bucket,
              COALESCE(SUM(${OPEN_AMOUNT} * COALESCE(i.exchange_rate, 1)), 0) AS expected
       FROM invoices i
       WHERE i.status IN ('sent', 'overdue', 'partially_paid')
         AND i.deleted_at IS NULL
         AND (i.type = 'invoice' OR i.type IS NULL)
         AND i.due_date IS NOT NULL
       GROUP BY bucket`,
    )
    .all(asOf) as { bucket: string; expected: number }[];
  const outstandingByBucket = new Map(outstandingRows.map((row) => [row.bucket, row.expected]));

  // Active recurring invoices: project occurrences within the horizon and
  // bucket the template invoice's total under the month each instance is due.
  const recurringRows = db
    .query(
      `SELECT r.frequency, r.interval_value, r.next_run_date, r.end_date,
              COALESCE(t.total * COALESCE(t.exchange_rate, 1), 0) as template_total
       FROM recurring_invoices r
       LEFT JOIN invoices t ON r.template_invoice_id = t.id
       WHERE r.status = 'active'`,
    )
    .all() as {
    frequency: string;
    interval_value: number;
    next_run_date: string;
    end_date: string | null;
    template_total: number;
  }[];

  // Step each schedule with the scheduler's own advanceDate, so a run on the
  // 31st lands on the last day of a shorter month (31 Jan -> 28 Feb) here too.
  const lastMonth = months[months.length - 1];
  const recurringByMonth = new Map<string, number>();
  const monthSet = new Set(months);
  for (const r of recurringRows) {
    let cursor = r.next_run_date;
    let safety = 0;
    while (
      cursor.slice(0, 7) <= lastMonth &&
      (!r.end_date || cursor <= r.end_date) &&
      safety < 365
    ) {
      const key = cursor.slice(0, 7);
      if (monthSet.has(key)) {
        recurringByMonth.set(key, (recurringByMonth.get(key) ?? 0) + r.template_total);
      }
      const next = advanceDate(cursor, r.frequency, r.interval_value);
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
    };
  });
}
