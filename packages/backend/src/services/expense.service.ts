import crypto from "node:crypto";
import { getDb } from "../database/connection";
import type { PaginatedResponse } from "../types/common";
import type { DistanceUnit, Expense } from "../types/expense";
import { round2 } from "../utils/currency";
import { todayIso } from "../utils/date";
import { HttpError } from "../utils/http-error";
import { foundIn, nameKey, searchPattern } from "../utils/search-text";
import {
  cleanFileName,
  MAX_UPLOAD_BYTES,
  sniffUploadType,
  UPLOAD_EXTENSIONS,
} from "../utils/uploaded-file";
import { newDocumentCurrency, resolveExchangeRate } from "./exchange-rate.service";
import { createInvoice } from "./invoice.service";
import { onCurrentInvoice } from "./merged-drafts";
import { invalid } from "./recurring.service";
import { getSetting } from "./settings.service";

interface ExpenseListParams {
  category?: string;
  billable?: string;
  /** "false" keeps the expenses not yet re-billed on an invoice, "true" the ones that are. */
  billed?: string;
  customer_id?: string;
  search?: string;
  date_from?: string;
  date_to?: string;
  page: number;
  limit: number;
}

/** Resolve tax rate from a tax definition (if any) and derive tax_amount + total. */
export function deriveTotals(
  amount: number,
  taxId: string | null,
): {
  tax_id: string | null;
  tax_rate: number;
  tax_amount: number;
  total: number;
} {
  const db = getDb();
  let taxRate = 0;
  let resolvedTaxId: string | null = null;
  if (taxId) {
    const taxDef = db.query("SELECT rate FROM tax_definitions WHERE id = ?").get(taxId) as {
      rate: number;
    } | null;
    if (taxDef) {
      taxRate = taxDef.rate;
      resolvedTaxId = taxId;
    }
  }
  const taxAmount = round2((amount * taxRate) / 100);
  return {
    tax_id: resolvedTaxId,
    tax_rate: taxRate,
    tax_amount: taxAmount,
    total: round2(amount + taxAmount),
  };
}

/**
 * The tax and total of an expense. For some totals with the tax in them no net
 * amount gives exactly that total (10.05 at 19 %), so a `total` that is at most
 * a cent beside amount plus tax is what was paid, and the tax is the rest. A
 * client that doesn't send it keeps what is stored until it changes the amount
 * or the tax.
 */
function taxAndTotal(
  data: Partial<Expense>,
  amount: number,
  existing?: Expense,
): ReturnType<typeof deriveTotals> {
  const worked = deriveTotals(amount, data.tax_id || null);
  const paid = data.total === undefined ? null : round2(data.total);
  if (paid !== null && worked.tax_rate > 0 && paid >= amount) {
    if (Math.abs(round2(paid - worked.total)) <= 0.01) {
      return { ...worked, tax_amount: round2(paid - amount), total: paid };
    }
  }
  const sameTax = existing?.tax_id === worked.tax_id && existing.tax_rate === worked.tax_rate;
  if (existing && sameTax && existing.amount === amount) {
    return { ...worked, tax_amount: existing.tax_amount, total: existing.total };
  }
  return worked;
}

/**
 * What a new mileage expense starts with. The rate of Settings, if there is one,
 * is in the business currency.
 */
function mileageDefaults(currency: string | undefined): {
  distance_unit: DistanceUnit;
  distance_rate: number | null;
} {
  const own = newDocumentCurrency();
  const rate = (currency || own) === own ? Number(getSetting("mileage_rate")) : 0;
  return {
    distance_unit: getSetting("mileage_unit") === "mi" ? "mi" : "km",
    distance_rate: rate > 0 ? rate : null,
  };
}

type Mileage = Pick<Expense, "distance" | "distance_unit" | "distance_rate">;
const NO_MILEAGE: Mileage = { distance: null, distance_unit: null, distance_rate: null };

/**
 * The amount of an expense and, when it is a mileage one, what it is worked out
 * from: distance times rate, rounded like a line of an invoice. A client that
 * knows no mileage sends none of the three fields. They then stay as they are,
 * unless it changes the amount: that makes it an expense like any other.
 */
