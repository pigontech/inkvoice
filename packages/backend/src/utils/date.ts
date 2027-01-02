import type { DocumentLanguage } from "./tax-name";

/**
 * Returns today's date as a `YYYY-MM-DD` string in UTC, suitable for storing in
 * SQLite TEXT date columns. Centralizes the repeated `new Date().toISOString().split("T")[0]`
 * pattern across services and routes.
 */
export function todayIso(): string {
  return new Date().toISOString().split("T")[0];
}

/**
 * A due or expiry date for a copy of a document: as many days after the copy's
 * issue date as `date` was after the original's, and never before it.
 */
export function moveWithIssueDate(date: string, issued: string, reissued: string): string {
  const day = 24 * 60 * 60 * 1000;
  const days = Math.round((Date.parse(date) - Date.parse(issued)) / day);
  if (!Number.isFinite(days)) return date;
  return toIsoDate(new Date(Date.parse(reissued) + Math.max(0, days) * day));
}

/** Same as `todayIso` but for any `Date` instance. */
export function toIsoDate(d: Date): string {
  return d.toISOString().split("T")[0];
}

/**
 * The earliest day it still is somewhere on earth (UTC-12). A day before it
 * has ended for everybody, whatever time zone they are in.
 */
export function earliestToday(now = new Date()): string {
  return toIsoDate(new Date(now.getTime() - 12 * 60 * 60 * 1000));
}

/**
 * The day it still is in a country, in the last of its time zones: a day before
 * it has ended for every business there. Without a country it knows, it is
 * `earliestToday`.
 */
export function earliestTodayIn(country: string | null | undefined, now = new Date()): string {
  let zones: string[] = [];
  try {
    const place = new Intl.Locale(`und-${country}`) as Intl.Locale & {
      getTimeZones?: () => string[] | undefined;
      timeZones?: string[];
    };
    zones = place.getTimeZones?.() ?? place.timeZones ?? [];
  } catch {
    // No country, or not a code for one.
  }
  const days = zones.map((timeZone) =>
    new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short" }).format(now),
  );
  return days.sort()[0] ?? earliestToday(now);
}

/** The latest day it already is somewhere on earth (UTC+14). A day after it is in the future for everybody. */
export function latestToday(now = new Date()): string {
  return toIsoDate(new Date(now.getTime() + 14 * 60 * 60 * 1000));
}

/** Whether a date format has the name of the month: `MMM` is the short one, `MMMM` the full one. */
export const hasMonthName = (dateFormat: string | undefined): boolean =>
  !!dateFormat?.includes("MMM");

/**
 * Format an ISO date string using the workspace's `date_format` pattern
 * (`DD.MM.YYYY` as Settings stores it; lowercase `dd.MM.yyyy`, which older
 * versions of onboarding saved, reads the same) or a per-document/customer
 * `localeOverride`.
 *
 * When `dateFormat` is configured, it wins over `localeOverride` so e.g.
 * `DD.MM.YYYY` renders `26.11.2026` instead of `26. Nov. 2026`.
 *
 * A format with the name of the month is written in `language`, that of the words
 * around the date: in English as the format says, in any other as that language
 * writes a date, `26 de noviembre de 2026`.
 */
export function formatDateStr(
  dateStr: string,
  dateFormat?: string,
  localeOverride?: string,
  language: DocumentLanguage = "en",
): string {
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  const d = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : new Date(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  if (dateFormat) {
    const yyyy = d.getFullYear().toString();
    const mm = (d.getMonth() + 1).toString().padStart(2, "0");
    const dd = d.getDate().toString().padStart(2, "0");
    if (hasMonthName(dateFormat)) {
      const month = dateFormat.includes("MMMM") ? "long" : "short";
      if (language !== "en") {
        return d.toLocaleDateString(language, { day: "numeric", month, year: "numeric" });
      }
      const name = d.toLocaleDateString("en", { month });
      return dateFormat.replace(/YYYY|MMMM?|DD?/gi, (part) => {
        if (part.length === 1) return d.getDate().toString();
        if (part.length === 2) return dd;
        return /M/i.test(part) ? name : yyyy;
      });
    }
    return dateFormat.replace(/YYYY/gi, yyyy).replace(/MM/g, mm).replace(/DD/gi, dd);
  }
  try {
    return d.toLocaleDateString(localeOverride || "en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return d.toLocaleDateString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  }
}
