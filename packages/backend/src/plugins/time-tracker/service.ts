// Time Tracker business logic. Direct SQL against the (tenant-bound) DB,
// mirroring OSS service conventions: prepared statements, plain SQL, no ORM.
// Entry data is user-owned: non-admins may only see and modify their own
// entries. Projects are shared team objects; mutations are admin-only at the
// route layer.

import { getDb } from "../../database/connection";
import { newDocumentCurrency } from "../../services/exchange-rate.service";
import { createInvoice } from "../../services/invoice.service";
import { onCurrentInvoice } from "../../services/merged-drafts";
import { getAllSettings } from "../../services/settings.service";
import { getDefaultTaxDefinition } from "../../services/tax.service";
import type { InvoiceWithItems } from "../../types/invoice";
import { formatDateStr } from "../../utils/date";
import { HttpError } from "../../utils/http-error";
import { dueDateFor } from "../../utils/payment-terms";

export interface Actor {
  userId: string;
  isAdmin: boolean;
}

// --- Edit guard (extension seam) --------------------------------------------

export interface TimeEntryEditGuardInput {
  entry: TtTimeEntry;
  actor: Actor;
}

/**
 * Optional guard consulted before any entry mutation. Returns an error message
 * to reject the edit, or null to allow. Overlays (e.g. cloud timesheet
 * approvals) install a guard via setTimeEntryEditGuard; OSS default allows all.
 */
export type TimeEntryEditGuard = (input: TimeEntryEditGuardInput) => string | null;

let editGuard: TimeEntryEditGuard | null = null;

export function setTimeEntryEditGuard(guard: TimeEntryEditGuard | null): void {
  editGuard = guard;
}

export interface TtProject {
  id: string;
  name: string;
  customer_id: string | null;
  default_rate: number | null;
  billable: number;
  color: string | null;
  is_archived: number;
  created_at: string;
  updated_at: string;
  /** What its rate is in: an invoice from its time has the customer's currency. */
  currency: string;
}

export interface TtTimeEntry {
  id: string;
  project_id: string;
  description: string | null;
  started_at: string;
  ended_at: string | null;
  duration_seconds: number | null;
  /** YYYY-MM-DD for an entry that has a day and no start time, else null. */
  entry_day: string | null;
  rate: number | null;
  billable: number;
  is_billed: number;
  invoice_id: string | null;
  user_id: string;
  created_at: string;
  updated_at: string;
}

const nowIso = () => new Date().toISOString();

// --- Projects ---------------------------------------------------------------

/** With the currency that an invoice for the customer starts in. */
function withCurrency<T extends { customer_id: string | null }>(row: T) {
  return { ...row, currency: newDocumentCurrency(row.customer_id) };
}

export function listProjects(includeArchived = false): TtProject[] {
  const db = getDb();
  const where = includeArchived ? "" : "WHERE is_archived = 0";
  const rows = db
    .query(`SELECT * FROM tt_projects ${where} ORDER BY name COLLATE NOCASE`)
    .all() as Omit<TtProject, "currency">[];
  return rows.map(withCurrency);
}

export interface ProjectInput {
  name: string;
  customer_id?: string | null;
  default_rate?: number | null;
  billable?: boolean;
  color?: string | null;
  is_archived?: boolean;
}

