import crypto from "node:crypto";
import { getDb } from "../database/connection";
import { todayIso, toIsoDate } from "../utils/date";
import { HttpError } from "../utils/http-error";
import { logger } from "../utils/logger";
import { copyLines, createInvoice, finaliseForSending, getInvoice } from "./invoice.service";
import { copyAttachments, listCustomerFiles } from "./invoice-attachment.service";
import { sendInvoiceEmail } from "./invoice-send.service";

export interface RecurringInvoice {
  id: string;
  customer_id: string;
  template_invoice_id: string;
  frequency: string;
  interval_value: number;
  next_run_date: string;
  /** The day of the month it started on, which next_run_date loses in a shorter month. */
  run_day: number;
  end_date: string | null;
  status: string;
  auto_send: number;
  auto_bill: number;
  /** 0 on a schedule from before version 60 that nobody has saved since. */
  copies_cash_discount: number;
  total_generated: number;
  last_generated_at: string | null;
  created_at: string;
  updated_at: string;
}

/** A schedule as the app shows it. */
export interface RecurringProfile extends RecurringInvoice {
  customer_name: string;
  /** Names of the files the customer gets with every new invoice: the ones on the invoice it repeats. */
  files: string[];
}

interface CreateRecurringData {
  customer_id: string;
  template_invoice_id: string;
  frequency: string;
  interval_value?: number;
  next_run_date: string;
  end_date?: string | null;
  auto_send?: boolean;
  auto_bill?: boolean;
}

