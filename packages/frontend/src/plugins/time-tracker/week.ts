// The week view's days and cells: a cell is one project on one day.

import type { Day } from "date-fns";
import { addDaysIso, serverTime, toLocalIsoDate } from "@/lib/date";
import type { DateRange } from "@/lib/date-range";
import type { TtTimeEntry } from "./api";

/**
 * A range of local calendar days as the UTC timestamps entries start at, so
 * "to" takes in the whole last day (a bare date would stop at its midnight).
 * The time zone says which days they are, for entries that have only a day.
 */
export function rangeBounds(range: DateRange) {
  return {
    from: range.from ? new Date(`${range.from}T00:00:00`).toISOString() : undefined,
    to: range.to ? new Date(`${range.to}T23:59:59.999`).toISOString() : undefined,
    time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

/** The seven days (YYYY-MM-DD) of the week that `day` is in. */
export function weekDays(day: string, weekStart: Day): string[] {
  const [y, m, d] = day.split("-").map(Number);
  const past = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() - weekStart + 7) % 7;
  return Array.from({ length: 7 }, (_, i) => addDaysIso(day, i - past));
}

/** The day an entry is on: its own, or the one it started on where the user is. */
export function dayOfEntry(e: Pick<TtTimeEntry, "entry_day" | "started_at">): string {
  return e.entry_day ?? toLocalIsoDate(new Date(serverTime(e.started_at)));
}

export const cellKey = (projectId: string, day: string) => `${projectId}|${day}`;

/** The entries of each cell. */
export function byCell(entries: TtTimeEntry[]): Map<string, TtTimeEntry[]> {
  const cells = new Map<string, TtTimeEntry[]>();
  for (const e of entries) {
    const key = cellKey(e.project_id, dayOfEntry(e));
    const there = cells.get(key);
    if (there) there.push(e);
    else cells.set(key, [e]);
  }
  return cells;
}

export const sumSeconds = (entries: TtTimeEntry[]) =>
  entries.reduce((sum, e) => sum + (e.duration_seconds ?? 0), 0);

/**
 * Whether a cell takes typed hours: it is empty, or they are those of its one
 * entry. Several entries, a running timer and billed time are changed in the
 * list of the cell, or not at all.
 */
export function isTypable(entries: TtTimeEntry[]): boolean {
  return (
    entries.length === 0 || (entries.length === 1 && !!entries[0].ended_at && !entries[0].is_billed)
  );
}
