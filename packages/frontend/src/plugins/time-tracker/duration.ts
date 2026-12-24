// How a time entry's duration is typed and shown in the entry dialog.

const HOUR_UNITS = "h|hr|hrs|hour|hours|std|stunde|stunden|sa|saat|heure|heures|hora|horas";
const MINUTE_UNITS = "m|min|mins|minute|minutes|minuten|dk|dakika|minuto|minutos";

const UNITS = new RegExp(
  `^(?:(\\d+(?:[.,]\\d+)?)\\s*(?:${HOUR_UNITS})\\.?)?\\s*(?:(\\d+)\\s*(?:${MINUTE_UNITS})?\\.?)?$`,
);

/**
 * Seconds for a duration as people type it: decimal hours ("1.5", "1,5"),
 * hours and minutes ("1:30"), or with units ("1h 30m", "1h30", "90m",
 * "2 hours", "1 Std 15 Min", "1sa 30dk"). Null for anything else; zero is
 * returned as 0 so the caller can say it must be more.
 */
export function parseDuration(text: string): number | null {
  const s = text.trim().toLowerCase();
  if (!s) return null;

  const clock = /^(\d{1,3}):([0-5]\d)$/.exec(s);
  if (clock) return Number(clock[1]) * 3600 + Number(clock[2]) * 60;

  const decimal = /^(\d{1,3})?(?:[.,](\d+))?$/.exec(s);
  if (decimal && (decimal[1] || decimal[2])) {
    return Math.round(Number(`${decimal[1] || "0"}.${decimal[2] || "0"}`) * 3600);
  }

  const units = UNITS.exec(s);
  if (!units || (!units[1] && !units[2])) return null;
  // A bare number after hours ("1h30") is minutes; a bare number alone was
  // caught as decimal hours above.
  const hours = units[1] ? Number(units[1].replace(",", ".")) : 0;
  const minutes = units[2] ? Number(units[2]) : 0;
  return Math.round(hours * 3600 + minutes * 60);
}

/** A duration in the "1:30" form the dialog shows, rounded to the minute. */
export function formatDurationInput(seconds: number): string {
  const minutes = Math.round(Math.max(0, seconds) / 60);
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

/** A duration as the lists show it, such as "1h 30m". */
export function formatDuration(seconds: number | null): string {
  if (!seconds || seconds < 0) return "0m";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}