export function createProject(input: ProjectInput): TtProject {
  const db = getDb();
  const id = crypto.randomUUID().replace(/-/g, "");
  db.run(
    `INSERT INTO tt_projects (id, name, customer_id, default_rate, billable, color, is_archived)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.name,
      input.customer_id ?? null,
      input.default_rate ?? null,
      input.billable === false ? 0 : 1,
      input.color ?? null,
      input.is_archived ? 1 : 0,
    ],
  );
  return getProject(id) as TtProject;
}

export function getProject(id: string): TtProject | null {
  const db = getDb();
  const row = db.query("SELECT * FROM tt_projects WHERE id = ?").get(id) as Omit<
    TtProject,
    "currency"
  > | null;
  return row && withCurrency(row);
}

export function updateProject(id: string, input: ProjectInput): TtProject | null {
  const existing = getProject(id);
  if (!existing) return null;
  const db = getDb();
  db.run(
    `UPDATE tt_projects
       SET name = ?, customer_id = ?, default_rate = ?, billable = ?, color = ?,
           is_archived = ?, updated_at = datetime('now')
     WHERE id = ?`,
    [
      input.name ?? existing.name,
      input.customer_id !== undefined ? input.customer_id : existing.customer_id,
      input.default_rate !== undefined ? input.default_rate : existing.default_rate,
      input.billable !== undefined ? (input.billable ? 1 : 0) : existing.billable,
      input.color !== undefined ? input.color : existing.color,
      input.is_archived !== undefined ? (input.is_archived ? 1 : 0) : existing.is_archived,
      id,
    ],
  );
  return getProject(id);
}

export function deleteProject(id: string): boolean {
  const db = getDb();
  const res = db.run("DELETE FROM tt_projects WHERE id = ?", [id]);
  return res.changes > 0;
}

// --- Entries ----------------------------------------------------------------

export interface EntryFilters {
  project_id?: string;
  billed?: boolean;
  from?: string;
  to?: string;
  user_id?: string;
}

export type TtTimeEntryWithProject = TtTimeEntry & { project_name: string };

export function listEntries(actor: Actor, filters: EntryFilters = {}): TtTimeEntryWithProject[] {
  const db = getDb();
  const conditions: string[] = [];
  const params: (string | number)[] = [];
  // Non-admins are hard-scoped to their own entries; admins may filter by user.
  if (!actor.isAdmin) {
    conditions.push("e.user_id = ?");
    params.push(actor.userId);
  } else if (filters.user_id) {
    conditions.push("e.user_id = ?");
    params.push(filters.user_id);
  }
  if (filters.project_id) {
    conditions.push("e.project_id = ?");
    params.push(filters.project_id);
  }
  if (filters.billed !== undefined) {
    conditions.push("e.is_billed = ?");
    params.push(filters.billed ? 1 : 0);
  }
  if (filters.from) {
    conditions.push("e.started_at >= ?");
    params.push(filters.from);
  }
  if (filters.to) {
    conditions.push("e.started_at <= ?");
    params.push(filters.to);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const entries = db
    .query(
      `SELECT e.*, p.name as project_name
         FROM tt_time_entries e JOIN tt_projects p ON e.project_id = p.id
         ${where}
         ORDER BY e.started_at DESC`,
    )
    .all(...params) as TtTimeEntryWithProject[];
  return onCurrentInvoice(entries, "invoice_id");
}

export function getEntry(id: string): TtTimeEntry | null {
  const db = getDb();
  return (db.query("SELECT * FROM tt_time_entries WHERE id = ?").get(id) as TtTimeEntry) ?? null;
}

export interface ManualEntryInput {
  project_id: string;
  description?: string | null;
  /** Needed unless `entry_day` is given. */
  started_at?: string;
  ended_at?: string | null;
  duration_seconds?: number | null;
  /** The day (YYYY-MM-DD) of an entry without a start time. Needs a length. */
  entry_day?: string | null;
  rate?: number | null;
  billable?: boolean;
}

/** The start stored for an entry that has only a day: noon UTC. */
export function startOfDayEntry(day: string): string {
  return `${day}T12:00:00.000Z`;
}

/** Normalize ended_at/duration: derive whichever is missing from the other. */
function normalizeDuration(
  startedAt: string,
  endedAt?: string | null,
  durationSeconds?: number | null,
): { ended_at: string | null; duration_seconds: number | null } {
  if (endedAt) {
    const secs = Math.max(
      0,
      Math.round((new Date(endedAt).getTime() - new Date(startedAt).getTime()) / 1000),
    );
    return { ended_at: endedAt, duration_seconds: durationSeconds ?? secs };
  }
  if (durationSeconds != null) {
    const ended = new Date(new Date(startedAt).getTime() + durationSeconds * 1000).toISOString();
    return { ended_at: ended, duration_seconds: durationSeconds };
  }
  return { ended_at: null, duration_seconds: null };
}

export function createEntry(userId: string, input: ManualEntryInput): TtTimeEntry {
  const db = getDb();
  const project = getProject(input.project_id);
  if (!project) throw new Error("Project not found");
  const id = crypto.randomUUID().replace(/-/g, "");
  const day = input.entry_day ?? null;
  // Without an end it would count as a running timer.
  if (day && input.duration_seconds == null) throw new Error("An entry for a day needs a duration");
  const startedAt = day ? startOfDayEntry(day) : input.started_at;
  if (!startedAt) throw new Error("An entry needs a start or a day");
  const { ended_at, duration_seconds } = normalizeDuration(
    startedAt,
    day ? null : input.ended_at,
    input.duration_seconds,
  );
  const billable = input.billable !== undefined ? (input.billable ? 1 : 0) : project.billable;
  db.run(
    `INSERT INTO tt_time_entries
       (id, project_id, description, started_at, ended_at, duration_seconds, entry_day, rate,
        billable, user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.project_id,
      input.description ?? null,
      startedAt,
      ended_at,
      duration_seconds,
      day,
      input.rate ?? null,
      billable,
      userId,
    ],
  );
  return getEntry(id) as TtTimeEntry;
}

