import { getDb } from "../database/connection";
import type { Customer } from "../types/customer";
import { todayIso, toIsoDate } from "../utils/date";
import { statementRecipients } from "../utils/email-address";
import { balanceOn, DISCOUNT_DATE } from "./customer-account";
import { isEmailConfigured } from "./email.service";
import { OPEN_AMOUNT, SMALL_DIFFERENCE, TAKEN_BACK } from "./open-amount";
import { advanceDate } from "./recurring.service";
import { JUST_IMPORTED } from "./reminder.service";
import { closeInterruptedSends } from "./send-log";
import { getAllSettings, getSetting, updateSettings } from "./settings.service";
import { MAY_RETRY, sendStatement } from "./statement-send.service";

// Statements that go out on their own: every week, month or quarter, on a day
// the workspace picks, each customer gets the statement of the last full period.

export const STATEMENT_FREQUENCIES = ["weekly", "monthly", "quarterly"] as const;
export type StatementFrequency = (typeof STATEMENT_FREQUENCIES)[number];

/** Who gets one: customers who owe something, who owe something past due, or who had any activity. */
export const STATEMENT_FILTERS = ["open", "overdue", "activity"] as const;
export type StatementFilter = (typeof STATEMENT_FILTERS)[number];

/** The most emails one scheduler run sends. The rest go out on the next runs. */
const MAX_EMAILS_PER_RUN = 100;

/** How long a run waits for customers whose invoices were just imported. */
const MAX_DAYS_WAITING = 2;

/** After this many failures in a row the mail server is the likely cause, so the run stops. */
const MAX_FAILURES_IN_A_ROW = 3;

interface Period {
  from: string;
  to: string;
}

interface StatementSchedule {
  enabled: boolean;
  frequency: StatementFrequency;
  /** Weekday 1 (Monday) to 7 when weekly, else the day of the month, 1 to 28. */
  day: number;
  filter: StatementFilter;
  /** The next day statements go out on, or "" when the schedule is off. */
  nextRun: string;
}

function readSchedule(settings: Record<string, string>): StatementSchedule {
  return {
    enabled: settings.statement_auto_enabled === "true",
    frequency:
      STATEMENT_FREQUENCIES.find((f) => f === settings.statement_auto_frequency) ?? "monthly",
    day: Number(settings.statement_auto_day) || 1,
    filter: STATEMENT_FILTERS.find((f) => f === settings.statement_auto_filter) ?? "open",
    nextRun: settings.statement_next_run_date || "",
  };
}

/** What is wrong with the schedule in these settings, or null. An empty value means the default. */
export function statementScheduleError(settings: Record<string, string>): string | null {
  const oneOf = (key: string, values: readonly string[]) =>
    settings[key] && !values.includes(settings[key])
      ? `Setting "${key}" must be one of: ${values.join(", ")}`
      : null;
  const error =
    oneOf("statement_auto_enabled", ["true", "false"]) ??
    oneOf("statement_auto_frequency", STATEMENT_FREQUENCIES) ??
    oneOf("statement_auto_filter", STATEMENT_FILTERS);
  if (error) return error;

  const day = settings.statement_auto_day;
  if (!day) return null;
  const weekly = settings.statement_auto_frequency === "weekly";
  if (/^[1-9]\d?$/.test(day) && Number(day) <= (weekly ? 7 : 28)) return null;
  return weekly
    ? 'Setting "statement_auto_day" must be a weekday from 1 (Monday) to 7 (Sunday)'
    : 'Setting "statement_auto_day" must be a day of the month from 1 to 28';
}

// Dates are counted in UTC, like todayIso().
const utcDate = (iso: string) => new Date(`${iso}T00:00:00Z`);
const monthsIn = (frequency: StatementFrequency) => (frequency === "quarterly" ? 3 : 1);

/** The first day of the month or quarter `d` is in. */
function periodStart(d: Date, frequency: StatementFrequency): Date {
  const month = d.getUTCMonth();
  return new Date(Date.UTC(d.getUTCFullYear(), month - (month % monthsIn(frequency)), 1));
}

/** The latest day up to and including `today` that the schedule runs on. */
export function latestRunDay(
  { frequency, day }: Pick<StatementSchedule, "frequency" | "day">,
  today: string,
): string {
  const d = utcDate(today);
  if (frequency === "weekly") {
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() - day + 7) % 7));
    return toIsoDate(d);
  }
  const run = periodStart(d, frequency);
  run.setUTCDate(day);
  if (run > d) run.setUTCMonth(run.getUTCMonth() - monthsIn(frequency));
  return toIsoDate(run);
}

