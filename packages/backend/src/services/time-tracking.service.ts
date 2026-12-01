import { getDb } from "../database/connection";
import { todayIso } from "../utils/date";
import { getBaseCurrency } from "./exchange-rate.service";
import { createInvoice, deleteInvoice, getInvoice } from "./invoice.service";
import { getSetting } from "./settings.service";

export const BILLING_INCREMENT_MINUTES = 15;

export interface TimeBillingTerms {
  customer_id: string;
  hourly_rate: number;
  included_minutes_per_month: number;
  /** First month (YYYY-MM) that earns included minutes. */
  included_from: string | null;
}

export interface TimeEntry {
  id: string;
  customer_id: string;
  work_date: string;
  minutes: number;
  description: string;
  created_at: string;
}

export interface CreditRelease {
  id: string;
  customer_id: string;
  month: string;
  minutes: number;
  expired_year: string;
  created_at: string;
}

export interface MonthBalance {
  month: string;
  worked_minutes: number;
  released_minutes: number;
  credit_before_minutes: number;
  credit_used_minutes: number;
  credit_after_minutes: number;
  overage_minutes: number;
  billed_minutes: number;
  amount: number;
}

export interface TimeSettlement extends MonthBalance {
  customer_id: string;
  invoice_id: string | null;
  created_at: string;
}

export interface ExpiredCredit {
  year: string;
  minutes: number;
  released_minutes: number;
}

type Result<T> = { success: true; data: T } | { success: false; error: string };

const MONTH_PATTERN = /^20\d{2}-(0[1-9]|1[0-2])$/;

export function isMonth(value: string): boolean {
  return MONTH_PATTERN.test(value);
}

function monthOf(date: string): string {
  return date.slice(0, 7);
}

function nextMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

function lastDayOfMonth(month: string): string {
  const [year, m] = month.split("-").map(Number);
  return new Date(Date.UTC(year, m, 0)).toISOString().slice(0, 10);
}

function dueDateFromTerms(issueDate: string, terms: string | null): string | null {
  const trimmed = terms?.trim() ?? "";
  if (/^due on receipt$/i.test(trimmed)) return issueDate;
  const net = trimmed.match(/^net\s+(\d+)$/i);
  if (!net) return null;
  const due = new Date(`${issueDate}T00:00:00Z`);
  due.setUTCDate(due.getUTCDate() + Number(net[1]));
  return due.toISOString().slice(0, 10);
}

export function roundUpToIncrement(minutes: number): number {
  return Math.ceil(minutes / BILLING_INCREMENT_MINUTES) * BILLING_INCREMENT_MINUTES;
}

type BalanceTerms = Pick<
  TimeBillingTerms,
  "hourly_rate" | "included_minutes_per_month" | "included_from"
>;

/**
 * Walks the months up to `month`. Included minutes accrue from
 * `included_from`; released minutes add to the month they were released in.
 * Work draws on the credit first; only the rest is billed, rounded up once
 * per month. On December 31 the remaining credit expires and is reported in
 * `expired` by year, so it can be released again later.
 *
 * `after` is the last closed month and its stored credit, so terms changed
 * later never rewrite credit that closed months already used.
 */