export interface EntryUpdateInput {
  project_id?: string;
  description?: string | null;
  started_at?: string;
  ended_at?: string | null;
  duration_seconds?: number | null;
  entry_day?: string | null;
  rate?: number | null;
  billable?: boolean;
}

export function updateEntry(actor: Actor, id: string, input: EntryUpdateInput): TtTimeEntry | null {
  const existing = getEntry(id);
  if (!existing) return null;
  if (!actor.isAdmin && existing.user_id !== actor.userId) return null;
  const blocked = editGuard?.({ entry: existing, actor });
  if (blocked) throw new Error(blocked);
  const db = getDb();
  const startedAt = input.entry_day
    ? startOfDayEntry(input.entry_day)
    : (input.started_at ?? existing.started_at);
  // A start of its own, or null, ends "only a day". A client that doesn't know
  // the column sends the stored start back, and the entry stays on its day.
  let entryDay = existing.entry_day;
  if (input.entry_day !== undefined) entryDay = input.entry_day;
  else if (startedAt !== existing.started_at) entryDay = null;
  let { ended_at, duration_seconds } = existing;
  if (input.ended_at !== undefined) {
    // An end that is given wins; the length follows it unless one is given too.
    ({ ended_at, duration_seconds } = normalizeDuration(
      startedAt,
      input.ended_at,
      input.duration_seconds,
    ));
  } else if (input.duration_seconds === null) {
    ({ ended_at, duration_seconds } = normalizeDuration(startedAt, existing.ended_at, null));
  } else if (
    input.duration_seconds !== undefined &&
    input.duration_seconds !== existing.duration_seconds
  ) {
    // A new length moves the end.
    ({ ended_at, duration_seconds } = normalizeDuration(startedAt, null, input.duration_seconds));
  } else if (startedAt !== existing.started_at && existing.duration_seconds != null) {
    // A moved start keeps the length and takes the end along.
    ({ ended_at, duration_seconds } = normalizeDuration(
      startedAt,
      null,
      existing.duration_seconds,
    ));
  }
  if (entryDay && duration_seconds == null) throw new Error("An entry for a day needs a duration");
  db.run(
    `UPDATE tt_time_entries
       SET project_id = ?, description = ?, started_at = ?, ended_at = ?,
           duration_seconds = ?, entry_day = ?, rate = ?, billable = ?,
           updated_at = datetime('now')
     WHERE id = ?`,
    [
      input.project_id ?? existing.project_id,
      input.description !== undefined ? input.description : existing.description,
      startedAt,
      ended_at,
      duration_seconds,
      entryDay,
      input.rate !== undefined ? input.rate : existing.rate,
      input.billable !== undefined ? (input.billable ? 1 : 0) : existing.billable,
      id,
    ],
  );
  return getEntry(id);
}