export function listRecurring(params?: { status?: string }): RecurringProfile[] {
  const db = getDb();
  const conditions: string[] = [];
  const queryParams: string[] = [];

  if (params?.status) {
    conditions.push("r.status = ?");
    queryParams.push(params.status);
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const rows = db
    .query(
      `SELECT r.*, c.name as customer_name FROM recurring_invoices r
       LEFT JOIN customers c ON r.customer_id = c.id
       ${where} ORDER BY r.next_run_date ASC`,
    )
    .all(...queryParams) as Omit<RecurringProfile, "files">[];
  return rows.map(withFiles);
}

export function getRecurring(id: string): RecurringProfile | null {
  const db = getDb();
  const row = db
    .query(
      `SELECT r.*, c.name as customer_name FROM recurring_invoices r
       LEFT JOIN customers c ON r.customer_id = c.id WHERE r.id = ?`,
    )
    .get(id) as Omit<RecurringProfile, "files"> | null;
  return row && withFiles(row);
}

function withFiles(row: Omit<RecurringProfile, "files">): RecurringProfile {
  return { ...row, files: listCustomerFiles(row.template_invoice_id).map((f) => f.file_name) };
}

/** Will a schedule, also a paused one, make new invoices from this one? */
export function isRepeated(invoiceId: string): boolean {
  return !!getDb()
    .query(
      "SELECT 1 FROM recurring_invoices WHERE template_invoice_id = ? AND status IN ('active', 'paused')",
    )
    .get(invoiceId);
}

export function invalid(field: string, message: string): HttpError {
  return new HttpError(400, message, { [field]: [message] }, "VALIDATION_FAILED");
}

/**
 * What a schedule points at must exist: the customer, and a regular invoice
 * that is not in the trash to copy from. Checked here so a bad id is a 400
 * instead of a foreign key failure.
 */
function checkReferences(data: Partial<CreateRecurringData>): void {
  if (data.customer_id !== undefined) checkCustomer(data.customer_id);
  if (data.template_invoice_id !== undefined) {
    const template = getDb()
      .query("SELECT 1 FROM invoices WHERE id = ? AND deleted_at IS NULL AND type = 'invoice'")
      .get(data.template_invoice_id);
    if (!template) throw invalid("template_invoice_id", "Template invoice not found");
  }
}

export function checkCustomer(id: string): void {
  const customer = getDb().query("SELECT 1 FROM customers WHERE id = ?").get(id);
  if (!customer) throw invalid("customer_id", "Customer not found");
}

export function checkEndDate(nextRunDate: string, endDate: string | null | undefined): void {
  if (endDate && endDate < nextRunDate) {
    throw invalid("end_date", "The end date is before the start date");
  }
}

/** The day of the month of a date. */
export const dayOf = (date: string) => Number(date.slice(8, 10));

export function createRecurring(data: CreateRecurringData): RecurringProfile {
  checkReferences(data);
  checkEndDate(data.next_run_date, data.end_date);
  const db = getDb();
  const id = crypto.randomBytes(16).toString("hex");

  db.run(
    `INSERT INTO recurring_invoices (id, customer_id, template_invoice_id, frequency, interval_value, next_run_date, run_day, end_date, auto_send, auto_bill, copies_cash_discount)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    [
      id,
      data.customer_id,
      data.template_invoice_id,
      data.frequency,
      data.interval_value || 1,
      data.next_run_date,
      dayOf(data.next_run_date),
      data.end_date || null,
      data.auto_send ? 1 : 0,
      data.auto_bill ? 1 : 0,
    ],
  );

  return getRecurring(id)!;
}

export function updateRecurring(
  id: string,
  data: Partial<CreateRecurringData>,
): RecurringProfile | null {
  const existing = getRecurring(id);
  if (!existing) return null;
  checkReferences(data);
  checkEndDate(
    data.next_run_date ?? existing.next_run_date,
    data.end_date !== undefined ? data.end_date : existing.end_date,
  );

  // Only what the request names changes; an end date sent as null clears it.
  const sets: string[] = [];
  const values: (string | number | null)[] = [];
  const set = (column: string, value: string | number | null) => {
    sets.push(`${column} = ?`);
    values.push(value);
  };
  if (data.customer_id !== undefined) set("customer_id", data.customer_id);
  if (data.template_invoice_id !== undefined) set("template_invoice_id", data.template_invoice_id);
  if (data.frequency !== undefined) set("frequency", data.frequency);
  if (data.interval_value !== undefined) set("interval_value", data.interval_value);
  if (data.next_run_date !== undefined) set("next_run_date", data.next_run_date);
  const runDay = newRunDay(existing, data);
  if (runDay !== undefined) set("run_day", runDay);
  if (data.end_date !== undefined) set("end_date", data.end_date || null);
  if (data.auto_send !== undefined) set("auto_send", data.auto_send ? 1 : 0);
  if (data.auto_bill !== undefined) set("auto_bill", data.auto_bill ? 1 : 0);
  if (sets.length > 0) {
    getDb().run(
      `UPDATE recurring_invoices SET ${sets.join(", ")}, copies_cash_discount = 1,
         updated_at = datetime('now') WHERE id = ?`,
      [...values, id],
    );
  }

  return getRecurring(id);
}

export function pauseRecurring(id: string): boolean {
  const db = getDb();
  const result = db.run(
    "UPDATE recurring_invoices SET status = 'paused', updated_at = datetime('now') WHERE id = ? AND status = 'active'",
    [id],
  );
  return result.changes > 0;
}

export function resumeRecurring(id: string): boolean {
  const db = getDb();
  const existing = getRecurring(id);
  if (!existing || existing.status !== "paused") return false;

  // If next_run_date is in the past, start again today, on today's day of the month
  const today = todayIso();
  const [nextRun, runDay] =
    existing.next_run_date < today
      ? [today, dayOf(today)]
      : [existing.next_run_date, existing.run_day];

  // Paused until after its end, it is over: one more run would be an invoice too many.
  if (existing.end_date && nextRun > existing.end_date) return cancelRecurring(id);

  db.run(
    "UPDATE recurring_invoices SET status = 'active', next_run_date = ?, run_day = ?, updated_at = datetime('now') WHERE id = ?",
    [nextRun, runDay, id],
  );
  return true;
}

export function cancelRecurring(id: string): boolean {
  const db = getDb();
  const result = db.run(
    "UPDATE recurring_invoices SET status = 'completed', updated_at = datetime('now') WHERE id = ? AND status IN ('active', 'paused')",
    [id],
  );
  return result.changes > 0;
}

export function deleteRecurring(id: string): { success: boolean; error?: string } {
  const db = getDb();
  const existing = getRecurring(id);
  if (!existing) return { success: false, error: "Not found" };
  if (existing.total_generated > 0) {
    // Cancel instead of delete
    cancelRecurring(id);
    return { success: true };
  }
  db.run("DELETE FROM recurring_invoices WHERE id = ?", [id]);
  return { success: true };
}

/**
 * The run after `dateStr`, counted in UTC so the server's time zone cannot
 * shift it. Months and years keep the day of the month where the target month
 * has it, and take its last day where it does not: a monthly schedule on the
 * 31st runs on 28 February instead of skipping to 3 March. With `runDay`, the
 * day it started on, it is back on 31 March; without it stays on the 28th.
 */
export function advanceDate(
  dateStr: string,
  frequency: string,
  interval: number,
  runDay?: number,
): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  switch (frequency) {
    case "daily":
      d.setUTCDate(d.getUTCDate() + interval);
      break;
    case "weekly":
      d.setUTCDate(d.getUTCDate() + 7 * interval);
      break;
    case "monthly":
    case "yearly": {
      const months = frequency === "monthly" ? interval : 12 * interval;
      const day = runDay ?? d.getUTCDate();
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() + months);
      const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
      d.setUTCDate(Math.min(day, lastDay));
      break;
    }
  }
  return toIsoDate(d);
}

const byMonth = (frequency: string) => frequency === "monthly" || frequency === "yearly";

/**
 * The day of the month a schedule keeps to after an edit, when that is a new
 * one: with another date, or when daily or weekly runs become monthly ones,
 * which go on from the next date and not from the day it all began.
 */
export function newRunDay(
  existing: Schedule,
  data: { next_run_date?: string; frequency?: string },
): number | undefined {
  const next = data.next_run_date ?? existing.next_run_date;
  const starts = !byMonth(existing.frequency) && byMonth(data.frequency ?? existing.frequency);
  // The same date sent back is no new day: on 28 February it can be the 31st.
  return next !== existing.next_run_date || starts ? dayOf(next) : undefined;
}

/** What the schedules of invoices and of expenses have in common. */
export interface Schedule {
  id: string;
  frequency: string;
  interval_value: number;
  next_run_date: string;
  end_date: string | null;
  /** The day of the month it started on. Only monthly and yearly runs keep to it. */
  run_day: number;
}

/**
 * Takes the run that is due and moves the schedule on to the next one, or ends
 * it. It only matches while next_run_date is still the date read before, so a
 * second run for the same period (a "generate now" during the scheduler pass,
 * say) gets false and must create nothing. Call it in the transaction that
 * creates the record.
 */
export function claimRun(
  table: "recurring_invoices" | "recurring_expenses",
  schedule: Schedule,
): boolean {
  const { id, next_run_date: due, end_date: end } = schedule;
  const next = advanceDate(due, schedule.frequency, schedule.interval_value, schedule.run_day);
  const claim = getDb().run(
    `UPDATE ${table} SET
       total_generated = total_generated + 1,
       last_generated_at = datetime('now'),
       next_run_date = ?,
       status = ?,
       updated_at = datetime('now')
     WHERE id = ? AND status = 'active' AND next_run_date = ?`,
    [next, end && next > end ? "completed" : "active", id, due],
  );
  return claim.changes === 1;
}

/**
 * Optional plan-limit hook registered by a downstream overlay. When set, the
 * scheduler calls it before generating a recurring invoice so a free tenant
 * with `max_invoices` already at cap cannot blow past the limit via cron.
 * Returning `{allowed: false}` skips generation for this tick without
 * advancing `next_run_date` — the cycle retries on the next scheduler tick.
 * In self-hosted mode the hook is never registered and the check is a no-op.
 */
export type RecurringLimitChecker = () => { allowed: boolean; reason?: string };
let recurringLimitChecker: RecurringLimitChecker | null = null;
export function setRecurringLimitChecker(check: RecurringLimitChecker | null): void {
  recurringLimitChecker = check;
}

export async function generateInvoice(recurringId: string): Promise<string | null> {
  const recurring = getRecurring(recurringId);
  if (!recurring || recurring.status !== "active") return null;

  const template = getInvoice(recurring.template_invoice_id);
  if (!template) return null;

  // Plan-limit check (registered by an overlay at boot). On block, leave
  // next_run_date untouched so we retry next cycle if the cap clears.
  if (recurringLimitChecker) {
    const result = recurringLimitChecker();
    if (!result.allowed) {
      return null;
    }
  }

  const today = todayIso();
  const db = getDb();

  // Claim this run and create its invoice in one transaction.
  const newInvoice = db.transaction(() => {
    if (!claimRun("recurring_invoices", recurring)) return null;
    // Without the service date: each run bills a new supply.
    const invoice = createInvoice({
      customer_id: recurring.customer_id,
      issue_date: today,
      due_date: template.due_date
        ? advanceDate(today, "daily", dateDiffDays(template.issue_date, template.due_date))
        : null,
      notes: template.notes,
      payment_terms: template.payment_terms,
      currency: template.currency,
      locale: template.locale,
      discount_type: template.discount_type,
      discount_value: template.discount_value,
      // One that charges by itself offers nothing for paying early.
      ...(recurring.copies_cash_discount &&
        recurring.auto_bill !== 1 && {
          cash_discount_type: template.cash_discount_type,
          cash_discount_value: template.cash_discount_value,
          cash_discount_days: template.cash_discount_days,
        }),
      template_id: template.template_id,
      email_to: template.email_to,
      prices_include_tax: !!template.prices_include_tax,
      operation_kind: template.operation_kind,
      tags: template.tags,
      custom_fields: template.custom_fields,
      items: copyLines(template),
    });
    copyAttachments(template.id, invoice.id);
    return invoice;
  })();
  if (!newInvoice) return null;

  // Finalise only when the merchant opted in. Profiles left at defaults keep
  // producing drafts, so nobody loses a review step they relied on.
  const shouldFinalise = recurring.auto_send === 1 || recurring.auto_bill === 1;
  if (!shouldFinalise) return newInvoice.id;

  finaliseForSending(newInvoice.id);

  // Charge before emailing: after a successful charge the customer gets the
  // payment confirmation, which brings the invoice, rather than a request for
  // money they have already paid.
  let charged = false;
  let autoBillEmailed = false;
  if (recurring.auto_bill === 1) {
    try {
      const { attemptAutoBill } = await import("./auto-bill.service");
      const result = await attemptAutoBill(newInvoice.id, { recurringId });
      charged = result.status === "succeeded";
      autoBillEmailed = result.emailedPaymentLink;
    } catch (err) {
      logger.error({ err, recurringId, invoiceId: newInvoice.id }, "Auto-bill threw on generation");
    }
  }

  // auto-bill already emailed a payment link on a terminal failure, so sending
  // the auto_send email here too would be a second, identical email. A soft
  // failure with retries pending is the one failure case where auto-bill did
  // not email, so auto_send must still cover it.
  if (recurring.auto_send === 1 && !charged && !autoBillEmailed) {
    // Delivery failure must never roll back a generated invoice or stop the
    // scheduler. Generation and delivery are separate concerns.
    try {
      const sent = await sendInvoiceEmail(newInvoice.id, {
        attachEinvoice: true,
        skipInvalidEinvoice: true,
      });
      if (!sent.success) {
        logger.warn(
          { recurringId, invoiceId: newInvoice.id, error: sent.error },
          "Recurring invoice generated but not emailed",
        );
      }
    } catch (err) {
      logger.error({ err, recurringId, invoiceId: newInvoice.id }, "Recurring send threw");
    }
  }

  return newInvoice.id;
}

export function dateDiffDays(from: string, to: string): number {
  const d1 = new Date(from);
  const d2 = new Date(to);
  return Math.round((d2.getTime() - d1.getTime()) / (1000 * 60 * 60 * 24));
}

export async function processAllDue(): Promise<{
  generated: number;
  errors: number;
}> {
  const db = getDb();
  const today = todayIso();
  const due = db
    .query("SELECT id FROM recurring_invoices WHERE status = 'active' AND next_run_date <= ?")
    .all(today) as { id: string }[];

  let generated = 0;
  let errors = 0;

  for (const row of due) {
    try {
      const invoiceId = await generateInvoice(row.id);
      if (invoiceId) generated++;
      else errors++;
    } catch {
      errors++;
    }
  }

  return { generated, errors };
}