export function calculateMonthBalance(
  terms: BalanceTerms,
  after: { month: string; credit_after_minutes: number } | null,
  workedByMonth: Record<string, number>,
  releasedByMonth: Record<string, number>,
  month: string,
): { balance: MonthBalance; expired: Record<string, number> } {
  const firstActive = [
    terms.included_from,
    ...Object.keys(workedByMonth),
    ...Object.keys(releasedByMonth),
  ]
    .filter((m): m is string => !!m)
    .reduce((min, m) => (m < min ? m : min), month);

  let credit = after?.credit_after_minutes ?? 0;
  let previous = after?.month ?? null;
  let current = after ? nextMonth(after.month) : firstActive;
  const expired: Record<string, number> = {};
  let balance: MonthBalance | null = null;

  while (current <= month) {
    if (previous && previous.slice(0, 4) !== current.slice(0, 4)) {
      expired[previous.slice(0, 4)] = credit;
      credit = 0;
    }
    const earned =
      terms.included_from && current >= terms.included_from ? terms.included_minutes_per_month : 0;
    const released = releasedByMonth[current] ?? 0;
    credit += earned + released;

    const worked = workedByMonth[current] ?? 0;
    const used = Math.min(worked, credit);
    const overage = worked - used;
    const billed = roundUpToIncrement(overage);
    balance = {
      month: current,
      worked_minutes: worked,
      released_minutes: released,
      credit_before_minutes: credit,
      credit_used_minutes: used,
      credit_after_minutes: credit - used,
      overage_minutes: overage,
      billed_minutes: billed,
      amount: Math.round((billed / 60) * terms.hourly_rate * 100) / 100,
    };
    credit -= used;
    previous = current;
    current = nextMonth(current);
  }

  return { balance: balance!, expired };
}

// --- Terms ----------------------------------------------------------------

export function getTerms(customerId: string): TimeBillingTerms | null {
  return getDb()
    .query(
      "SELECT customer_id, hourly_rate, included_minutes_per_month, included_from FROM time_billing_terms WHERE customer_id = ?",
    )
    .get(customerId) as TimeBillingTerms | null;
}

export function saveTerms(
  customerId: string,
  data: Omit<TimeBillingTerms, "customer_id">,
): TimeBillingTerms {
  getDb().run(
    `INSERT INTO time_billing_terms (customer_id, hourly_rate, included_minutes_per_month, included_from)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(customer_id) DO UPDATE SET
       hourly_rate = excluded.hourly_rate,
       included_minutes_per_month = excluded.included_minutes_per_month,
       included_from = excluded.included_from,
       updated_at = datetime('now')`,
    [customerId, data.hourly_rate, data.included_minutes_per_month, data.included_from],
  );
  return getTerms(customerId)!;
}

export function listCustomersWithTerms(): { customer_id: string; name: string }[] {
  return getDb()
    .query(
      `SELECT t.customer_id, c.name FROM time_billing_terms t
       JOIN customers c ON c.id = t.customer_id
       ORDER BY c.name COLLATE NOCASE`,
    )
    .all() as { customer_id: string; name: string }[];
}

// --- Entries --------------------------------------------------------------

export function listEntries(customerId: string, month: string): TimeEntry[] {
  return getDb()
    .query(
      "SELECT * FROM time_entries WHERE customer_id = ? AND substr(work_date, 1, 7) = ? ORDER BY work_date, created_at",
    )
    .all(customerId, month) as TimeEntry[];
}

function latestSettledMonth(customerId: string): string | null {
  const row = getDb()
    .query("SELECT MAX(month) as month FROM time_settlements WHERE customer_id = ?")
    .get(customerId) as { month: string | null };
  return row.month;
}

function isMonthOpen(customerId: string, month: string): boolean {
  const settled = latestSettledMonth(customerId);
  return !settled || month > settled;
}

const SETTLED_ERROR = "This month is already settled";

export function createEntry(
  customerId: string,
  data: { work_date: string; minutes: number; description: string },
): Result<TimeEntry> {
  if (!isMonthOpen(customerId, monthOf(data.work_date))) {
    return { success: false, error: SETTLED_ERROR };
  }
  const row = getDb()
    .query(
      `INSERT INTO time_entries (customer_id, work_date, minutes, description)
       VALUES (?, ?, ?, ?) RETURNING *`,
    )
    .get(customerId, data.work_date, data.minutes, data.description) as TimeEntry;
  return { success: true, data: row };
}

