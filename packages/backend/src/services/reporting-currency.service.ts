import { getDb } from "../database/connection";

// Invoices (credit notes, drafts and the templates of schedules are invoices
// too) and expenses keep the rate of their currency to the reporting currency.
// When that one changes, all these rates change with it. Everything else keeps
// its amounts in its own currency, so nothing on a document changes.

const TABLES = ["invoices", "expenses"] as const;
const RATE = "COALESCE(NULLIF(exchange_rate, 0), 1)";

/** What getBaseCurrency() will answer once these settings are saved. */
export function reportingCurrencyOf(settings: Record<string, string | undefined>): string {
  return (settings.base_currency || settings.currency || "USD").toUpperCase();
}

/**
 * Whether a change needs the rate between the two currencies: when something is
 * in the old one, or has a rate to it. A rate of 1 in any other currency means
 * that nobody ever gave one.
 */
export function needsReportingRate(from: string, to: string): boolean {
  return TABLES.some((table) =>
    getDb()
      .query(
        `SELECT 1 FROM ${table}
         WHERE currency != ?2 COLLATE NOCASE AND (currency = ?1 COLLATE NOCASE OR ${RATE} != 1)
         LIMIT 1`,
      )
      .get(from, to),
  );
}

/**
 * Turns every stored rate from one to the reporting currency `from` into one to
 * `to`, where `rate` is what 1 `from` is in `to`. A document in `to` gets
 * exactly 1. One in another currency that never had a rate stays at 1, so that
 * Reports goes on asking for it. Returns how many of each changed.
 */
export function convertRates(from: string, to: string, rate: number) {
  const converted = `CASE
    WHEN currency = ?2 COLLATE NOCASE OR (currency != ?1 COLLATE NOCASE AND ${RATE} = 1) THEN 1
    WHEN currency = ?1 COLLATE NOCASE THEN ?3
    ELSE ROUND(exchange_rate * ?3, 12) END`;
  const [invoices, expenses] = TABLES.map(
    (table) =>
      getDb()
        .query(
          `UPDATE ${table} SET exchange_rate = ${converted}, updated_at = datetime('now')
           WHERE ${RATE} != ${converted}`,
        )
        .run(from, to, rate).changes,
  );
  return { invoices, expenses };
}