export function deleteEntry(actor: Actor, id: string): boolean {
  const existing = getEntry(id);
  if (!existing) return false;
  if (!actor.isAdmin && existing.user_id !== actor.userId) return false;
  const blocked = editGuard?.({ entry: existing, actor });
  if (blocked) throw new Error(blocked);
  const db = getDb();
  const res = db.run("DELETE FROM tt_time_entries WHERE id = ?", [id]);
  return res.changes > 0;
}

// --- Timer ------------------------------------------------------------------

export function getActiveTimer(userId: string): TtTimeEntryWithProject | null {
  const db = getDb();
  return (
    (db
      .query(
        `SELECT e.*, p.name as project_name
           FROM tt_time_entries e JOIN tt_projects p ON e.project_id = p.id
           WHERE e.user_id = ? AND e.ended_at IS NULL
           ORDER BY e.started_at DESC LIMIT 1`,
      )
      .get(userId) as TtTimeEntryWithProject) ?? null
  );
}

export interface TimerStartInput {
  project_id: string;
  description?: string | null;
  rate?: number | null;
}

/** One running timer per user. Throws if one is already active. */
export function startTimer(userId: string, input: TimerStartInput): TtTimeEntry {
  if (getActiveTimer(userId)) throw new Error("A timer is already running");
  const project = getProject(input.project_id);
  if (!project) throw new Error("Project not found");
  const db = getDb();
  const id = crypto.randomUUID().replace(/-/g, "");
  db.run(
    `INSERT INTO tt_time_entries
       (id, project_id, description, started_at, rate, billable, user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.project_id,
      input.description ?? null,
      nowIso(),
      input.rate ?? null,
      project.billable,
      userId,
    ],
  );
  return getEntry(id) as TtTimeEntry;
}

export function stopTimer(userId: string): TtTimeEntry | null {
  const active = getActiveTimer(userId);
  if (!active) return null;
  const db = getDb();
  const endedAt = nowIso();
  const seconds = Math.max(
    0,
    Math.round((new Date(endedAt).getTime() - new Date(active.started_at).getTime()) / 1000),
  );
  db.run(
    `UPDATE tt_time_entries
       SET ended_at = ?, duration_seconds = ?, updated_at = datetime('now')
     WHERE id = ?`,
    [endedAt, seconds, active.id],
  );
  return getEntry(active.id);
}

// --- Summary ----------------------------------------------------------------

export interface SummaryRow {
  project_id: string;
  project_name: string;
  customer_id: string | null;
  total_seconds: number;
  billable_seconds: number;
  unbilled_seconds: number;
  unbilled_amount: number;
  /** What the amount is in. */
  currency: string;
}

export function getSummary(actor: Actor, filters: EntryFilters = {}): SummaryRow[] {
  const db = getDb();
  const conditions: string[] = ["e.duration_seconds IS NOT NULL"];
  const params: (string | number)[] = [];
  if (!actor.isAdmin) {
    conditions.push("e.user_id = ?");
    params.push(actor.userId);
  }
  if (filters.project_id) {
    conditions.push("e.project_id = ?");
    params.push(filters.project_id);
  }
  if (filters.from) {
    conditions.push("e.started_at >= ?");
    params.push(filters.from);
  }
  if (filters.to) {
    conditions.push("e.started_at <= ?");
    params.push(filters.to);
  }
  const where = `WHERE ${conditions.join(" AND ")}`;
  const rows = db
    .query(
      `SELECT p.id as project_id, p.name as project_name, p.customer_id,
              SUM(e.duration_seconds) as total_seconds,
              SUM(CASE WHEN e.billable = 1 THEN e.duration_seconds ELSE 0 END) as billable_seconds,
              SUM(CASE WHEN e.billable = 1 AND e.is_billed = 0 THEN e.duration_seconds ELSE 0 END) as unbilled_seconds,
              SUM(CASE WHEN e.billable = 1 AND e.is_billed = 0
                       THEN (e.duration_seconds / 3600.0) * COALESCE(e.rate, p.default_rate, 0)
                       ELSE 0 END) as unbilled_amount
         FROM tt_time_entries e JOIN tt_projects p ON e.project_id = p.id
         ${where}
         GROUP BY p.id
         ORDER BY p.name COLLATE NOCASE`,
    )
    .all(...params) as Omit<SummaryRow, "currency">[];
  return rows.map(withCurrency);
}

// --- Invoice from unbilled time ---------------------------------------------

export interface InvoiceFromTimeInput {
  customer_id: string;
  project_id?: string;
  from?: string;
  to?: string;
  issue_date?: string;
  /** One line per project and rate (the default), or one per entry with its day and text. */
  lines?: "project" | "entry";
  /** The caller's IANA time zone, so days match their entry list. UTC without one. */
  time_zone?: string;
}

export interface InvoiceFromTimeResult {
  invoice: InvoiceWithItems;
  entry_count: number;
}

/** The longest description an invoice line takes. */
const MAX_LINE_DESCRIPTION = 500;

const toHours = (seconds: number) => Math.round((seconds / 3600) * 100) / 100;

/** Writes days as YYYY-MM-DD in a time zone; in UTC when it is missing or unknown. */
function dayFormat(timeZone = "UTC"): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat("sv-SE", { timeZone });
  } catch {
    return new Intl.DateTimeFormat("sv-SE", { timeZone: "UTC" });
  }
}

/**
 * Aggregate a customer's unbilled, billable time into a draft invoice (one line
 * per project + rate, or one per entry described "<start day>: <text>"), dated
 * with the days worked, then mark those entries billed and link the invoice.
 * Reuses the OSS createInvoice() so totals/tax/numbering follow core rules.
 */
export function createInvoiceFromUnbilled(
  input: InvoiceFromTimeInput,
  actor: Actor,
): InvoiceFromTimeResult | null {
  const db = getDb();
  const conditions = [
    "e.is_billed = 0",
    "e.billable = 1",
    "e.duration_seconds IS NOT NULL",
    "p.customer_id = ?",
  ];
  const params: (string | number)[] = [input.customer_id];
  // The same rule as the entry list: a non-admin bills only the time they
  // can see, which is their own.
  if (!actor.isAdmin) {
    conditions.push("e.user_id = ?");
    params.push(actor.userId);
  }
  if (input.project_id) {
    conditions.push("e.project_id = ?");
    params.push(input.project_id);
  }
  if (input.from) {
    conditions.push("e.started_at >= ?");
    params.push(input.from);
  }
  if (input.to) {
    conditions.push("e.started_at <= ?");
    params.push(input.to);
  }

  const rows = db
    .query(
      `SELECT e.id, e.project_id, e.description, e.started_at, e.ended_at, e.duration_seconds,
              COALESCE(e.rate, p.default_rate, 0) as eff_rate,
              p.name as project_name
         FROM tt_time_entries e JOIN tt_projects p ON e.project_id = p.id
         WHERE ${conditions.join(" AND ")}`,
    )
    .all(...params) as {
    id: string;
    project_id: string;
    description: string | null;
    started_at: string;
    ended_at: string | null;
    duration_seconds: number;
    eff_rate: number;
    project_name: string;
  }[];

  if (rows.length === 0) return null;

  // API clients may have stored a start that is no time; it has no day then.
  const startOf = (r: { started_at: string }) => Date.parse(r.started_at) || 0;
  rows.sort((a, b) => startOf(a) - startOf(b));
  const days = dayFormat(input.time_zone);
  const dayOf = (time: number) => (time > 0 ? days.format(time) : null);

  // The draft starts from the same defaults as a new invoice in the form.
  const settings = getAllSettings();
  const customer = db
    .query("SELECT language FROM customers WHERE id = ?")
    .get(input.customer_id) as { language: string | null } | null;
  const defaultTax = getDefaultTaxDefinition();

  // Group by project + effective rate so distinct rates bill as separate lines.
  const groups = new Map<string, { project_name: string; rate: number; seconds: number }>();
  const entryLines: { description: string; quantity: number; unit_price: number }[] = [];
  for (const r of rows) {
    const key = `${r.project_id}|${r.eff_rate}`;
    const g = groups.get(key) ?? { project_name: r.project_name, rate: r.eff_rate, seconds: 0 };
    // An entry takes the hours it adds to its group, so the lines come to the
    // same hours either way. One too short to add any gets no line of its own.
    const before = toHours(g.seconds);
    g.seconds += r.duration_seconds;
    groups.set(key, g);
    const quantity = Math.round((toHours(g.seconds) - before) * 100) / 100;
    if (quantity === 0) continue;
    const day = dayOf(startOf(r));
    const date =
      day && formatDateStr(day, settings.date_format || undefined, customer?.language || undefined);
    const text = r.description?.trim().replace(/\s+/g, " ") || r.project_name;
    entryLines.push({
      description: (date ? `${date}: ${text}` : text).slice(0, MAX_LINE_DESCRIPTION),
      quantity,
      unit_price: r.eff_rate,
    });
  }
  const lines =
    input.lines === "entry" && entryLines.length > 0
      ? entryLines
      : [...groups.values()].map((g) => ({
          description: g.project_name,
          quantity: toHours(g.seconds),
          unit_price: g.rate,
        }));
  const items = lines.map((line) => ({ ...line, unit: "hour", tax_id: defaultTax?.id ?? null }));

  // The service date is the day worked, or the span of the days. Time that
  // ends at midnight ends on the day before.
  const startDays = rows.map((r) => dayOf(startOf(r))).filter((d) => d !== null);
  const endDays = rows
    .map((r) => dayOf(r.ended_at ? Date.parse(r.ended_at) - 1 : 0))
    .filter((d) => d !== null);
  const firstDay = startDays.sort()[0];
  const lastDay = [...startDays, ...endDays].sort().at(-1);
  const service =
    firstDay === lastDay
      ? { service_date: firstDay }
      : { service_period_start: firstDay, service_period_end: lastDay };

  const issueDate = input.issue_date ?? nowIso().slice(0, 10);
  const terms = settings.default_payment_terms || null;
  const entryIds = rows.map((r) => r.id);
  const placeholders = entryIds.map(() => "?").join(", ");
  // The invoice and the billed flags land together or not at all, and the
  // flags only flip for entries still unbilled: time billed by another
  // request in between rolls this invoice back instead of billing it twice.
  const invoice = db.transaction(() => {
    const created = createInvoice({
      customer_id: input.customer_id,
      issue_date: issueDate,
      due_date: dueDateFor(issueDate, terms),
      ...service,
      payment_terms: terms,
      notes: settings.default_notes || null,
      prices_include_tax: settings.prices_include_tax === "true",
      items,
    });
    const claim = db.run(
      `UPDATE tt_time_entries
         SET is_billed = 1, invoice_id = ?, updated_at = datetime('now')
       WHERE id IN (${placeholders}) AND is_billed = 0`,
      [created.id, ...entryIds],
    );
    if (claim.changes !== entryIds.length) {
      throw new HttpError(409, "Some of this time was billed in the meantime; try again");
    }
    return created;
  })();

  return { invoice, entry_count: entryIds.length };
}
