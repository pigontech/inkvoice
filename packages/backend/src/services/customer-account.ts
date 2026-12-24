import { getDb } from "../database/connection";
import { SMALL_DIFFERENCE } from "./open-amount";

// A customer's account: everything that moves the balance, in the order of the
// statement and in the base currency, by each document's own exchange rate. The
// statement, its schedule and the credit a customer has all go by it.
//
// Free credit is what the customer has beyond what the invoices needed: what an
// invoice was paid or credited too much, and credit notes without an invoice. A
// payment by credit is no money that comes in. As far as there is free credit
// when it is made, it only moves that to an invoice, so the balance stays. What
// something later needs, such as an invoice that was paid before its date, is
// not free. The rest of the payment has no source in Inkvoice and lowers the
// balance, as credit taken over from another tool does. So the balance is
// always what is open on the invoices less the free credit.
//
// An early-payment discount is no credit: what the credit notes take back of it
// is charged again.
//
// What went back to the customer for a credit note takes free credit too. A
// payment on a credit note, which could be recorded once, is not on the account.

export interface AccountEntry {
  kind:
    | "invoice"
    | "credit_note"
    | "payment"
    | "early_payment_discount"
    | "balance_adjustment"
    | "refund";
  date: string;
  /** The number of the document, or of the invoice it is about. */
  number: string;
  /** What it adds to the balance; negative when it lowers it. */
  change: number;
  /** The document's currency. */
  currency: string | null;
  /** Its amount in that currency, with the sign of `change`; null when only a part of it counts. */
  own_amount: number | null;
  /** The free credit after it. */
  free: number;
}

interface AccountRow {
  kind: AccountEntry["kind"];
  date: string;
  number: string;
  /** In the document's currency, with the sign it has on the balance. */
  amount: number;
  currency: string | null;
  exchange_rate: number | null;
  /** The invoice it is about; null for a refund, and for a credit note that has none. */
  invoice_id: string | null;
  by_credit: number;
}

/** SQL for the payments of an invoice `i`, the one that took its early-payment discount first. */
const BY_DISCOUNT = `FROM payments d WHERE d.invoice_id = i.id
  ORDER BY d.cash_discount > 0 DESC, d.payment_date DESC, d.rowid DESC LIMIT 1`;

/** SQL for the day an invoice `i` got its early-payment discount: that of the payment that took it. */
export const DISCOUNT_DATE = `COALESCE((SELECT d.payment_date ${BY_DISCOUNT}), i.issue_date)`;

/** SQL for the row of the latest payment `p` of an invoice `i`. */
const LATEST_PAYMENT = `p.rowid = (
  SELECT l.rowid FROM payments l WHERE l.invoice_id = i.id
  ORDER BY l.payment_date DESC, l.rowid DESC LIMIT 1)`;

// Drafts and voided documents are not on the account. Of one day the documents
// come first, then what was paid, with an early-payment discount right after the
// payment that took it, and last what was paid back. A small difference written
// off closes the balance on its own date. A bad debt is still owed, so it is not
// here.
const ACCOUNT = `
  SELECT IIF(i.type = 'credit_note', 'credit_note', 'invoice') AS kind, i.issue_date AS date,
         i.invoice_number AS number, i.total AS amount, i.currency, i.exchange_rate,
         IIF(i.type = 'credit_note', (
           SELECT o.id FROM invoices o
           WHERE o.id = i.reference_invoice_id AND o.customer_id = i.customer_id
             AND o.deleted_at IS NULL AND o.status != 'voided'), i.id) AS invoice_id,
         0 AS by_credit, 0 AS step, i.created_at AS created_at, i.rowid AS position
  FROM invoices i
  WHERE i.customer_id = $customer AND i.deleted_at IS NULL AND i.status NOT IN ('draft', 'voided')
  UNION ALL
  SELECT 'payment', p.payment_date, i.invoice_number, -p.amount, i.currency, i.exchange_rate,
         i.id, p.method IS 'credit', 1, NULL, p.rowid
  FROM payments p
  JOIN invoices i ON p.invoice_id = i.id
  WHERE i.customer_id = $customer AND i.deleted_at IS NULL AND i.status != 'voided'
    AND i.type IS NOT 'credit_note'
  UNION ALL
  SELECT 'early_payment_discount', ${DISCOUNT_DATE}, i.invoice_number, -i.cash_discount_applied,
         i.currency, i.exchange_rate, i.id, 0, 1, NULL, p.rowid
  FROM invoices i
  LEFT JOIN payments p ON p.rowid = (SELECT d.rowid ${BY_DISCOUNT})
  WHERE i.customer_id = $customer AND i.deleted_at IS NULL
    AND i.status NOT IN ('draft', 'voided') AND i.cash_discount_applied > 0
  UNION ALL
  SELECT 'balance_adjustment', i.written_off_at, i.invoice_number, -${SMALL_DIFFERENCE},
         i.currency, i.exchange_rate, i.id, 0, 1, NULL, p.rowid
  FROM invoices i
  LEFT JOIN payments p ON ${LATEST_PAYMENT}
  WHERE i.customer_id = $customer AND i.deleted_at IS NULL
    AND i.status NOT IN ('draft', 'voided') AND ${SMALL_DIFFERENCE} > 0
  UNION ALL
  SELECT 'refund', i.refunded_on, i.invoice_number, i.refunded_amount, i.currency,
         i.exchange_rate, NULL, 0, 2, NULL, i.rowid
  FROM invoices i
  WHERE i.customer_id = $customer AND i.deleted_at IS NULL
    AND i.status NOT IN ('draft', 'voided') AND i.refunded_amount > 0
  ORDER BY date, step, created_at, position, kind DESC`;

