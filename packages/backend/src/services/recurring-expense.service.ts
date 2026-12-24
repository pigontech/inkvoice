import crypto from "node:crypto";
import { getDb } from "../database/connection";
import type { Expense } from "../types/expense";
import { todayIso } from "../utils/date";
import { logger } from "../utils/logger";
import { logActivity } from "./activity.service";
import { newDocumentCurrency } from "./exchange-rate.service";
import { createExpense, deriveTotals } from "./expense.service";
import { advanceDate, checkCustomer, checkEndDate, claimRun, invalid } from "./recurring.service";

// Expenses that come back: rent, hosting, insurance. The dates, the end and the
// claim of a run are those of recurring invoices (recurring.service.ts).

export interface RecurringExpense {
  id: string;
  vendor: string | null;
  category: string | null;
  description: string | null;
  amount: number;
  tax_id: string | null;
  currency: string;
  customer_id: string | null;
  is_billable: number;
  notes: string | null;
  frequency: string;
  interval_value: number;
  next_run_date: string;
  /** The day of the month it started on, so that 31 January leads to 31 March. */
  run_day: number;
  end_date: string | null;
  status: string;
  total_generated: number;
  last_generated_at: string | null;
  created_at: string;
  updated_at: string;
}

/** A schedule as the app shows it, with the total its next expense has. */
export interface RecurringExpenseRow extends RecurringExpense {
  customer_name: string | null;
  tax_name: string | null;
  total: number;
}

/** What each new expense takes over. */
const COPIED = [
  "vendor",
  "category",
  "description",
  "amount",
  "tax_id",
  "currency",
  "customer_id",
  "is_billable",
  "notes",
] as const;

type Copied = Partial<Pick<Expense, (typeof COPIED)[number]>>;

export interface ScheduleData {
  frequency: string;
  interval_value?: number;
  end_date?: string | null;
}

export type RecurringExpenseData = Copied & ScheduleData & { next_run_date: string };

const SELECT = `SELECT r.*, c.name AS customer_name, t.name AS tax_name FROM recurring_expenses r
  LEFT JOIN customers c ON r.customer_id = c.id
  LEFT JOIN tax_definitions t ON r.tax_id = t.id`;

type StoredRow = Omit<RecurringExpenseRow, "total">;

const withTotal = (row: StoredRow): RecurringExpenseRow => ({
  ...row,
  total: deriveTotals(row.amount, row.tax_id).total,
});

/** The active ones first, by their next date. */
export function listRecurringExpenses(): RecurringExpenseRow[] {
  const rows = getDb()
    .query(`${SELECT} ORDER BY r.status = 'completed', r.next_run_date, r.created_at`)
    .all() as StoredRow[];
  return rows.map(withTotal);
}

export function getRecurringExpense(id: string): RecurringExpenseRow | null {
  const row = getDb().query(`${SELECT} WHERE r.id = ?`).get(id) as StoredRow | null;
  return row && withTotal(row);
}

const dayOf = (date: string) => Number(date.slice(8, 10));

function checkBillable(isBillable: number, customerId: string | null | undefined): void {
  if (isBillable === 1 && !customerId) {
    throw invalid("is_billable", "A billable expense needs a customer");
  }
}

function checkTax(id: string): void {
  if (!getDb().query("SELECT 1 FROM tax_definitions WHERE id = ?").get(id)) {
    throw invalid("tax_id", "Tax not found");
  }
}

