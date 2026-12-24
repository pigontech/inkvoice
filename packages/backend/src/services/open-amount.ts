import { getDb } from "../database/connection";
import type { Invoice } from "../types/invoice";
import { currencyDecimals, outstandingBalance, round2 } from "../utils/currency";

// What is still open on an invoice, once for code and once for queries: its
// total less payments, early-payment discount, a small difference written off
// and issued credit notes, never below zero. It says nothing about the status:
// a draft or a voided invoice is not owed, whatever is open on it. A bad debt
// is owed, so all of it stays open.

/** SQL for the credit notes `cn` of an invoice `i` that are neither voided nor in the trash. */
export const LIVE_CREDIT_NOTE = `cn.reference_invoice_id = i.id AND cn.type = 'credit_note'
    AND cn.status != 'voided' AND cn.deleted_at IS NULL`;

/**
 * SQL for what the credit notes issued against an invoice `i` take off it:
 * every live one past draft. Credit note totals are negative; this is positive.
 */
export const CREDITED_AMOUNT = `(SELECT COALESCE(SUM(-cn.total), 0) FROM invoices cn
  WHERE ${LIVE_CREDIT_NOTE} AND cn.status != 'draft')`;

/** SQL for the small difference written off on an invoice `i`, which settles it as a discount does. */
export const SMALL_DIFFERENCE =
  "IIF(i.write_off_kind = 'small_difference', i.written_off_amount, 0)";

const NO_DECIMALS = Intl.supportedValuesOf("currency")
  .filter((currency) => currencyDecimals(currency) === 0)
  .map((currency) => `'${currency}'`)
  .join(", ");

/** SQL for the largest rest that still counts as nothing, in a document's currency. */
const NOTHING = (doc: string) => `(IIF(${doc}.currency IN (${NO_DECIMALS}), 0.5, 0.005) + 1e-9)`;

/** SQL for what is left of an invoice `i`, in its own currency; below zero is what it has too much. */
const REST = `(i.total - COALESCE(i.amount_paid, 0) - COALESCE(i.cash_discount_applied, 0)
  - ${SMALL_DIFFERENCE} - ${CREDITED_AMOUNT})`;

/**
 * SQL for the part of an early-payment discount that the credit notes of its
 * invoice take back: they count from the full total, so as far as they reach
 * the discount, it is no longer given. A small difference can't be reached: it
 * is gone once a credit note covers the rest.
 */
export const TAKEN_BACK = (discount: string, credited: string, total: string) =>
  `MAX(0, MIN(${discount}, ${discount} + ${credited} - ${total}))`;

/**
 * SQL for what an invoice `i` has too much, in its own currency: what was paid
 * or credited beyond what it needed. Below zero is what is left of it.
 */
export const TOO_MUCH = `(-${REST}
  - ${TAKEN_BACK("COALESCE(i.cash_discount_applied, 0)", CREDITED_AMOUNT, "i.total")})`;

/** SQL for what is open on an invoice `i`, in its own currency: `openAmount` for queries. */
export const OPEN_AMOUNT = `(
  SELECT CASE WHEN rest <= ${NOTHING("i")} THEN 0 ELSE ROUND(rest, 2) END
  FROM (SELECT ${REST} AS rest))`;

/**
 * SQL for whether an invoice `i` counts as revenue: something was paid on it,
 * whatever its status is, unless it is a draft or voided.
 */
export const MONEY_CAME_IN = `(i.amount_paid > 0 AND i.status NOT IN ('draft', 'voided')
  AND (i.type = 'invoice' OR i.type IS NULL))`;

/**
 * SQL for the money that came in on an invoice `i`, in its own currency: what
 * was paid on it, without the credit of the customer that was used for it.
 */
export const MONEY_RECEIVED = `(i.amount_paid - (
  SELECT COALESCE(SUM(p.amount), 0) FROM payments p
  WHERE p.invoice_id = i.id AND p.method = 'credit'))`;

