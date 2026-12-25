// Import of time entries from the CSV another time tracker exports: Harvest's
// detailed time report ("Export all time") and FreshBooks' Time Entry Details.
// Both keep a day and a number of hours and no start times, so an entry comes
// in with its day (entry_day). Customers and projects are matched by name and
// created when they are missing. The same file can be imported twice: entries
// that are there already are skipped.

import { getDb } from "../../database/connection";
import { numberReaders, readDateOrder } from "../../services/csv-reader";
import { createCustomer, customerIdsByName } from "../../services/customer.service";
import { newDocumentCurrency } from "../../services/exchange-rate.service";
import { parseAmount, parseDate } from "../../services/invoice-import.service";
import { suggestMapping } from "../../utils/csv-mapping";
import { cellAt } from "../../utils/csv-parser";
import { type DateRead, readYesNo } from "../../utils/csv-values";
import { currencyCode } from "../../utils/currency-code";
import { plainLetters } from "../../utils/plain-letters";
import { nameKey } from "../../utils/search-text";
import { createProject, startOfDayEntry } from "./service";

export const TIME_IMPORT_FIELDS = [
  "date",
  "hours",
  "client",
  "project",
  "task",
  "notes",
  "billable",
  "invoiced",
  "status",
  "rate",
  "currency",
  "first_name",
  "last_name",
  "person",
  "email",
] as const;
export type TimeImportField = (typeof TIME_IMPORT_FIELDS)[number];

export const REQUIRED_TIME_IMPORT_FIELDS: TimeImportField[] = ["date", "hours"];

const HEADER_ALIASES: Record<TimeImportField, string[]> = {
  date: ["date", "day", "spent date", "start date"],
  hours: ["hours", "duration", "time", "hours decimal", "duration decimal", "duration h"],
  client: ["client", "client name", "customer", "customer name", "company"],
  project: ["project", "project name"],
  task: ["task", "service", "task name", "service name"],
  notes: ["notes", "note", "description"],
  billable: ["billable"],
  invoiced: ["invoiced", "billed"],
  status: ["status"],
  rate: ["billable rate", "hourly rate", "rate"],
  currency: ["currency", "currency code"],
  first_name: ["first name"],
  last_name: ["last name"],
  person: ["team member", "user", "person", "member"],
  email: ["email", "user email", "e mail"],
};

export function suggestTimeImportMapping(headers: string[]): Record<string, TimeImportField> {
  return suggestMapping(headers, HEADER_ALIASES);
}

/** The project of an entry whose file names no client and no project. */
const NO_PROJECT = "Internal";

/** FreshBooks' client for a business's own work: "Internal (Your Business Name)". */
const INTERNAL_CLIENT = /^internal(\s*\(.*\))?$/i;

const MAX_HOURS = 1000;

/** Hours, minutes and seconds in the app's languages, folded. */
const DURATION_WORDS = [
  "h hr hrs hour hours std stunde stunden heure heures hora horas sa saat",
  "m min mins minute minutes minuten minuto minutos dk dakika",
  "s sec secs second seconds sek sekunde sekunden seconde secondes segundo segundos sn saniye",
].map((words) => words.split(" "));

/** "1h 30m", "90 minutes", "1,5 Std.", "1h30": each unit once and in this order, decimals in the last. */
function spelledHours(text: string): number | null {
  const parts = [...text.matchAll(/(\d+(?:[.,]\d+)?|[.,]\d+)\s*(\p{L}*)\.?\s*/gu)];
  if (parts.map(([part]) => part).join("") !== text) return null;
  let hours = 0;
  let last = -1;
  for (const [i, [, number, word]] of parts.entries()) {
    // The number behind the hours needs no word.
    const unit = word ? DURATION_WORDS.findIndex((words) => words.includes(word)) : last ? -1 : 1;
    if (unit <= last || (i < parts.length - 1 && !/^\d+$/.test(number))) return null;
    hours += Number(number.replace(",", ".")) / 60 ** unit;
    last = unit;
  }
  return hours;
}

/**
 * Hours as exported: "1.5", "1,5", "1:30", "1h 30m", "45 min", "PT1H30M",
 * "1.234,5". A single comma or dot is always the decimal sign: no entry has
 * 1250 hours. A word that is no unit makes the cell unreadable.
 */
