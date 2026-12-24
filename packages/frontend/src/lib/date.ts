/**
 * Returns today's date as a `YYYY-MM-DD` string from the local calendar, the
 * day the user sees on their clock. Used to pre-fill date inputs
 * (`<input type="date">`), default form fields and compare due dates. The UTC
 * date would be a day off around midnight anywhere but UTC.
 */
export function todayIso(): string {
  return toLocalIsoDate(new Date());
}

/** Formats any `Date` as `YYYY-MM-DD` in UTC. For calendar dates use `toLocalIsoDate`. */
export function toIsoDate(d: Date): string {
  return d.toISOString().split("T")[0];
}

/**
 * Formats a `Date` as `YYYY-MM-DD` from its *local* calendar fields. Use for
 * dates built with the local-time constructor (fiscal-year helpers, month
 * boundaries) — `toIsoDate` would shift those across midnight UTC.
 */
export function toLocalIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Adds `days` to a `YYYY-MM-DD` string and returns the result in the same
 * format. Pure calendar arithmetic in UTC, immune to local-timezone shifts.
 */
export function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().split("T")[0];
}

/** How often a recurring schedule runs, as the server stores it. */
export type RunFrequency = "daily" | "weekly" | "monthly" | "yearly";

/**
 * The day of the month a saved schedule keeps to. Daily and weekly runs have
 * none: made monthly, they go on from the day of their next date.
 */
export function savedRun(schedule: { frequency: string; next_run_date: string; run_day: number }) {
  const byMonth = schedule.frequency === "monthly" || schedule.frequency === "yearly";
  return byMonth ? { date: schedule.next_run_date, day: schedule.run_day } : null;
}

/**
 * The run after `iso` for a recurring schedule, as the server counts it:
 * months and years keep the day of the month, or take the last day of a
 * shorter month (31 January, then 28 February). With `runDay`, the day it
 * started on, the month after that is back on it.
 */
export function advanceRunDate(
  iso: string,
  frequency: string,
  interval: number,
  runDay?: number,
): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (frequency === "daily") return addDaysIso(iso, interval);
  if (frequency === "weekly") return addDaysIso(iso, 7 * interval);
  const months = frequency === "yearly" ? 12 * interval : interval;
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
  ).getUTCDate();
  first.setUTCDate(Math.min(runDay ?? d, lastDay));
  return first.toISOString().split("T")[0];
}

/**
 * The next `count` runs of a schedule from `start`, as the scheduler makes
 * them: the first always runs, and the schedule ends once the next date is
 * after `end`, which `ends` reports. `runDay` is the day of the month it
 * started on, when `start` is the last day of a shorter month.
 */
export function upcomingRuns(
  start: string,
  frequency: string,
  interval: number,
  end: string,
  count = 3,
  runDay = Number(start.slice(8, 10)),
): { dates: string[]; ends: boolean } {
  const dates: string[] = [];
  if (!start || interval < 1) return { dates, ends: false };
  let day = start;
  while (dates.length < count) {
    dates.push(day);
    const next = advanceRunDate(day, frequency, interval, runDay);
    if (end && next > end) return { dates, ends: true };
    day = next;
  }
  return { dates, ends: false };
}

/** How many runs of a schedule from `start` are due on or before `today`. */
export function dueRuns(
  start: string,
  frequency: string,
  interval: number,
  end: string,
  today: string,
  runDay?: number,
): number {
  if (!start || interval < 1) return 0;
  let count = 0;
  let day = start;
  while (day <= today && (!end || day <= end) && count < 1000) {
    count++;
    day = advanceRunDate(day, frequency, interval, runDay);
  }
  return count;
}

/**
 * Milliseconds for a timestamp the server sends. SQLite's `datetime('now')`
 * is UTC written without a zone ("2026-12-06 16:03:45"), which `Date` would
 * read as local time, so "saved 3h ago" showed east of UTC. ISO strings with
 * a zone pass through unchanged.
 */
export function serverTime(value: string): number {
  const sqlite = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(value);
  return new Date(sqlite ? `${value.replace(" ", "T")}Z` : value).getTime();
}