/** SQL for whether money went back to the customer for a credit note `i` that counts. */
export const WENT_BACK = "(i.refunded_amount > 0 AND i.status NOT IN ('draft', 'voided'))";

/**
 * SQL for what a document `i` adds to its customer's revenue, in its own
 * currency: the money that came in on an invoice, less what went back for a
 * credit note.
 */
export const MONEY_KEPT = `CASE WHEN ${MONEY_CAME_IN} THEN ${MONEY_RECEIVED}
  WHEN ${WENT_BACK} THEN -i.refunded_amount ELSE 0 END`;

/**
 * SQL for whether nothing more is expected on an invoice: it is paid or
 * complete, or a part was paid and the rest is written off.
 */
const CLOSED = (doc: string) => `(${doc}.status IN ('paid', 'complete')
  OR (${doc}.status = 'written_off' AND ${doc}.amount_paid > 0))`;

/** SQL for whether payments, early-payment discount and write-off alone do not cover an invoice. */
const NEEDS_CREDIT = (doc: string) => `(${doc}.total - COALESCE(${doc}.amount_paid, 0)
  - COALESCE(${doc}.cash_discount_applied, 0) - ${doc}.written_off_amount > ${NOTHING(doc)})`;

/**
 * SQL for whether a document `i` counts in settled revenue, with KEPT_TOTAL and
 * on its own date: an invoice nothing more is expected on, and a credit note of
 * such an invoice that is paid or complete, or that helped to settle it because
 * payments, early-payment discount and write-off alone do not cover it. A
 * credit note without an invoice counts once it is paid or complete. It does
 * not look at the trash for `i`.
 */
export const SETTLED = `IIF(i.type = 'credit_note' AND i.reference_invoice_id IS NOT NULL,
  i.status NOT IN ('draft', 'voided') AND EXISTS (
    SELECT 1 FROM invoices o
    WHERE o.id = i.reference_invoice_id AND ${CLOSED("o")}
      AND o.deleted_at IS NULL
      AND (${CLOSED("i")} OR ${NEEDS_CREDIT("o")})),
  ${CLOSED("i")})`;

/** SQL for the early-payment discount on an invoice `i` that the credit notes in settled revenue left. */
const DISCOUNT_GIVEN = `IIF(COALESCE(i.cash_discount_applied, 0) = 0, 0, i.cash_discount_applied
  - ${TAKEN_BACK(
    "i.cash_discount_applied",
    `(SELECT COALESCE(SUM(-cn.total), 0) FROM invoices cn
       WHERE ${LIVE_CREDIT_NOTE} AND cn.status != 'draft'
         AND (${CLOSED("cn")} OR ${NEEDS_CREDIT("i")}))`,
    "i.total",
  )})`;

/**
 * SQL for what a document `i` brings in, in its own currency: its total less
 * what was written off and the discount given for paying early.
 */
export const KEPT_TOTAL = `(i.total - i.written_off_amount - ${DISCOUNT_GIVEN})`;

/** What the issued credit notes take off an invoice, in its own currency. */
export function creditedAmount(invoiceId: string): number {
  const { credited } = getDb()
    .query(`SELECT ${CREDITED_AMOUNT} AS credited FROM invoices i WHERE i.id = ?`)
    .get(invoiceId) as { credited: number };
  return round2(credited);
}

/** What is open on an invoice, in its own currency. */
export function openAmount(
  invoice: Pick<
    Invoice,
    | "id"
    | "total"
    | "amount_paid"
    | "cash_discount_applied"
    | "write_off_kind"
    | "written_off_amount"
    | "currency"
  >,
): number {
  const difference = invoice.write_off_kind === "small_difference" ? invoice.written_off_amount : 0;
  const settled =
    (invoice.amount_paid || 0) +
    (invoice.cash_discount_applied || 0) +
    difference +
    creditedAmount(invoice.id);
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