export function deleteEntry(customerId: string, id: string): Result<null> {
  const existing = getDb()
    .query("SELECT * FROM time_entries WHERE id = ? AND customer_id = ?")
    .get(id, customerId) as TimeEntry | null;
  if (!existing) return { success: false, error: "Not found" };
  if (!isMonthOpen(customerId, monthOf(existing.work_date))) {
    return { success: false, error: SETTLED_ERROR };
  }
  getDb().run("DELETE FROM time_entries WHERE id = ?", [id]);
  return { success: true, data: null };
}

// --- Balance --------------------------------------------------------------

function getSettlement(customerId: string, month: string): TimeSettlement | null {
  return getDb()
    .query("SELECT * FROM time_settlements WHERE customer_id = ? AND month = ?")
    .get(customerId, month) as TimeSettlement | null;
}

function minutesByMonth(sql: string, customerId: string, upTo: string): Record<string, number> {
  const rows = getDb().query(sql).all(customerId, upTo) as { month: string; minutes: number }[];
  return Object.fromEntries(rows.map((r) => [r.month, r.minutes]));
}

function walkTo(customerId: string, month: string) {
  const terms = getTerms(customerId) ?? {
    hourly_rate: 0,
    included_minutes_per_month: 0,
    included_from: null,
  };
  const after = getDb()
    .query(
      "SELECT month, credit_after_minutes FROM time_settlements WHERE customer_id = ? AND month < ? ORDER BY month DESC LIMIT 1",
    )
    .get(customerId, month) as { month: string; credit_after_minutes: number } | null;
  const worked = minutesByMonth(
    `SELECT substr(work_date, 1, 7) as month, SUM(minutes) as minutes FROM time_entries
     WHERE customer_id = ? AND substr(work_date, 1, 7) <= ? GROUP BY month`,
    customerId,
    month,
  );
  const released = minutesByMonth(
    `SELECT month, SUM(minutes) as minutes FROM time_credit_releases
     WHERE customer_id = ? AND month <= ? GROUP BY month`,
    customerId,
    month,
  );
  return calculateMonthBalance(terms, after, worked, released, month);
}

/**
 * A closed month reports what was billed; an open one is calculated live.
 * A locked month without a snapshot lies before the first closed month and
 * had no activity, so it stays empty whatever the terms say now.
 */
export function getMonthBalance(customerId: string, month: string): MonthBalance {
  const settlement = getSettlement(customerId, month);
  if (settlement) return settlement;
  if (!isMonthOpen(customerId, month)) {
    return {
      month,
      worked_minutes: 0,
      released_minutes: 0,
      credit_before_minutes: 0,
      credit_used_minutes: 0,
      credit_after_minutes: 0,
      overage_minutes: 0,
      billed_minutes: 0,
      amount: 0,
    };
  }
  return walkTo(customerId, month).balance;
}

/**
 * Credit that expired at the end of `year`, and how much of it was released
 * again. Only a closed December fixes the amount, so an open year reports null.
 */
export function getExpiredCredit(customerId: string, year: string): ExpiredCredit | null {
  const december = getSettlement(customerId, `${year}-12`);
  if (!december) return null;
  const minutes = december.credit_after_minutes;
  const released = getDb()
    .query(
      "SELECT COALESCE(SUM(minutes), 0) as minutes FROM time_credit_releases WHERE customer_id = ? AND expired_year = ?",
    )
    .get(customerId, year) as { minutes: number };
  return { year, minutes, released_minutes: released.minutes };
}

function expiredBefore(customerId: string, month: string): ExpiredCredit[] {
  const rows = getDb()
    .query(
      `SELECT substr(month, 1, 4) as year FROM time_settlements
       WHERE customer_id = ? AND substr(month, 6, 2) = '12' AND substr(month, 1, 4) < ?
       ORDER BY month`,
    )
    .all(customerId, month.slice(0, 4)) as { year: string }[];
  return rows.map((r) => getExpiredCredit(customerId, r.year)!).filter((e) => e.minutes > 0);
}