/** The first day after `today` that the schedule runs on. */
export function nextRunDay(
  schedule: Pick<StatementSchedule, "frequency" | "day">,
  today: string,
): string {
  const latest = latestRunDay(schedule, today);
  return schedule.frequency === "weekly"
    ? advanceDate(latest, "weekly", 1)
    : advanceDate(latest, "monthly", monthsIn(schedule.frequency));
}

/** The last full week (Monday to Sunday), month or quarter before `day`. */
export function lastFullPeriod(frequency: StatementFrequency, day: string): Period {
  const d = utcDate(day);
  if (frequency === "weekly") {
    d.setUTCDate(d.getUTCDate() - (d.getUTCDay() || 7));
    const to = toIsoDate(d);
    return { from: advanceDate(to, "daily", -6), to };
  }
  const start = toIsoDate(periodStart(d, frequency));
  return {
    from: advanceDate(start, "monthly", -monthsIn(frequency)),
    to: advanceDate(start, "daily", -1),
  };
}

/**
 * The next run date to store with a settings save, or undefined to leave it.
 * It is always after today, so turning the schedule on never sends on the
 * same day. Changing only who gets a statement keeps the date.
 */
export function nextRunAfterSave(
  before: Record<string, string>,
  after: Record<string, string>,
): string | undefined {
  const old = readSchedule(before);
  const now = readSchedule(after);
  if (!now.enabled) return old.nextRun ? "" : undefined;
  const same = old.enabled && old.frequency === now.frequency && old.day === now.day;
  if (same && old.nextRun) return undefined;
  return nextRunDay(now, todayIso());
}

// The figures of buildStatementData(), as SQL over a customer `c`, so a run can
// tell who is due without building every customer's statement.
const RATE = "COALESCE(NULLIF(i.exchange_rate, 0), 1)";

const CLOSING_BALANCE = `(
  (SELECT COALESCE(SUM(i.total * ${RATE}), 0) FROM invoices i
   WHERE i.customer_id = c.id AND i.deleted_at IS NULL
     AND i.status NOT IN ('draft', 'voided') AND i.issue_date <= $to)
  - (SELECT COALESCE(SUM(p.amount * ${RATE}), 0) FROM payments p
     JOIN invoices i ON p.invoice_id = i.id
     WHERE i.customer_id = c.id AND i.deleted_at IS NULL
       AND i.status != 'voided' AND i.type IS NOT 'credit_note' AND p.payment_date <= $to)
  - (SELECT COALESCE(SUM(i.cash_discount_applied * ${RATE}), 0) FROM invoices i
     WHERE i.customer_id = c.id AND i.deleted_at IS NULL
       AND i.status NOT IN ('draft', 'voided') AND ${DISCOUNT_DATE} <= $to)
  - (SELECT COALESCE(SUM(${SMALL_DIFFERENCE} * ${RATE}), 0) FROM invoices i
     WHERE i.customer_id = c.id AND i.deleted_at IS NULL
       AND i.status NOT IN ('draft', 'voided') AND i.written_off_at <= $to)
  + (SELECT COALESCE(SUM(${TAKEN_BACK("discount", "credited", "total")} * rate), 0) FROM (
       SELECT i.total, ${RATE} AS rate,
              IIF(${DISCOUNT_DATE} <= $to, i.cash_discount_applied, 0) AS discount,
              (SELECT COALESCE(SUM(-cn.total), 0) FROM invoices cn
               WHERE cn.reference_invoice_id = i.id AND cn.type = 'credit_note'
                 AND cn.customer_id = i.customer_id AND cn.deleted_at IS NULL
                 AND cn.status NOT IN ('draft', 'voided') AND cn.issue_date <= $to) AS credited
       FROM invoices i
       WHERE i.customer_id = c.id AND i.deleted_at IS NULL
         AND i.status NOT IN ('draft', 'voided') AND i.cash_discount_applied > 0))
  + (SELECT COALESCE(SUM(i.refunded_amount * ${RATE}), 0) FROM invoices i
     WHERE i.customer_id = c.id AND i.deleted_at IS NULL
       AND i.status NOT IN ('draft', 'voided') AND i.refunded_on <= $to))`;

/**
 * Whether a customer used credit on an invoice. How much of it lowers the
 * balance depends on the credit there was at that point, which SQL can't
 * follow, so CLOSING_BALANCE is not theirs and matchingCustomers() asks for it.
 */
const USED_CREDIT = `EXISTS (
  SELECT 1 FROM payments p JOIN invoices i ON p.invoice_id = i.id
  WHERE i.customer_id = c.id AND i.deleted_at IS NULL AND i.status != 'voided'
    AND i.type IS NOT 'credit_note' AND p.method = 'credit' AND p.payment_date <= $to)`;