/**
 * An early-payment discount is no money, so it can't become credit. Credit
 * notes count from the full total of their invoice. As far as they reach the
 * discount, it is charged again, right after the entry that makes it so.
 */
function takeBackDiscounts(rows: AccountRow[]): AccountRow[] {
  const invoices = new Map(
    rows
      .filter((row) => row.kind === "invoice")
      .map((row) => [row.invoice_id, { total: row.amount, discount: 0, credited: 0, back: 0 }]),
  );
  const discounts = new Map(
    rows.filter((row) => row.kind === "early_payment_discount").map((row) => [row.invoice_id, row]),
  );
  return rows.flatMap((row) => {
    const invoice = invoices.get(row.invoice_id);
    const discount = discounts.get(row.invoice_id);
    if (!invoice || !discount) return [row];
    if (row === discount) invoice.discount = -row.amount;
    if (row.kind === "credit_note") invoice.credited -= row.amount;
    const reached = invoice.discount + invoice.credited - invoice.total;
    const amount = Math.max(0, Math.min(invoice.discount, reached)) - invoice.back;
    if (Math.abs(amount) < 0.005) return [row];
    invoice.back += amount;
    return [row, { ...discount, date: row.date, amount }];
  });
}

/** Everything on a customer's account, oldest first. */
export function customerAccount(customerId: string): AccountEntry[] {
  const rows = takeBackDiscounts(
    getDb().query(ACCOUNT).all({ $customer: customerId }) as AccountRow[],
  );
  const changes = rows.map((row) => row.amount * (row.exchange_rate || 1));

  // The credit there is after each entry, before any of it is used.
  /** What is left of each invoice; below zero is what it has too much. */
  const rests = new Map<string, number>();
  let credit = 0;
  const credits = rows.map(({ invoice_id }, n) => {
    const before = (invoice_id && rests.get(invoice_id)) || 0;
    const after = before + changes[n];
    if (invoice_id) rests.set(invoice_id, after);
    credit += invoice_id ? Math.min(0, before) - Math.min(0, after) : -changes[n];
    return credit;
  });
  /** The least of it from each entry on. */
  const lowest = credits.slice();
  for (let n = lowest.length - 2; n >= 0; n--) lowest[n] = Math.min(lowest[n], lowest[n + 1]);

  let used = 0;
  return rows.map(({ kind, date, number, amount, currency, by_credit }, n) => {
    let change = changes[n];
    let own_amount: number | null = amount;
    if (by_credit) {
      const free = Math.min(credits[n - 1] ?? 0, lowest[n]) - used;
      // A rest below half a cent is none.
      const covered = -change <= free + 0.005 ? -change : Math.max(0, free);
      used += covered;
      change += covered;
      if (covered >= 0.005) own_amount = null;
    }
    return { kind, date, number, change, currency, own_amount, free: credits[n] - used };
  });
}

/** What the customer owes at the end of a day, which is what a statement up to it closes with. */
export function balanceOn(customerId: string, day: string): number {
  return customerAccount(customerId)
    .filter((entry) => entry.date <= day)
    .reduce((sum, entry) => sum + entry.change, 0);
}

/**
 * The credit a customer can still use at the end of a day, in the base
 * currency. What is dated after it and takes credit has taken it already.
 */
export function freeCredit(customerId: string, day: string): number {
  const entries = customerAccount(customerId);
  const now = entries.findLast((entry) => entry.date <= day)?.free ?? 0;
  const later = entries.filter((entry) => entry.date > day).map((entry) => entry.free);
  return Math.max(0, Math.min(now, ...later));
}