export function getMonthOverview(customerId: string, month: string) {
  const terms = getTerms(customerId);
  return {
    terms,
    entries: listEntries(customerId, month),
    releases: getDb()
      .query(
        "SELECT * FROM time_credit_releases WHERE customer_id = ? AND month = ? ORDER BY created_at",
      )
      .all(customerId, month) as CreditRelease[],
    balance: getMonthBalance(customerId, month),
    expired: expiredBefore(customerId, month),
    settlement: getSettlement(customerId, month),
    open: isMonthOpen(customerId, month),
  };
}

// --- Releasing expired credit ---------------------------------------------

export function releaseExpiredCredit(
  customerId: string,
  data: { month: string; expired_year: string; minutes: number },
): Result<CreditRelease> {
  if (!isMonthOpen(customerId, data.month)) return { success: false, error: SETTLED_ERROR };
  if (data.month.slice(0, 4) <= data.expired_year) {
    return { success: false, error: "Credit can only be released after it expired" };
  }
  const expired = getExpiredCredit(customerId, data.expired_year);
  if (!expired) return { success: false, error: "Close December of that year first" };
  if (data.minutes > expired.minutes - expired.released_minutes) {
    return { success: false, error: "More minutes than expired" };
  }
  const row = getDb()
    .query(
      `INSERT INTO time_credit_releases (customer_id, month, minutes, expired_year)
       VALUES (?, ?, ?, ?) RETURNING *`,
    )
    .get(customerId, data.month, data.minutes, data.expired_year) as CreditRelease;
  return { success: true, data: row };
}

export function deleteRelease(customerId: string, id: string): Result<null> {
  const release = getDb()
    .query("SELECT * FROM time_credit_releases WHERE id = ? AND customer_id = ?")
    .get(id, customerId) as CreditRelease | null;
  if (!release) return { success: false, error: "Not found" };
  if (!isMonthOpen(customerId, release.month)) return { success: false, error: SETTLED_ERROR };
  getDb().run("DELETE FROM time_credit_releases WHERE id = ?", [id]);
  return { success: true, data: null };
}

// --- Settlement -----------------------------------------------------------

function formatMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}:${String(m).padStart(2, "0")} h`;
}

function formatGermanDate(date: string): string {
  const [y, m, d] = date.split("-");
  return `${d}.${m}.${y}`;
}

function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("de-DE", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, 1)));
}

export function buildTimeStatement(entries: TimeEntry[], balance: MonthBalance): string {
  const lines = [
    `Aufstellung der Zeiten, ${monthLabel(balance.month)}`,
    "",
    ...entries.map(
      (e) => `${formatGermanDate(e.work_date)}  ${formatMinutes(e.minutes)}  ${e.description}`,
    ),
    "",
    `Summe: ${formatMinutes(balance.worked_minutes)}`,
    ...(balance.released_minutes > 0
      ? [`Freigegebenes Guthaben: ${formatMinutes(balance.released_minutes)}`]
      : []),
    `Davon aus Zeitguthaben: ${formatMinutes(balance.credit_used_minutes)}`,
    `Verbleibend: ${formatMinutes(balance.overage_minutes)}, aufgerundet auf 15 Minuten: ${formatMinutes(balance.billed_minutes)}`,
    `Restliches Zeitguthaben: ${formatMinutes(balance.credit_after_minutes)}`,
  ];
  return lines.join("\n");
}

function insertSettlement(customerId: string, balance: MonthBalance, invoiceId: string | null) {
  getDb().run(
    `INSERT INTO time_settlements (customer_id, month, worked_minutes, released_minutes,
       credit_before_minutes, credit_used_minutes, credit_after_minutes, overage_minutes,
       billed_minutes, amount, invoice_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      customerId,
      balance.month,
      balance.worked_minutes,
      balance.released_minutes,
      balance.credit_before_minutes,
      balance.credit_used_minutes,
      balance.credit_after_minutes,
      balance.overage_minutes,
      balance.billed_minutes,
      balance.amount,
      invoiceId,
    ],
  );
}