function amountAndMileage(
  data: Partial<Expense>,
  existing: Mileage & Pick<Expense, "amount"> = { ...NO_MILEAGE, amount: 0 },
): Mileage & Pick<Expense, "amount"> {
  const amount = data.amount ?? 0;
  const { distance = existing.distance, distance_unit, distance_rate } = data;
  const unnamed = [data.distance, distance_unit, distance_rate].every((v) => v === undefined);
  if (unnamed && round2(amount) !== existing.amount) return { ...NO_MILEAGE, amount };
  if (!distance) return { ...NO_MILEAGE, amount };

  const defaults = mileageDefaults(data.currency);
  const rate = distance_rate ?? existing.distance_rate ?? defaults.distance_rate;
  if (!rate) throw invalid("distance_rate", "A mileage expense needs a rate");
  const worked = round2(distance * rate);
  if (worked <= 0) throw invalid("distance", "Distance times rate must be above 0");
  if (data.amount !== undefined && round2(amount) !== worked) {
    throw invalid("amount", `Distance times rate is ${worked}, not ${amount}`);
  }
  return {
    distance,
    distance_unit: distance_unit ?? existing.distance_unit ?? defaults.distance_unit,
    distance_rate: rate,
    amount: worked,
  };
}

function buildFilters(params: Partial<ExpenseListParams>): {
  where: string;
  queryParams: (string | number)[];
} {
  const conditions: string[] = [];
  const queryParams: (string | number)[] = [];

  if (params.category) {
    conditions.push("e.category = ?");
    queryParams.push(params.category);
  }
  if (params.billable !== undefined) {
    conditions.push("e.is_billable = ?");
    queryParams.push(params.billable === "true" ? 1 : 0);
  }
  if (params.billed !== undefined) {
    conditions.push(
      params.billed === "true" ? "e.billed_invoice_id IS NOT NULL" : "e.billed_invoice_id IS NULL",
    );
  }
  if (params.customer_id) {
    conditions.push("e.customer_id = ?");
    queryParams.push(params.customer_id);
  }
  if (params.date_from) {
    conditions.push("e.expense_date >= ?");
    queryParams.push(params.date_from);
  }
  if (params.date_to) {
    conditions.push("e.expense_date <= ?");
    queryParams.push(params.date_to);
  }
  const pattern = searchPattern(params.search);
  if (pattern) {
    const columns = ["e.vendor", "e.description", "e.category"];
    conditions.push(`(${columns.map(foundIn).join(" OR ")})`);
    queryParams.push(...columns.map(() => pattern));
  }

  return {
    where: conditions.length ? `WHERE ${conditions.join(" AND ")}` : "",
    queryParams,
  };
}

export interface ExpenseRow extends Expense {
  customer_name: string | null;
  tax_name: string | null;
  /** 1 when a receipt file is attached (see `/expenses/:id/receipt`). */
  has_receipt: number;
}

/** What an expense says about the schedule it belongs to. */
export interface ExpenseSchedule {
  id: string;
  frequency: string;
  interval_value: number;
  next_run_date: string;
  status: string;
}

/** What a client sees about an attached receipt; the bytes come from the receipt endpoint. */
export interface ExpenseReceiptMeta {
  file_name: string;
  content_type: string;
  size: number;
  created_at: string;
}

export interface ExpenseDetail extends ExpenseRow {
  receipt: ExpenseReceiptMeta | null;
  recurring: ExpenseSchedule | null;
}