const OWES = `(${USED_CREDIT} OR ${CLOSING_BALANCE} > 0.005)`;

/**
 * Whether an invoice `i` can be the reason to send a statement. One written
 * off as a bad debt or in dispute cannot, although a statement that goes out
 * for another invoice still lists it as open.
 */
const GIVES_REASON = "i.status != 'written_off' AND i.disputed_at IS NULL";

/** An invoice on the statement that is still owed today, and gives a reason to send it. */
const stillOwed = (condition = "") => `EXISTS (
  SELECT 1 FROM invoices i
  WHERE i.customer_id = c.id AND i.deleted_at IS NULL AND i.issue_date <= $to
    AND i.status IN ('sent', 'partially_paid', 'overdue') AND ${GIVES_REASON}
    AND (i.type = 'invoice' OR i.type IS NULL) ${condition}
    AND ${OPEN_AMOUNT} > 0)`;

const FILTER_SQL: Record<StatementFilter, string> = {
  open: `${OWES} AND ${stillOwed()}`,
  overdue: `${OWES} AND ${stillOwed("AND i.due_date < $today")}`,
  activity: `(EXISTS (
      SELECT 1 FROM invoices i
      WHERE i.customer_id = c.id AND i.deleted_at IS NULL
        AND i.status NOT IN ('draft', 'voided') AND ${GIVES_REASON}
        AND (i.issue_date BETWEEN $from AND $to OR i.refunded_on BETWEEN $from AND $to))
    OR EXISTS (
      SELECT 1 FROM payments p JOIN invoices i ON p.invoice_id = i.id
      WHERE i.customer_id = c.id AND i.deleted_at IS NULL
        AND i.status != 'voided' AND i.type IS NOT 'credit_note' AND ${GIVES_REASON}
        AND p.method IS NOT 'credit'
        AND p.payment_date BETWEEN $from AND $to))`,
};

type Recipient = Pick<Customer, "id" | "email" | "extra_emails" | "statement_to">;

/** The customers a filter picks for a period, without the ones who opted out. */
function matchingCustomers(
  filter: StatementFilter,
  period: Period,
  condition = "",
  params: Record<string, string> = {},
): Recipient[] {
  const customers = getDb()
    .query(
      `SELECT c.id, c.email, c.extra_emails, c.statement_to, ${USED_CREDIT} AS used_credit
       FROM customers c
       WHERE c.statement_auto = 1 AND ${FILTER_SQL[filter]} ${condition}`,
    )
    .all({ $from: period.from, $to: period.to, $today: todayIso(), ...params }) as (Recipient & {
    used_credit: number;
  })[];
  if (filter === "activity") return customers;
  return customers.filter((c) => !c.used_credit || balanceOn(c.id, period.to) > 0.005);
}

const hasAddress = (customer: Recipient) => statementRecipients(customer).length > 0;

const LOG_ROWS = `FROM statement_log l
  WHERE l.customer_id = c.id AND l.period_from = $from AND l.period_to = $to`;

/**
 * The customers a run still has to send a period to: not the ones who have had
 * it, by the schedule or by hand, and not the ones whose tries are used up.
 * Customers not tried yet come first, so a wrong address holds nobody up.
 */
function pendingCustomers(filter: StatementFilter, period: Period, customerId?: string) {
  return matchingCustomers(
    filter,
    period,
    `${customerId ? "AND c.id = $customer" : ""}
     AND NOT EXISTS (SELECT 1 ${LOG_ROWS} AND NOT ${MAY_RETRY})
     ORDER BY EXISTS (SELECT 1 ${LOG_ROWS} AND l.kind = 'auto'), c.created_at, c.id`,
    customerId ? { $customer: customerId } : {},
  ).filter(hasAddress);
}

const waitsAfterImport = (customerId: string) =>
  getDb()
    .query(`SELECT 1 FROM invoices i WHERE i.customer_id = ? AND ${JUST_IMPORTED} LIMIT 1`)
    .get(customerId) !== null;

/**
 * Sends the statements that are due. Called on every scheduler run: one that
 * stops early, because of the limits above, `budgetMs` or the mail server,
 * leaves the next run date where it is, and the next call carries on. So does
 * one with customers whose invoices were just imported: they get theirs a day
 * after the import, or two days after the day the schedule ran on when more
 * invoices come in every day.
 *
 * The period is the last full one before the latest day the schedule ran on,
 * not before today. So a run that carries on past midnight, or catches up on a
 * missed day in the next month, does not jump to a period whose day is yet to
 * come. After a long stop only that latest period goes out.
 */