export function parseHours(raw: string | undefined): number | null {
  const s = plainLetters(raw ?? "")
    .replace(/\p{Cf}/gu, "")
    .trim()
    .replace(/^pt(?=\d)/, "");
  if (!s) return null;
  const m = s.match(/^(\d+):([0-5]\d)(?::([0-5]\d))?\s*(\p{L}*)\.?$/u);
  if (m && (!m[4] || DURATION_WORDS[0].includes(m[4]))) {
    return +m[1] + +m[2] / 60 + +(m[3] ?? 0) / 3600;
  }
  if (/\p{L}/u.test(s)) return spelledHours(s);
  if (/^-?\d*[.,]\d+$/.test(s)) return Number(s.replace(",", "."));
  // 90' is minutes.
  return /\d\s*['’′″]/.test(s) ? null : parseAmount(s);
}

// What stands for yes in the columns "billable" and "invoiced", or as the status of an entry, folded.
const BILLABLE = "billable|abrechenbar|verrechenbar|facturable|faturalanabilir";
const BILLED =
  "billed|invoiced|abgerechnet|verrechnet|fakturiert|facturee?|facturad[oa]|faturalandi";
const IS_BILLED = new RegExp(`^(${BILLED}|paid)$`);
const NOT = "(?:un|non?|not|nicht)[- ]?";
const NOT_BILLABLE = new RegExp(`${NOT}(${BILLABLE})`);
const FLAG = new RegExp(`^(${NOT})?(${BILLABLE}|${BILLED})$`);

/** Yes or no as exported, also "Billed" and "Non-billable"; null when the cell says neither. */
function parseFlag(cell: string): boolean | null {
  const [, not, word] = FLAG.exec(plainLetters(cell)) ?? [];
  return word ? !not : readYesNo(cell);
}

type Row = Partial<Record<TimeImportField, string>>;

interface PlannedEntry {
  day: string;
  seconds: number;
  /** Name of the client, "" for none. */
  client: string;
  project: string;
  description: string | null;
  person: string;
  billable: boolean;
  invoiced: boolean;
  rate: number | null;
  currency: string | null;
}

export interface TimeImportPerson {
  /** The name in the file, "" when it names nobody. */
  name: string;
  entries: number;
  /** The account with this name or email address. */
  user_id: string | null;
}

export interface TimeImportPlan {
  entries: PlannedEntry[];
  people: TimeImportPerson[];
  /** Rows with no time on them. */
  skipped_empty: number;
  date_read: DateRead | null;
  errors: { row: number; reason: string }[];
}

const key = (name: string) => nameKey(name.trim());

/** Reads the file, without looking at what is in Inkvoice already. */
export function planTimeImport(
  headers: string[],
  rows: string[][],
  mapping: Record<string, TimeImportField>,
): TimeImportPlan {
  const records = rows.map((cells) => {
    const data: Row = {};
    headers.forEach((_, col) => {
      const field = mapping[String(col)];
      const value = cellAt(cells, col);
      if (field && value && data[field] === undefined) data[field] = value;
    });
    return data;
  });
  const { order, date_read } = readDateOrder(records.map((r) => r.date ?? ""));
  // The hours read themselves, see parseHours(), and may show the decimal sign of the rates.
  const [readRate] = numberReaders([
    records.map((r) => r.rate ?? ""),
    records.map((r) => r.hours ?? ""),
  ]);

  const plan: TimeImportPlan = {
    entries: [],
    people: [],
    skipped_empty: 0,
    date_read,
    errors: [],
  };
  const people = new Map<string, { name: string; entries: number; email: string | null }>();
  for (const [i, r] of records.entries()) {
    // A line of totals names no day.
    if (!r.date && !(r.project || r.client || r.task || r.notes)) continue;
    const fail = (reason: string) => plan.errors.push({ row: i + 2, reason });
    const day = parseDate(r.date, order);
    if (!day) {
      fail(r.date ? `Unreadable date "${r.date}"` : "Missing date");
      continue;
    }
    const hours = r.hours ? parseHours(r.hours) : 0;
    if (hours === null || hours < 0 || hours > MAX_HOURS) {
      fail(`${hours === null ? "Unreadable hours" : "Hours out of range:"} "${r.hours}"`);
      continue;
    }
    const seconds = Math.round(hours * 3600);
    if (seconds === 0) {
      plan.skipped_empty++;
      continue;
    }

    const rate = readRate(r.rate ?? "");
    if (rate === null && /\d/.test(r.rate ?? "")) {
      fail(`Unreadable rate "${r.rate}"`);
      continue;
    }

    const status = plainLetters(r.status ?? "");
    const billable = r.billable ? parseFlag(r.billable) : !NOT_BILLABLE.test(status);
    const invoiced = r.invoiced ? parseFlag(r.invoiced) : IS_BILLED.test(status);
    if (billable === null || invoiced === null) {
      fail(`"${billable === null ? r.billable : r.invoiced}" says neither yes nor no`);
      continue;
    }
    const client = INTERNAL_CLIENT.test(r.client ?? "") ? "" : (r.client ?? "");
    const person =
      [r.first_name, r.last_name].filter(Boolean).join(" ") || r.person || r.email || "";
    const seen = people.get(key(person));
    if (seen) {
      seen.entries++;
      seen.email ??= r.email ?? null;
    } else people.set(key(person), { name: person, entries: 1, email: r.email ?? null });

    plan.entries.push({
      day,
      seconds,
      client,
      project: r.project || client || NO_PROJECT,
      description: [r.task, r.notes].filter(Boolean).join(": ") || null,
      person,
      billable,
      invoiced,
      rate,
      currency: currencyCode(r.currency),
    });
  }

  const users = getDb().query("SELECT id, username, email, display_name FROM users").all() as {
    id: string;
    username: string;
    email: string | null;
    display_name: string | null;
  }[];
  for (const p of people.values()) {
    const is = (value: string | null, wanted: string | null) =>
      !!value && !!wanted && key(value) === key(wanted);
    const user =
      users.find((u) => is(u.email, p.email)) ??
      users.find((u) => is(u.display_name, p.name) || is(u.username, p.name));
    plan.people.push({ name: p.name, entries: p.entries, user_id: user?.id ?? null });
  }
  return plan;
}

export interface TimeImportResult {
  created: number;
  /** Hours of the entries that are new, which should be the file's own total. */
  hours: number;
  new_customers: number;
  new_projects: number;
  /** Entries that are in Inkvoice already. */
  skipped_existing: number;
  /** Customers whose invoices are in another currency than their rates in the file. */
  other_currency: string[];
}

/** The rate most of a project's billable entries have, for the time tracked from now on. */
function usualRate(entries: PlannedEntry[]): number | null {
  const counts = new Map<number, number>();
  for (const e of entries) {
    if (e.billable && e.rate) counts.set(e.rate, (counts.get(e.rate) ?? 0) + 1);
  }
  let best: number | null = null;
  for (const [rate, n] of counts) if (best === null || n > counts.get(best)!) best = rate;
  return best;
}

/** The dry run went through; its writes are taken back. */
class DryRun extends Error {}

/**
 * Writes the plan, all of it or nothing. `people` gives the account of each
 * name in the file; a name without one gets `fallbackUser`. A dry run does the
 * same and takes it back, so it counts what the import will do.
 */
export function runTimeImport(
  plan: TimeImportPlan,
  opts: { people: Record<string, string>; fallbackUser: string; dryRun: boolean },
): TimeImportResult {
  const db = getDb();
  const out: TimeImportResult = {
    created: 0,
    hours: 0,
    new_customers: 0,
    new_projects: 0,
    skipped_existing: 0,
    other_currency: [],
  };
  const userIds = new Set(
    (db.query("SELECT id FROM users").all() as { id: string }[]).map((u) => u.id),
  );
  const owners = new Map<string, string>();
  for (const p of plan.people) {
    const chosen = opts.people[p.name] ?? p.user_id;
    owners.set(p.name, chosen && userIds.has(chosen) ? chosen : opts.fallbackUser);
  }

  const run = db.transaction(() => {
    const customers = customerIdsByName();
    const projects = new Map<string, { id: string; rate: number | null }>();
    const projectKey = (name: string, customer: string | null) =>
      JSON.stringify([key(name), customer]);
    for (const p of db
      .query(
        `SELECT p.id, p.name, p.customer_id, COALESCE(p.default_rate, r.rate) as rate
           FROM tt_projects p LEFT JOIN tt_customer_rates r ON r.customer_id = p.customer_id
          ORDER BY p.rowid`,
      )
      .all() as {
      id: string;
      name: string;
      customer_id: string | null;
      rate: number | null;
    }[]) {
      const k = projectKey(p.name, p.customer_id);
      if (!projects.has(k)) projects.set(k, { id: p.id, rate: p.rate });
    }

    // Everything about one project at a time.
    const groups = new Map<string, PlannedEntry[]>();
    for (const e of plan.entries) {
      const k = JSON.stringify([key(e.client), key(e.project)]);
      const list = groups.get(k);
      if (list) list.push(e);
      else groups.set(k, [e]);
    }

    const existing = db.prepare(
      `SELECT entry_day, user_id, duration_seconds, description
         FROM tt_time_entries WHERE project_id = ? AND entry_day IS NOT NULL`,
    );
    const insert = db.prepare(
      `INSERT INTO tt_time_entries
         (id, project_id, description, started_at, ended_at, duration_seconds, entry_day, rate,
          billable, is_billed, user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const entries of groups.values()) {
      const { client, project: name } = entries[0];
      let customerId: string | null = null;
      if (client) {
        const found = customers.get(key(client));
        if (found) customerId = found;
        else {
          const currency = entries.find((e) => e.currency)?.currency;
          customerId = createCustomer({ name: client, currency: currency ?? undefined }).id;
          customers.set(key(client), customerId);
          out.new_customers++;
        }
      }

      const k = projectKey(name, customerId);
      let project = projects.get(k);
      if (!project) {
        const created = createProject({
          name,
          customer_id: customerId,
          default_rate: usualRate(entries),
          billable: entries.some((e) => e.billable),
        });
        project = { id: created.id, rate: created.default_rate ?? created.customer_rate };
        projects.set(k, project);
        out.new_projects++;
      }

      if (customerId && entries.some((e) => e.rate && e.currency)) {
        const invoiceCurrency = newDocumentCurrency(customerId);
        if (
          entries.some((e) => e.rate && e.currency && e.currency !== invoiceCurrency) &&
          !out.other_currency.includes(client)
        ) {
          out.other_currency.push(client);
        }
      }

      // How often each entry is there already: a file may hold the same entry
      // twice, and then both of them count.
      const entryKey = (day: string, user: string, seconds: number, text: string | null) =>
        JSON.stringify([day, user, seconds, text ?? ""]);
      const present = new Map<string, number>();
      for (const row of existing.all(project.id) as {
        entry_day: string;
        user_id: string;
        duration_seconds: number;
        description: string | null;
      }[]) {
        const id = entryKey(row.entry_day, row.user_id, row.duration_seconds, row.description);
        present.set(id, (present.get(id) ?? 0) + 1);
      }

      // An entry without a rate follows its project's or customer's, now and when
      // that changes. Billable time the file gives no rate, next to time that has
      // one, was worth nothing there and stays that way.
      const hasRates = entries.some((e) => e.rate);
      const rateOf = (e: PlannedEntry, projectRate: number | null) => {
        if (e.rate) return e.rate;
        const free = hasRates || (e.rate === 0 && projectRate !== null);
        return e.billable && free ? 0 : null;
      };

      for (const e of entries) {
        const user = owners.get(e.person) ?? opts.fallbackUser;
        const id = entryKey(e.day, user, e.seconds, e.description);
        const there = present.get(id) ?? 0;
        if (there > 0) {
          present.set(id, there - 1);
          out.skipped_existing++;
          continue;
        }
        const start = startOfDayEntry(e.day);
        insert.run(
          crypto.randomUUID().replace(/-/g, ""),
          project.id,
          e.description,
          start,
          new Date(Date.parse(start) + e.seconds * 1000).toISOString(),
          e.seconds,
          e.day,
          rateOf(e, project.rate),
          e.billable ? 1 : 0,
          e.invoiced ? 1 : 0,
          user,
        );
        out.created++;
        out.hours += e.seconds / 3600;
      }
    }
    if (opts.dryRun) throw new DryRun();
  });

  try {
    run();
  } catch (err) {
    if (!(err instanceof DryRun)) throw err;
  }
  out.hours = Math.round(out.hours * 100) / 100;
  return out;
}