export function listExpenses(params: ExpenseListParams): PaginatedResponse<ExpenseRow> {
  const db = getDb();
  const { page, limit } = params;
  const offset = (page - 1) * limit;
  const { where, queryParams } = buildFilters(params);

  const countRow = db
    .query(`SELECT COUNT(*) as count FROM expenses e ${where}`)
    .get(...queryParams) as { count: number };

  const items = db
    .query(
      `SELECT e.*, c.name as customer_name, t.name as tax_name,
       EXISTS (SELECT 1 FROM expense_receipts r WHERE r.expense_id = e.id) as has_receipt
       FROM expenses e
       LEFT JOIN customers c ON e.customer_id = c.id
       LEFT JOIN tax_definitions t ON e.tax_id = t.id
       ${where}
       ORDER BY e.expense_date DESC, e.created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...queryParams, limit, offset) as ExpenseRow[];

  return {
    items: onCurrentInvoice(items, "billed_invoice_id"),
    total: countRow.count,
    page,
    limit,
    totalPages: Math.ceil(countRow.count / limit),
  };
}

export interface ExpenseCounts {
  /**
   * Expenses that match the filters, by where they stand on re-billing. These
   * three never overlap, so together they are every matching expense.
   */
  by_billing: { not_billable: number; unbilled: number; billed: number };
  /** Every expense, with no filter applied. */
  total: number;
}

/**
 * The numbers behind the expense list's tabs (All, Billable, Unbilled) under the
 * other filters in effect, and how big the whole list is.
 */
/**
 * Categories and vendors used before, most used first, for the expense form
 * to offer. Spellings that differ only in case count as one, shown the way
 * it was written most often.
 */
export function expenseSuggestions(limit = 50): { categories: string[]; vendors: string[] } {
  const db = getDb();
  const pick = (column: "category" | "vendor"): string[] => {
    const rows = db
      .query(
        `SELECT TRIM(${column}) AS value, COUNT(*) AS uses FROM expenses
         WHERE ${column} IS NOT NULL AND TRIM(${column}) != ''
         GROUP BY TRIM(${column}) ORDER BY uses DESC, value`,
      )
      .all() as { value: string; uses: number }[];
    const merged = new Map<string, { value: string; uses: number }>();
    for (const row of rows) {
      const key = nameKey(row.value);
      const entry = merged.get(key);
      if (entry) entry.uses += row.uses;
      else merged.set(key, { ...row });
    }
    return [...merged.values()]
      .sort((a, b) => b.uses - a.uses || a.value.localeCompare(b.value))
      .slice(0, limit)
      .map((entry) => entry.value);
  };
  return { categories: pick("category"), vendors: pick("vendor") };
}

export function countExpenses(
  params: Pick<ExpenseListParams, "category" | "customer_id" | "search" | "date_from" | "date_to">,
): ExpenseCounts {
  const db = getDb();
  const { where, queryParams } = buildFilters({
    category: params.category,
    customer_id: params.customer_id,
    search: params.search,
    date_from: params.date_from,
    date_to: params.date_to,
  });
  const row = db
    .query(
      `SELECT
         COALESCE(SUM(CASE WHEN COALESCE(e.is_billable, 0) = 0 THEN 1 ELSE 0 END), 0) as not_billable,
         COALESCE(SUM(CASE WHEN e.is_billable = 1 AND e.billed_invoice_id IS NULL THEN 1 ELSE 0 END), 0) as unbilled,
         COALESCE(SUM(CASE WHEN e.is_billable = 1 AND e.billed_invoice_id IS NOT NULL THEN 1 ELSE 0 END), 0) as billed
       FROM expenses e ${where}`,
    )
    .get(...queryParams) as ExpenseCounts["by_billing"];
  const all = db.query("SELECT COUNT(*) as count FROM expenses").get() as { count: number };
  return {
    by_billing: { not_billable: row.not_billable, unbilled: row.unbilled, billed: row.billed },
    total: all.count,
  };
}

export function listExpensesForExport(params: Partial<ExpenseListParams>): ExpenseRow[] {
  const db = getDb();
  const { where, queryParams } = buildFilters(params);
  const rows = db
    .query(
      `SELECT e.*, c.name as customer_name, t.name as tax_name,
       EXISTS (SELECT 1 FROM expense_receipts r WHERE r.expense_id = e.id) as has_receipt
       FROM expenses e
       LEFT JOIN customers c ON e.customer_id = c.id
       LEFT JOIN tax_definitions t ON e.tax_id = t.id
       ${where}
       ORDER BY e.expense_date DESC, e.created_at DESC`,
    )
    .all(...queryParams) as ExpenseRow[];
  return onCurrentInvoice(rows, "billed_invoice_id");
}

export function getExpense(id: string): ExpenseDetail | null {
  const db = getDb();
  const row = db
    .query(
      `SELECT e.*, c.name as customer_name, t.name as tax_name,
       EXISTS (SELECT 1 FROM expense_receipts r WHERE r.expense_id = e.id) as has_receipt
       FROM expenses e
       LEFT JOIN customers c ON e.customer_id = c.id
       LEFT JOIN tax_definitions t ON e.tax_id = t.id
       WHERE e.id = ?`,
    )
    .get(id) as ExpenseRow | null;
  if (!row) return null;
  const [expense] = onCurrentInvoice([row], "billed_invoice_id");
  return { ...expense, receipt: getExpenseReceiptMeta(id), recurring: expenseSchedule(expense) };
}

function expenseSchedule({ recurring_expense_id: id }: Expense): ExpenseSchedule | null {
  if (!id) return null;
  return getDb()
    .query(
      `SELECT id, frequency, interval_value, next_run_date, status
       FROM recurring_expenses WHERE id = ?`,
    )
    .get(id) as ExpenseSchedule | null;
}

export function createExpense(data: Partial<Expense>): Expense {
  const db = getDb();
  const id = crypto.randomBytes(16).toString("hex");
  const { amount, distance, distance_unit, distance_rate } = amountAndMileage(data);
  const { tax_id, tax_rate, tax_amount, total } = taxAndTotal(data, amount);
  const currency = data.currency || newDocumentCurrency();

  db.run(
    `INSERT INTO expenses (id, vendor, category, description, expense_date, amount, tax_id,
       tax_rate, tax_amount, total, currency, exchange_rate, receipt_reference, customer_id, is_billable, notes,
       recurring_expense_id, distance, distance_unit, distance_rate)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      data.vendor || null,
      data.category || null,
      data.description || null,
      data.expense_date || todayIso(),
      amount,
      tax_id,
      tax_rate,
      tax_amount,
      total,
      currency,
      resolveExchangeRate(currency, data.exchange_rate),
      data.receipt_reference || null,
      data.customer_id || null,
      data.is_billable ?? 0,
      data.notes || null,
      data.recurring_expense_id || null,
      distance,
      distance_unit,
      distance_rate,
    ],
  );

  return db.query("SELECT * FROM expenses WHERE id = ?").get(id) as Expense;
}