export async function processAllStatements(
  budgetMs = Number.POSITIVE_INFINITY,
): Promise<{ sent: number; errors: number }> {
  const result = { sent: 0, errors: 0 };
  closeInterruptedSends("statement_log");

  const started = Date.now();
  const today = todayIso();
  const schedule = readSchedule(getAllSettings());
  const { filter, frequency, nextRun } = schedule;
  if (!schedule.enabled || !nextRun || nextRun > today) return result;
  if (!(await isEmailConfigured())) return result;

  const runDay = latestRunDay(schedule, today);
  const mayWait = today < advanceDate(runDay, "daily", MAX_DAYS_WAITING);
  const period = lastFullPeriod(frequency, runDay);
  updateSettings({ statement_last_run: JSON.stringify({ date: today, ...period }) });

  let failuresInARow = 0;
  for (const { id } of pendingCustomers(filter, period)) {
    if (
      result.sent + result.errors >= MAX_EMAILS_PER_RUN ||
      failuresInARow >= MAX_FAILURES_IN_A_ROW ||
      Date.now() - started >= budgetMs ||
      !(await isEmailConfigured()) ||
      // Turned off, or moved to another day, while this run was sending.
      getSetting("statement_next_run_date") !== nextRun
    ) {
      return result;
    }
    if (mayWait && waitsAfterImport(id)) continue;
    // Paid, opted out or sent by hand since the list was made.
    if (pendingCustomers(filter, period, id).length === 0) continue;

    const sent = await sendStatement(id, { ...period, kind: "auto" });
    if (sent.success) {
      result.sent++;
      failuresInARow = 0;
    } else if (sent.status === 502) {
      result.errors++;
      failuresInARow++;
    }
  }

  // Failed ones are tried again on the next runs; the date moves when nobody is left.
  if (pendingCustomers(filter, period).length === 0) {
    getDb().run(
      `UPDATE settings SET value = ?, updated_at = datetime('now')
       WHERE key = 'statement_next_run_date' AND value = ?`,
      [nextRunDay(schedule, today), nextRun],
    );
  }
  return result;
}

export interface StatementScheduleStatus {
  /** Who would get a statement if they went out now, for the last full period. */
  preview: Period & { customers: number; without_email: number };
  /** When the first ones go out once these choices are saved and on. */
  next_run: string;
  /** The latest run, still going or done; null before the first. */
  last_run:
    | (Period & {
        date: string;
        sent: number;
        failed: number;
        /** The first of the customers whose statement did not go out. */
        failed_customers: { id: string; name: string }[];
      })
    | null;
}

/** What Settings shows about the schedule, with the choices in its form over the stored ones. */
export function statementScheduleStatus(choices: Record<string, string>): StatementScheduleStatus {
  const settings = getAllSettings();
  const chosen = { ...settings, ...choices, statement_auto_enabled: "true" };
  const { filter, frequency, nextRun } = readSchedule(chosen);
  const next_run = nextRunAfterSave(settings, chosen) ?? nextRun;
  const period = lastFullPeriod(frequency, todayIso());
  const matching = matchingCustomers(filter, period);
  const customers = matching.filter(hasAddress).length;
  const preview = { ...period, customers, without_email: matching.length - customers };

  if (!settings.statement_last_run) return { preview, next_run, last_run: null };
  const run = JSON.parse(settings.statement_last_run) as Period & { date: string };
  const db = getDb();
  const { sent } = db
    .query(
      `SELECT COUNT(*) AS sent FROM statement_log
       WHERE kind = 'auto' AND status = 'sent' AND period_from = ? AND period_to = ?`,
    )
    .get(run.from, run.to) as { sent: number };
  // One sent again by hand since then is no longer missing.
  const failed = db
    .query(
      `SELECT c.id, c.name FROM statement_log l JOIN customers c ON c.id = l.customer_id
       WHERE l.kind = 'auto' AND l.status = 'failed' AND l.period_from = $from AND l.period_to = $to
         AND NOT EXISTS (
           SELECT 1 FROM statement_log m
           WHERE m.customer_id = l.customer_id AND m.kind = 'manual' AND m.status = 'sent'
             AND m.period_from = l.period_from AND m.period_to = l.period_to)
       ORDER BY c.name`,
    )
    .all({ $from: run.from, $to: run.to }) as { id: string; name: string }[];
  return {
    preview,
    next_run,
    last_run: { ...run, sent, failed: failed.length, failed_customers: failed.slice(0, 5) },
  };
}
