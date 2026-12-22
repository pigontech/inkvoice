import { getDb } from "../database/connection";
import type { Invoice } from "../types/invoice";
import { currencyDecimals, outstandingBalance, round2 } from "../utils/currency";

// What is still open on an invoice, once for code and once for queries: its
// total less payments, early-payment discount and issued credit notes, never
// below zero. It says nothing about the status: a draft or a voided invoice
// is not owed, whatever is open on it.

/**
 * SQL for what the credit notes issued against an invoice `i` take off it:
 * every one past draft that is neither voided nor in the trash. Credit note
 * totals are negative; this is positive.
 */
export const CREDITED_AMOUNT = `(SELECT COALESCE(SUM(-cn.total), 0) FROM invoices cn
  WHERE cn.reference_invoice_id = i.id AND cn.type = 'credit_note'
    AND cn.status NOT IN ('draft', 'voided') AND cn.deleted_at IS NULL)`;

const NO_DECIMALS = Intl.supportedValuesOf("currency")
  .filter((currency) => currencyDecimals(currency) === 0)
  .map((currency) => `'${currency}'`)
  .join(", ");

/** SQL for what is open on an invoice `i`, in its own currency: `openAmount` for queries. */
export const OPEN_AMOUNT = `(
  SELECT CASE WHEN rest <= IIF(i.currency IN (${NO_DECIMALS}), 0.5, 0.005) + 1e-9
              THEN 0 ELSE ROUND(rest, 2) END
  FROM (SELECT i.total - COALESCE(i.amount_paid, 0) - COALESCE(i.cash_discount_applied, 0)
               - ${CREDITED_AMOUNT} AS rest))`;

/**
 * SQL for whether an invoice `i` counts as revenue: money came in on it,
 * whatever its status is, unless it is a draft or voided.
 */
export const MONEY_CAME_IN = `(i.amount_paid > 0 AND i.status NOT IN ('draft', 'voided')
  AND (i.type = 'invoice' OR i.type IS NULL))`;

/** What is open on an invoice, in its own currency. */
export function openAmount(
  invoice: Pick<Invoice, "id" | "total" | "amount_paid" | "cash_discount_applied" | "currency">,
): number {
  const { credited } = getDb()
    .query(`SELECT ${CREDITED_AMOUNT} AS credited FROM invoices i WHERE i.id = ?`)
    .get(invoice.id) as { credited: number };
  const settled = (invoice.amount_paid || 0) + (invoice.cash_discount_applied || 0) + credited;
  return round2(outstandingBalance(invoice.total, settled, invoice.currency));
}

/** What is open on each of these invoices, in its own currency, by id. */
export function openAmounts(invoiceIds: string[]): Map<string, number> {
  if (invoiceIds.length === 0) return new Map();
  const placeholders = invoiceIds.map(() => "?").join(",");
  const rows = getDb()
    .query(`SELECT i.id, ${OPEN_AMOUNT} AS open FROM invoices i WHERE i.id IN (${placeholders})`)
    .all(...invoiceIds) as { id: string; open: number }[];
  return new Map(rows.map((r) => [r.id, r.open]));
}