export function updateExpense(id: string, data: Partial<Expense>): Expense | null {
  const db = getDb();
  const existing = db.query("SELECT * FROM expenses WHERE id = ?").get(id) as Expense | null;
  if (!existing) return null;

  // A client that does not send receipt_reference (the mobile app edits an
  // expense without it) keeps the stored one; an empty string clears it.
  const receiptReference =
    data.receipt_reference === undefined
      ? existing.receipt_reference
      : data.receipt_reference || null;
  // The same for the currency.
  const currency = data.currency || existing.currency;

  const { amount, distance, distance_unit, distance_rate } = amountAndMileage(data, existing);
  const { tax_id, tax_rate, tax_amount, total } = taxAndTotal(data, amount, existing);

  db.run(
    `UPDATE expenses SET vendor = ?, category = ?, description = ?, expense_date = ?, amount = ?,
       tax_id = ?, tax_rate = ?, tax_amount = ?, total = ?, currency = ?, exchange_rate = ?, receipt_reference = ?,
       customer_id = ?, is_billable = ?, notes = ?, distance = ?, distance_unit = ?, distance_rate = ?,
       updated_at = datetime('now')
     WHERE id = ?`,
    [
      data.vendor || null,
      data.category || null,
      data.description || null,
      data.expense_date || todayIso(),
      amount,
      tax_id,
      tax_rate,
      tax_amount,
      total,
      currency,
      resolveExchangeRate(currency, data.exchange_rate, existing),
      receiptReference,
      data.customer_id || null,
      data.is_billable ?? 0,
      data.notes || null,
      distance,
      distance_unit,
      distance_rate,
      id,
    ],
  );

  return db.query("SELECT * FROM expenses WHERE id = ?").get(id) as Expense;
}

export function deleteExpense(id: string): { success: boolean; error?: string } {
  const db = getDb();
  const existing = db.query("SELECT id FROM expenses WHERE id = ?").get(id);
  if (!existing) return { success: false, error: "Expense not found" };
  db.transaction(() => {
    // The FK cascades too; deleting explicitly keeps it true even on a
    // connection opened without foreign_keys.
    db.run("DELETE FROM expense_receipts WHERE expense_id = ?", [id]);
    db.run("DELETE FROM expenses WHERE id = ?", [id]);
  })();
  return { success: true };
}

// ---------------------------------------------------------------------------
// Receipts: one uploaded file (photo or PDF) per expense, stored as a BLOB.
// ---------------------------------------------------------------------------