export function createRecurringExpense(
  data: RecurringExpenseData,
  runDay = dayOf(data.next_run_date),
): RecurringExpenseRow {
  checkEndDate(data.next_run_date, data.end_date);
  checkBillable(data.is_billable ?? 0, data.customer_id);
  if (data.customer_id) checkCustomer(data.customer_id);
  if (data.tax_id) checkTax(data.tax_id);

  const id = crypto.randomBytes(16).toString("hex");
  getDb().run(
    `INSERT INTO recurring_expenses (id, vendor, category, description, amount, tax_id, currency,
       customer_id, is_billable, notes, frequency, interval_value, next_run_date, run_day, end_date)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      data.vendor || null,
      data.category || null,
      data.description || null,
      data.amount ?? 0,
      data.tax_id || null,
      data.currency || newDocumentCurrency(),
      data.customer_id || null,
      data.is_billable ?? 0,
      data.notes || null,
      data.frequency,
      data.interval_value || 1,
      data.next_run_date,
      runDay,
      data.end_date || null,
    ],
  );
  return getRecurringExpense(id)!;
}

/**
 * Repeats an expense that is there: it is the first of its schedule, the next
 * one follows a period later. Null when there is no such expense.
 */
export function repeatExpense(expenseId: string, data: ScheduleData): RecurringExpenseRow | null {
  const db = getDb();
  const expense = db.query("SELECT * FROM expenses WHERE id = ?").get(expenseId) as Expense | null;
  if (!expense) return null;
  if (expense.recurring_expense_id) {
    throw invalid("expense_id", "This expense already belongs to a schedule");
  }
  const first = expense.expense_date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(first)) throw invalid("expense_id", "The expense has no date");
  const runDay = dayOf(first);
  const copied = Object.fromEntries(COPIED.map((field) => [field, expense[field]])) as Copied;
  // An older one can be billable without a customer.
  if (!copied.customer_id) copied.is_billable = 0;

  return db.transaction(() => {
    const schedule = createRecurringExpense(
      {
        ...copied,
        ...data,
        next_run_date: advanceDate(first, data.frequency, data.interval_value || 1, runDay),
      },
      runDay,
    );
    db.run("UPDATE expenses SET recurring_expense_id = ? WHERE id = ?", [schedule.id, expenseId]);
    return schedule;
  })();
}

/** Changes the schedule and the expenses still to come, never the ones it made. */
export function updateRecurringExpense(
  id: string,
  data: Partial<RecurringExpenseData>,
): RecurringExpenseRow | null {
  const existing = getRecurringExpense(id);
  if (!existing) return null;
  checkEndDate(
    data.next_run_date ?? existing.next_run_date,
    data.end_date !== undefined ? data.end_date : existing.end_date,
  );
  checkBillable(
    data.is_billable ?? existing.is_billable,
    data.customer_id !== undefined ? data.customer_id : existing.customer_id,
  );
  if (data.customer_id) checkCustomer(data.customer_id);
  if (data.tax_id) checkTax(data.tax_id);

  // Only what the request names changes; null or "" clears a field.
  const sets: string[] = [];
  const values: (string | number | null)[] = [];
  const set = (column: string, value: string | number | null) => {
    sets.push(`${column} = ?`);
    values.push(value);
  };
  for (const field of COPIED) {
    const value = data[field];
    if (value === undefined) continue;
    if (field === "currency" && !value) continue;
    set(field, field === "is_billable" || field === "amount" ? (value ?? 0) : value || null);
  }
  if (data.frequency !== undefined) set("frequency", data.frequency);
  if (data.interval_value !== undefined) set("interval_value", data.interval_value);
  if (data.end_date !== undefined) set("end_date", data.end_date || null);
  // The same date sent back is no new day: on 28 February it can be the 31st.
  if (data.next_run_date !== undefined && data.next_run_date !== existing.next_run_date) {
    set("next_run_date", data.next_run_date);
    set("run_day", dayOf(data.next_run_date));
  }
  if (sets.length > 0) {
    getDb().run(
      `UPDATE recurring_expenses SET ${sets.join(", ")}, updated_at = datetime('now') WHERE id = ?`,
      [...values, id],
    );
  }
  return getRecurringExpense(id);
}

export function pauseRecurringExpense(id: string): boolean {
  return (
    getDb().run(
      `UPDATE recurring_expenses SET status = 'paused', updated_at = datetime('now')
       WHERE id = ? AND status = 'active'`,
      [id],
    ).changes > 0
  );
}

/**
 * Goes on with the first date of the schedule that is not over: the periods of
 * the pause are not made up for, and rent due on the 1st stays due on the 1st.
 */
export function resumeRecurringExpense(id: string): boolean {
  const existing = getRecurringExpense(id);
  if (existing?.status !== "paused") return false;
  const today = todayIso();
  let next = existing.next_run_date;
  while (next < today) {
    next = advanceDate(next, existing.frequency, existing.interval_value, existing.run_day);
  }
  const over = existing.end_date && next > existing.end_date;
  getDb().run(
    `UPDATE recurring_expenses SET status = ?, next_run_date = ?, updated_at = datetime('now')
     WHERE id = ? AND status = 'paused'`,
    [over ? "completed" : "active", next, id],
  );
  return true;
}

/** Deletes the schedule. The expenses it made stay and lose their link to it. */
export function deleteRecurringExpense(id: string): boolean {
  const db = getDb();
  return db.transaction(() => {
    db.run("UPDATE expenses SET recurring_expense_id = NULL WHERE recurring_expense_id = ?", [id]);
    return db.run("DELETE FROM recurring_expenses WHERE id = ?", [id]).changes > 0;
  })();
}

/** The most expenses one schedule adds in a run; the next run goes on from there. */
export const MAX_PER_RUN = 12;

/** Adds the expense that is due next, dated on the day it was due. */
function addNext(id: string, today: string): Expense | null {
  const db = getDb();
  return db.transaction(() => {
    const schedule = getRecurringExpense(id);
    if (schedule?.status !== "active" || schedule.next_run_date > today) return null;
    if (!claimRun("recurring_expenses", schedule)) return null;
    const copied = Object.fromEntries(COPIED.map((field) => [field, schedule[field]])) as Copied;
    return createExpense({
      ...copied,
      expense_date: schedule.next_run_date,
      recurring_expense_id: id,
    });
  })();
}

/** Adds what is due on one schedule, one expense per period, and says so in the activity. */
export function runRecurringExpense(id: string): number {
  const today = todayIso();
  const added: Expense[] = [];
  while (added.length < MAX_PER_RUN) {
    const expense = addNext(id, today);
    if (!expense) break;
    added.push(expense);
  }
  for (const { id: expenseId, vendor, total } of added) {
    logActivity({
      user_name: "System",
      action: "created",
      resource_type: "expense",
      resource_id: expenseId,
      metadata: { vendor, amount: total },
    });
  }
  if (added.length > 1) {
    const after = getRecurringExpense(id);
    const more = after?.status === "active" && after.next_run_date <= today;
    logActivity({
      user_name: "System",
      resource_type: "expense",
      action: more ? "caught_up_partly" : "caught_up",
      metadata: { vendor: added[0].vendor || added[0].category, count: added.length },
    });
  }
  return added.length;
}

export function processRecurringExpenses(): { generated: number; errors: number } {
  const due = getDb()
    .query("SELECT id FROM recurring_expenses WHERE status = 'active' AND next_run_date <= ?")
    .all(todayIso()) as { id: string }[];
  let generated = 0;
  let errors = 0;
  for (const { id } of due) {
    try {
      generated += runRecurringExpense(id);
    } catch (err) {
      errors++;
      logger.error({ err, recurringExpenseId: id }, "Recurring expense failed");
    }
  }
  return { generated, errors };
}
