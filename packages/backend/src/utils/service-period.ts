import { z } from "zod";

/** An ISO date; empty or null for none. */
export const optionalIsoDate = z
  .preprocess((v) => (v === "" ? null : v), z.iso.date().nullable())
  .optional();

/**
 * The date of supply (Leistungsdatum) on an invoice or quote body: one date, a
 * period, or both. On update, a body without any of the three keeps the
 * stored values.
 */
export const serviceDateFields = {
  service_date: optionalIsoDate,
  service_period_start: optionalIsoDate,
  service_period_end: optionalIsoDate,
};

/** A service period needs both dates, and may not end before it starts. */
export function checkServicePeriod(
  v: { service_period_start?: string | null; service_period_end?: string | null },
  ctx: { addIssue: (issue: { code: "custom"; path: string[]; message: string }) => void },
): void {
  const start = v.service_period_start;
  const end = v.service_period_end;
  if (!start !== !end) {
    ctx.addIssue({
      code: "custom",
      path: [start ? "service_period_end" : "service_period_start"],
      message: "A service period needs a start and an end date",
    });
  } else if (start && end && end < start) {
    ctx.addIssue({
      code: "custom",
      path: ["service_period_end"],
      message: "The service period must not end before it starts",
    });
  }
}