export function getExpenseReceiptMeta(expenseId: string): ExpenseReceiptMeta | null {
  return getDb()
    .query(
      "SELECT file_name, content_type, size, created_at FROM expense_receipts WHERE expense_id = ?",
    )
    .get(expenseId) as ExpenseReceiptMeta | null;
}

export function getExpenseReceipt(
  expenseId: string,
): (ExpenseReceiptMeta & { content: Uint8Array<ArrayBuffer> }) | null {
  const row = getDb()
    .query(
      "SELECT file_name, content_type, size, created_at, content FROM expense_receipts WHERE expense_id = ?",
    )
    .get(expenseId) as (ExpenseReceiptMeta & { content: Uint8Array }) | null;
  return row ? { ...row, content: new Uint8Array(row.content) } : null;
}

export type SaveReceiptResult =
  | { success: true; data: ExpenseReceiptMeta }
  | { success: false; status: 400 | 404 | 413; error: string };

/**
 * Attach (or replace) the receipt for an expense and point
 * `receipt_reference` at it. The stored type is the sniffed one, never the
 * client's claim.
 */
export function saveExpenseReceipt(
  expenseId: string,
  file: { name?: string; bytes: Uint8Array },
): SaveReceiptResult {
  const db = getDb();
  const expense = db.query("SELECT id FROM expenses WHERE id = ?").get(expenseId);
  if (!expense) return { success: false, status: 404, error: "Expense not found" };
  if (file.bytes.length === 0) return { success: false, status: 400, error: "File is empty" };
  if (file.bytes.length > MAX_UPLOAD_BYTES) {
    return { success: false, status: 413, error: "Receipt must be 10 MB or smaller" };
  }
  const type = sniffUploadType(file.bytes);
  if (!type) {
    return {
      success: false,
      status: 400,
      error: "Unsupported file type. Allowed: JPEG, PNG, HEIC, PDF",
    };
  }
  const fileName =
    cleanFileName(file.name).slice(0, 200) || `receipt.${UPLOAD_EXTENSIONS[type][0]}`;

  db.transaction(() => {
    db.run(
      `INSERT INTO expense_receipts (expense_id, file_name, content_type, size, content)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(expense_id) DO UPDATE SET file_name = excluded.file_name,
         content_type = excluded.content_type, size = excluded.size,
         content = excluded.content, created_at = datetime('now')`,
      [expenseId, fileName, type, file.bytes.length, file.bytes],
    );
    db.run("UPDATE expenses SET receipt_reference = ?, updated_at = datetime('now') WHERE id = ?", [
      fileName,
      expenseId,
    ]);
  })();

  return { success: true, data: getExpenseReceiptMeta(expenseId)! };
}

/**
 * Remove an expense's receipt. `receipt_reference` is cleared only when it
 * still names the uploaded file, so a reference the user typed by hand
 * afterwards survives.
 */
export function deleteExpenseReceipt(expenseId: string): boolean {
  const db = getDb();
  const meta = getExpenseReceiptMeta(expenseId);
  if (!meta) return false;
  db.transaction(() => {
    db.run("DELETE FROM expense_receipts WHERE expense_id = ?", [expenseId]);
    db.run(
      `UPDATE expenses SET receipt_reference = NULL, updated_at = datetime('now')
       WHERE id = ? AND receipt_reference = ?`,
      [expenseId, meta.file_name],
    );
  })();
  return true;
}

/** The amount as a line has it: a mileage expense is its distance times the rate. */
function rebilledAmount({ amount, distance, distance_unit, distance_rate }: Expense) {
  return distance && distance_rate
    ? {
        quantity: distance,
        unit: `distance_${distance_unit}`,
        unit_price: distance_rate,
      }
    : { quantity: 1, unit_price: amount };
}

/** What a re-billed expense says on the invoice, and what a refusal calls it. */
function rebilledText({ vendor, description, category }: Expense) {
  return [vendor, description || category].filter(Boolean).join(": ") || "Expense";
}

/** The invoice line an expense becomes. */
function rebilledLine(expense: Expense) {
  return {
    description: rebilledText(expense),
    ...rebilledAmount(expense),
    tax_id: expense.tax_id,
  };
}

const REBILL_REFUSALS = {
  not_billable: "Expense is not billable",
  no_customer: "Expense has no linked customer",
  already_billed: "Expense already re-billed",
};

