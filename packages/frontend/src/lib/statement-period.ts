import { todayIso, toLocalIsoDate } from "@/lib/date";
import { presetRange } from "@/lib/date-range";

/** The periods a customer statement offers. */
export const STATEMENT_PERIODS = ["this-year", "last-year", "last-12-months"] as const;
export type StatementPeriod = (typeof STATEMENT_PERIODS)[number];

/**
 * The dates a period covers on `today` (YYYY-MM-DD). Years follow the fiscal
 * year, and a statement stops at today: the rest of this year has nothing on
 * it yet.
 */
export function statementPeriod(
  period: StatementPeriod,
  fiscalStartMonth: number,
  today = todayIso(),
): { from: string; to: string } {
  const [y, m, d] = today.split("-").map(Number);
  if (period === "last-12-months") {
    return { from: toLocalIsoDate(new Date(y - 1, m - 1, d + 1)), to: today };
  }
  const range = presetRange(period, fiscalStartMonth, new Date(y, m - 1, d));
  return { from: range.from, to: range.to > today ? today : range.to };
}