/**
 * Closes a past month and stores its balance. Earlier months without any
 * activity are closed with it, so every month up to here has a fixed balance. Work beyond the credit becomes
 * a draft invoice with the time statement in its notes; a month fully covered
 * by credit is closed without an invoice. Entries and releases of a closed
 * month can no longer change, since every later month's credit depends on them.
 */
export function settleMonth(
  customerId: string,
  month: string,
  today: string = todayIso(),
): Result<TimeSettlement> {
  if (month >= monthOf(today)) return { success: false, error: "Only past months can be settled" };
  if (!isMonthOpen(customerId, month)) return { success: false, error: SETTLED_ERROR };

  const lastSettled = latestSettledMonth(customerId) ?? "";
  const earlierOpen = getDb()
    .query(
      `SELECT 1 FROM time_entries WHERE customer_id = ?
         AND substr(work_date, 1, 7) > ? AND substr(work_date, 1, 7) < ?
       UNION ALL
       SELECT 1 FROM time_credit_releases WHERE customer_id = ? AND month > ? AND month < ?
       LIMIT 1`,
    )
    .get(customerId, lastSettled, month, customerId, lastSettled, month);
  if (earlierOpen) return { success: false, error: "Settle earlier months first" };

  const terms = getTerms(customerId);
  const balance = walkTo(customerId, month).balance;
  if (balance.billed_minutes > 0 && (!terms || terms.hourly_rate <= 0)) {
    return { success: false, error: "Set an hourly rate first" };
  }

  const db = getDb();
  db.transaction(() => {
    const firstOpen = lastSettled
      ? nextMonth(lastSettled)
      : [terms?.included_from, month].filter((m): m is string => !!m).sort()[0];
    for (let empty = firstOpen; empty < month; empty = nextMonth(empty)) {
      insertSettlement(customerId, walkTo(customerId, empty).balance, null);
    }

    let invoiceId: string | null = null;
    if (balance.billed_minutes > 0 && terms) {
      const paymentTerms = getSetting("default_payment_terms");
      invoiceId = createInvoice({
        customer_id: customerId,
        issue_date: today,
        due_date: dueDateFromTerms(today, paymentTerms),
        payment_terms: paymentTerms,
        service_period_start: `${month}-01`,
        service_period_end: lastDayOfMonth(month),
        currency: getBaseCurrency(),
        notes: buildTimeStatement(listEntries(customerId, month), balance),
        items: [
          {
            description: `Leistungen nach Aufwand, ${monthLabel(month)}`,
            quantity: balance.billed_minutes / 60,
            unit_price: terms.hourly_rate,
            unit: "hour",
          },
        ],
      }).id;
    }
    insertSettlement(customerId, balance, invoiceId);
  })();

  return { success: true, data: getSettlement(customerId, month)! };
}

/** Reopens the latest closed month, as long as its invoice is still a draft. */
export function reopenMonth(customerId: string, month: string): Result<null> {
  if (latestSettledMonth(customerId) !== month) {
    return { success: false, error: "Only the latest settled month can be reopened" };
  }
  if (month.endsWith("-12")) {
    const released = getDb()
      .query(
        "SELECT 1 FROM time_credit_releases WHERE customer_id = ? AND expired_year = ? LIMIT 1",
      )
      .get(customerId, month.slice(0, 4));
    if (released) {
      return { success: false, error: "Undo the releases of this year's expired credit first" };
    }
  }
  const settlement = getSettlement(customerId, month)!;
  if (settlement.invoice_id) {
    const invoice = getInvoice(settlement.invoice_id);
    if (invoice && invoice.status !== "draft") {
      return { success: false, error: "The invoice for this month is no longer a draft" };
    }
    if (invoice) deleteInvoice(invoice.id);
  }
  getDb().run("DELETE FROM time_settlements WHERE customer_id = ? AND month = ?", [
    customerId,
    month,
  ]);
  return { success: true, data: null };
}
