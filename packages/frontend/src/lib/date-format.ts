import type { Language } from "@/i18n";
import { regionOf } from "@/i18n/region-presets";
import { addDaysIso, todayIso } from "@/lib/date";

/**
 * Date fields show and read dates in the business date format from Settings.
 * Settings stores "DD.MM.YYYY"; "dd.MM.yyyy", which older onboarding saved, reads
 * the same.
 */
export const DEFAULT_DATE_FORMAT = "YYYY-MM-DD";

/** Whether a format has the name of the month: MMM is the short one, MMMM the full one. */
export const namesMonth = (pattern: string): boolean => pattern.includes("MMM");

/**
 * A day in a format with the name of the month, as the server writes it on
 * documents: in English as the format says, in any other language as that
 * language writes a date, such as "31 de diciembre de 2026".
 */
export function formatNamedMonth(day: Date, pattern: string, language: Language): string {
  const month = pattern.includes("MMMM") ? "long" : "short";
  if (language !== "en") {
    return day.toLocaleDateString(language, { day: "numeric", month, year: "numeric" });
  }
  const name = day.toLocaleDateString("en", { month });
  return pattern.replace(/YYYY|MMMM?|DD?/gi, (part) => {
    if (part.length === 1) return String(day.getDate());
    if (part.length === 2) return pad(day.getDate());
    return /M/i.test(part) ? name : String(day.getFullYear());
  });
}

/**
 * The format of a date field, which has digits only. For a format with the
 * name of the month they are in its order, and as the region of the business
 * writes them if it has the same order: "D MMM YYYY" is DD.MM.YYYY in Germany.
 *
 * Only English puts the month first where the format does. Next to "5. Dez. 2026"
 * on a German screen, 12/05/2026 would read as 12 May, so in any other language
 * of the interface the region's own digits are used, whatever their order.
 */
export function fieldDateFormat(
  pattern: string,
  region: string | undefined,
  language: Language,
): string {
  if (!namesMonth(pattern)) return pattern;
  const first = pattern[0].toUpperCase();
  const [spoken, country] = region?.split("-") ?? [];
  const own = country && regionOf(country, spoken).date_format;
  if (own && (own.startsWith(first) || (first === "M" && language !== "en"))) return own;
  return first === "D" ? "DD/MM/YYYY" : "MM/DD/YYYY";
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** Days in a month, `month` counted from 1. */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** `YYYY-MM-DD` written in the business date format, such as 31.12.2026. */
export function formatIsoDate(iso: string, pattern = DEFAULT_DATE_FORMAT): string {
  const m = ISO.exec(iso);
  if (!m) return iso;
  return (pattern || DEFAULT_DATE_FORMAT)
    .replace(/YYYY/i, m[1])
    .replace(/MM/, m[2])
    .replace(/DD/i, m[3]);
}

/** The order of year, month and day in a pattern, such as ["D", "M", "Y"]. */
function fieldOrder(pattern: string): ("Y" | "M" | "D")[] {
  const p = (pattern || DEFAULT_DATE_FORMAT)
    .replace(/YYYY/i, "Y")
    .replace(/MM/, "M")
    .replace(/DD/i, "D");
  const order = [...p].filter((c): c is "Y" | "M" | "D" => c === "Y" || c === "M" || c === "D");
  return order.length === 3 ? order : ["Y", "M", "D"];
}

/**
 * Reads a typed date in the business date format, or as YYYY-MM-DD, into
 * `YYYY-MM-DD`. Any separator works and a two-digit year means 20xx. Returns
 * null for text that is not a real calendar date.
 */
export function parseDateText(text: string, pattern = DEFAULT_DATE_FORMAT): string | null {
  const s = text.trim();
  if (!s) return null;
  const parts = s.split(/[^\d]+/).filter(Boolean);
  if (parts.length !== 3) return null;
  const order = /^\d{4}[^\d]/.test(s) ? (["Y", "M", "D"] as const) : fieldOrder(pattern);
  const value = { Y: 0, M: 0, D: 0 };
  order.forEach((field, i) => {
    value[field] = Number(parts[i]);
  });
  const yearText = parts[order.indexOf("Y")];
  if (yearText.length === 2) value.Y += 2000;
  else if (yearText.length !== 4) return null;
  if (value.M < 1 || value.M > 12) return null;
  if (value.D < 1 || value.D > daysInMonth(value.Y, value.M)) return null;
  return `${value.Y}-${pad(value.M)}-${pad(value.D)}`;
}

/** Adds whole months to `YYYY-MM-DD`, keeping the day where the month has it. */
export function addMonthsIso(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  return `${year}-${pad(month)}-${pad(Math.min(d, daysInMonth(year, month)))}`;
}

/** Shortcuts a date field can offer next to its calendar. */
export const DATE_PRESETS = [
  "today",
  "yesterday",
  "in_7_days",
  "in_14_days",
  "in_30_days",
  "end_of_month",
  "start_of_next_month",
] as const;
export type DatePreset = (typeof DATE_PRESETS)[number];

/** The date a preset stands for, counted from the user's today. */
export function presetDate(preset: DatePreset, today = todayIso()): string {
  const [y, m] = today.split("-").map(Number);
  switch (preset) {
    case "today":
      return today;
    case "yesterday":
      return addDaysIso(today, -1);
    case "in_7_days":
      return addDaysIso(today, 7);
    case "in_14_days":
      return addDaysIso(today, 14);
    case "in_30_days":
      return addDaysIso(today, 30);
    case "end_of_month":
      return `${y}-${pad(m)}-${pad(daysInMonth(y, m))}`;
    case "start_of_next_month":
      return addMonthsIso(`${y}-${pad(m)}-01`, 1);
  }
}

/**
 * The first day of the week where the business is: 0 for Sunday, 1 for
 * Monday, 6 for Saturday. Reads the browser's week data for the locale and
 * falls back to Monday, or Sunday for the regions that start on it.
 */
export function weekStart(locale: string): 0 | 1 | 6 {
  try {
    const loc = new Intl.Locale(locale) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const first = loc.getWeekInfo?.().firstDay ?? loc.weekInfo?.firstDay;
    if (first === 7) return 0;
    if (first === 6) return 6;
    if (first === 1) return 1;
  } catch {
    // Fall through to the region list.
  }
  const region = locale.split("-")[1]?.toUpperCase();
  return region && ["US", "CA", "MX", "BR", "JP", "IL", "PH", "AU"].includes(region) ? 0 : 1;
}