/** Why an expense can't be re-billed, if it can't. */
function rebillRefusal(expense: Expense): keyof typeof REBILL_REFUSALS | null {
  if (!expense.is_billable) return "not_billable";
  if (!expense.customer_id) return "no_customer";
  if (expense.billed_invoice_id) return "already_billed";
  return null;
}

/**
 * Re-bill a billable expense to its linked customer by creating a draft invoice
 * with a single line item derived from the expense. The expense is then stamped
 * with the new invoice's id so it can't be billed twice.
 */
class RebillConflict extends Error {}

export function rebillExpense(id: string): {
  success: boolean;
  error?: string;
  invoice_id?: string;
} {
  const db = getDb();
  const expense = db.query("SELECT * FROM expenses WHERE id = ?").get(id) as Expense | null;
  if (!expense) return { success: false, error: "Expense not found" };
  const refusal = rebillRefusal(expense);
  if (refusal) return { success: false, error: REBILL_REFUSALS[refusal] };

  const customerId = expense.customer_id as string; // the refusal above saw to it
  // Invoice and claim together; the claim only matches an expense nobody
  // re-billed in between, otherwise the new invoice is rolled back.
  const invoiceId = db.transaction(() => {
    const invoice = createInvoice({
      customer_id: customerId,
      issue_date: todayIso(),
      currency: expense.currency,
      items: [rebilledLine(expense)],
    });
    const claim = db.run(
      "UPDATE expenses SET billed_invoice_id = ?, updated_at = datetime('now') WHERE id = ? AND billed_invoice_id IS NULL",
      [invoice.id, id],
    );
    if (claim.changes !== 1) throw new RebillConflict();
    return invoice.id;
  });
  try {
    return { success: true, invoice_id: invoiceId() };
  } catch (err) {
    if (err instanceof RebillConflict)
      return { success: false, error: "Expense already re-billed" };
    throw err;
  }
}

/**
 * Re-bill several expenses at once: one draft invoice per customer and currency,
 * with a line for each expense, oldest first. All of them or none. Returns the
 * invoice each expense went onto.
 */
export function rebillExpenses(ids: string[]): { id: string; invoice_id: string }[] {
  const db = getDb();
  const wanted = [...new Set(ids)];
  return db.transaction(() => {
    const picked = db
      .query(
        `SELECT e.*, c.name AS customer_name FROM expenses e
         LEFT JOIN customers c ON c.id = e.customer_id
         WHERE e.id IN (${wanted.map(() => "?").join(",")})
         ORDER BY e.expense_date, e.created_at, e.rowid`,
      )
      .all(...wanted) as (Expense & { customer_name: string | null })[];

    if (picked.length < wanted.length) {
      const found = new Set(picked.map((expense) => expense.id));
      const id = wanted.find((id) => !found.has(id));
      throw new HttpError(404, `Expense not found: ${id}`, undefined, "REBILL_REFUSED", {
        reason: "not_found",
        id,
      });
    }

    const groups = new Map<string, typeof picked>();
    for (const expense of picked) {
      const reason = rebillRefusal(expense);
      if (reason) {
        const { id, expense_date, total, currency, customer_name } = expense;
        const name = rebilledText(expense);
        const about = [name, expense_date, `${total} ${currency}`, customer_name].filter(Boolean);
        throw new HttpError(
          409,
          `${REBILL_REFUSALS[reason]}: ${about.join(", ")}`,
          undefined,
          "REBILL_REFUSED",
          { reason, id, name, expense_date, total, currency, customer_name },
        );
      }
      const key = `${expense.customer_id} ${expense.currency}`;
      const group = groups.get(key);
      if (group) group.push(expense);
      else groups.set(key, [expense]);
    }

    const claim = db.prepare(
      "UPDATE expenses SET billed_invoice_id = ?, updated_at = datetime('now') WHERE id = ?",
    );
    return [...groups.values()].flatMap((group) => {
      const invoice = createInvoice({
        customer_id: group[0]!.customer_id!,
        issue_date: todayIso(),
        currency: group[0]!.currency,
        items: group.map((expense, i) => ({ ...rebilledLine(expense), sort_order: i })),
      });
      return group.map(({ id }) => {
        claim.run(invoice.id, id);
        return { id, invoice_id: invoice.id };
      });
    });
  })();
}
