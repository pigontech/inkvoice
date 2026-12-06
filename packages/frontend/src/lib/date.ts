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
