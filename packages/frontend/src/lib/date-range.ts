import {
  endOfMonth,
  endOfQuarter,
  format,
  startOfMonth,
  startOfQuarter,
  subMonths,
  subQuarters,
} from "date-fns";
import { endOfFiscalYear, startOfFiscalYear, subFiscalYears } from "@/lib/fiscal-year";

/** A date filter: ISO dates (YYYY-MM-DD), either end may be open. */
export type DateRange = { from?: string; to?: string };

export const DATE_RANGE_PRESETS = [
  "this-month",
  "last-month",
  "this-quarter",
  "last-quarter",
  "this-year",
  "last-year",
] as const;

export type DateRangePreset = (typeof DATE_RANGE_PRESETS)[number];

const iso = (d: Date) => format(d, "yyyy-MM-dd");

/** The dates a preset covers on `now`. The year presets follow the fiscal year. */
export function presetRange(
  preset: DateRangePreset,
  fiscalStartMonth: number,
  now = new Date(),
): Required<DateRange> {
  switch (preset) {
    case "this-month":
      return { from: iso(startOfMonth(now)), to: iso(endOfMonth(now)) };
    case "last-month": {
      const d = subMonths(now, 1);
      return { from: iso(startOfMonth(d)), to: iso(endOfMonth(d)) };
    }
    case "this-quarter":
      return { from: iso(startOfQuarter(now)), to: iso(endOfQuarter(now)) };
    case "last-quarter": {
      const d = subQuarters(now, 1);
      return { from: iso(startOfQuarter(d)), to: iso(endOfQuarter(d)) };
    }
    case "this-year":
      return {
        from: iso(startOfFiscalYear(now, fiscalStartMonth)),
        to: iso(endOfFiscalYear(now, fiscalStartMonth)),
      };
    case "last-year": {
      const d = subFiscalYears(now, fiscalStartMonth, 1);
      return {
        from: iso(startOfFiscalYear(d, fiscalStartMonth)),
        to: iso(endOfFiscalYear(d, fiscalStartMonth)),
      };
    }
  }
}

/** The preset a range is, "all" for no range, or "custom" for anything else. */
export function matchPreset(
  range: DateRange,
  fiscalStartMonth: number,
  now = new Date(),
): DateRangePreset | "all" | "custom" {
  if (!range.from && !range.to) return "all";
  for (const preset of DATE_RANGE_PRESETS) {
    const r = presetRange(preset, fiscalStartMonth, now);
    if (r.from === range.from && r.to === range.to) return preset;
  }
  return "custom";
}

/** Open ends are fine; a start after the end is the one invalid range. */
export function isValidRange(range: DateRange): boolean {
  return !(range.from && range.to && range.from > range.to);
}

/** A YYYY-MM-DD string as a local date (new Date() would read it as UTC). */
function localDate(value: string): Date {
  const [y, m, d] = value.split("-").map(Number);
  return new Date(y, m - 1, d);
}

// En dash and em dash, written as escapes so the source stays plain ASCII.
const LONG_DASH = /\s*[\u2013\u2014]\s*/g;

/**
 * Two dates as the locale's own compact range, such as "Nov 1 - 30, 2026".
 * Intl joins the ends with an en dash; it becomes a plain hyphen to match
 * the rest of the app's copy.
 */
export function formatDateSpan(from: string, to: string, locale: string): string {
  // formatRange is ES2021; the project's TypeScript lib predates it.
  const fmt = new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
  }) as Intl.DateTimeFormat & { formatRange?: (start: Date, end: Date) => string };
  const start = localDate(from);
  const end = localDate(to);
  const text = fmt.formatRange
    ? fmt.formatRange(start, end)
    : `${fmt.format(start)} - ${fmt.format(end)}`;
  return text.replace(LONG_DASH, " - ");
}
