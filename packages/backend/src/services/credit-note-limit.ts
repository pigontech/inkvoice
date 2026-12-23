import { getDb } from "../database/connection";
import { formatCurrency, outstandingBalance, round2 } from "../utils/currency";
import { HttpError } from "../utils/http-error";
import { CREDITED_AMOUNT, LIVE_CREDIT_NOTE } from "./open-amount";

// The credit notes of an invoice together never take off more than its total.
// Which ones count is what `open-amount.ts` counts, and before one is issued
// also the drafts, so that two of them can't be made for the same money.
//
// A credit note is rounded on its own. Credited in parts, an invoice can so come
// out at some cents more than its total, and the part that finishes it still has
// to go through. That is a cent for each line at most, as in an import. Once the
// total is reached nothing more is left, so those cents can't add up.

/** SQL for the items of a credit note, no more than its invoice `i` has: one named twice counts once. */
const LINES = (note: string) => `MIN(
  (SELECT COUNT(*) FROM invoice_items l WHERE l.invoice_id = ${note}.id AND l.kind = 'item'),
  (SELECT COUNT(*) FROM invoice_items l WHERE l.invoice_id = i.id AND l.kind = 'item'))`;

/**
 * SQL for what the issued credit notes of an invoice `i` take off beyond its
 * total, which only those from before the limit do. Zero for cents from rounding.
 */
export const OVER_CREDITED = `(SELECT IIF(ROUND(over - rounding, 4) > 0, over, 0) FROM (
  SELECT ${CREDITED_AMOUNT} - i.total AS over,
    (SELECT 0.01 * COALESCE(SUM(${LINES("cn")}), 0) FROM invoices cn
     WHERE ${LIVE_CREDIT_NOTE} AND cn.status != 'draft') AS rounding))`;

/**
 * Refuses a credit note that takes more off its invoice than its other credit
 * notes leave. "issued" compares it with the issued ones, "all" with the drafts
 * too. A voided credit note and one without an invoice always pass. Call it in
 * the transaction that makes the credit note count.
 */
export function refuseOverCredit(noteId: string, others: "issued" | "all"): void {
  const other = `${LIVE_CREDIT_NOTE} AND cn.id != n.id
    ${others === "issued" ? "AND cn.status != 'draft'" : ""}`;
  const row = getDb()
    .query(
      `SELECT i.total, i.currency, -n.total AS amount, ${LINES("n")} AS lines,
         (SELECT COALESCE(SUM(-cn.total), 0) FROM invoices cn WHERE ${other}) AS credited,
         (SELECT COALESCE(SUM(${LINES("cn")}), 0) FROM invoices cn WHERE ${other}) AS credited_lines
       FROM invoices n JOIN invoices i ON i.id = n.reference_invoice_id
       WHERE n.id = ? AND n.type = 'credit_note' AND n.status != 'voided'`,
    )
    .get(noteId) as {
    total: number;
    currency: string;
    amount: number;
    lines: number;
    credited: number;
    credited_lines: number;
  } | null;
  if (!row || row.amount <= 0) return;

  const left = Math.max(0, round2(outstandingBalance(row.total, row.credited, row.currency)));
  const rounding = left > 0 ? round2(0.01 * (row.lines + row.credited_lines)) : 0;
  if (round2(row.amount - left) <= rounding) return;

  throw new HttpError(
    409,
    left > 0
      ? `Only ${formatCurrency(left, row.currency)} of this invoice can still be credited. To credit more, void or delete another of its credit notes first.`
      : "This invoice is already credited in full. Void or delete another of its credit notes first.",
    undefined,
    "CREDIT_LIMIT",
    { creditable_amount: left, currency: row.currency },
  );
}
