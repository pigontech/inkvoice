// CAMT.053 import: match a statement's bookings against invoices and
// record the payments. A booking settles an invoice when its reference
// names the invoice, the currency agrees, and the amount equals what is
// left open, also after an earlier payment, or the reduced amount the
// invoice offers until its last day for paying early. Re-importing the same
// statement is a no-op: a booking already recorded for the invoice with
// the same reference, amount and date is a duplicate. Nothing that does
// not match is recorded; it is only reported.

import { getDb } from "../../database/connection";
import { toPay } from "../../services/discount-offer";
import { OPEN_AMOUNT } from "../../services/open-amount";
import { recordPayment } from "../../services/payment.service";
import {
  BY_SYSTEM,
  type FollowUpOptions,
  type PaidBy,
  type PaymentMade,
  paymentMade,
} from "../../services/payment-follow-up.service";
import { round2 } from "../../utils/currency";
import { type CamtTransaction, parseCamt053 } from "./camt-parser";

export type ImportRowStatus =
  | "paid"
  | "duplicate"
  | "no_invoice"
  | "ambiguous"
  | "amount_mismatch"
  | "currency_mismatch"
  | "invalid";

export interface ImportRow {
  status: ImportRowStatus;
  reference: string | null;
  amount: number | null;
  currency: string | null;
  date: string | null;
  invoice_number: string | null;
  /** What the named invoice has left open, when the amount differs from it. */
  open_amount: number | null;
  reason: string | null;
}

export interface ImportResult {
  rows: ImportRow[];
  paid: number;
}

interface OpenInvoice {
  id: string;
  invoice_number: string;
  currency: string;
  balance: number;
  discount_offer_until: string | null;
}

const NOTE = "Imported from a CAMT.053 statement";
/** For a booking whose reference the invoice already has on another payment. */
const noteWith = (reference: string) => `${NOTE} (reference ${reference})`;

/** The most parts an invoice number has, as RE-2026-0001 has three. */
const MAX_NUMBER_PARTS = 8;

export function importCamt(
  xmlText: string,
  by: PaidBy = BY_SYSTEM,
  followUp: FollowUpOptions = {},
): ImportResult | { error: string } {
  const parsed = parseCamt053(xmlText);
  if ("error" in parsed) return parsed;

  const rows: ImportRow[] = [];
  const invoices = payableInvoices();
  const made: PaymentMade[] = [];
  for (const txn of parsed.transactions) rows.push(importTransaction(txn, invoices, made));
  paymentMade(made, by, followUp);
  return { rows, paid: made.length };
}

function importTransaction(
  txn: CamtTransaction,
  invoices: Map<string, OpenInvoice>,
  made: PaymentMade[],
): ImportRow {
  const base = {
    reference: txn.refs[0] ?? null,
    amount: txn.incomplete ? null : txn.amount,
    currency: txn.currency || null,
    date: txn.date || null,
    open_amount: null,
  };
  if (txn.incomplete || !txn.refs.length) {
    return {
      ...base,
      status: "invalid",
      invoice_number: null,
      reason: "The transaction lacks a usable amount, currency, date or reference",
    };
  }

  const named = namedInvoices(txn.refs, invoices);
  // Before anything else: the same file again must not settle the next invoice
  // a reference names.
  const recorded = named.find((i) => paymentRecorded(i.id, txn));
  if (recorded) {
    return {
      ...base,
      status: "duplicate",
      invoice_number: recorded.invoice_number,
      reason: "This booking is already recorded for the invoice",
    };
  }
  const settles = (i: OpenInvoice) =>
    Math.abs(round2(txn.amount) - i.balance) < 0.005 || takesDiscount(i, txn);
  const fitting = named.filter((i) => i.currency === txn.currency && settles(i));
  if (fitting.length > 1) {
    return {
      ...base,
      status: "ambiguous",
      invoice_number: null,
      reason: "More than one open invoice with this amount is named",
    };
  }
  const invoice = fitting[0] ?? named[0];
  if (!invoice) {
    return {
      ...base,
      status: "no_invoice",
      invoice_number: null,
      reason: "No open invoice carries this reference",
    };
  }
  if (txn.currency !== invoice.currency) {
    return {
      ...base,
      status: "currency_mismatch",
      invoice_number: invoice.invoice_number,
      reason: `The invoice is in ${invoice.currency}, the payment in ${txn.currency}`,
    };
  }
  if (!settles(invoice)) {
    return {
      ...base,
      status: "amount_mismatch",
      invoice_number: invoice.invoice_number,
      open_amount: invoice.balance,
      reason: `The invoice has ${invoice.balance.toFixed(2)} ${invoice.currency} left open`,
    };
  }

  // The schema allows one payment per (invoice, reference); a second
  // booking carrying the same reference goes in without one, keeping the
  // reference in its notes so nothing is lost.
  const refTaken = referenceTaken(invoice.id, txn.refs[0]);
  const discounted = takesDiscount(invoice, txn);
  const result = recordPayment(invoice.id, {
    amount: discounted ? round2(txn.amount) : invoice.balance,
    apply_cash_discount: discounted,
    payment_date: txn.date,
    method: "bank_transfer",
    reference: refTaken ? undefined : txn.refs[0],
    notes: refTaken ? noteWith(txn.refs[0]) : NOTE,
  });
  if (!result.success) {
    return {
      ...base,
      status: "invalid",
      invoice_number: invoice.invoice_number,
      reason: result.error,
    };
  }
  made.push({ invoiceId: invoice.id, payment: result.data, settled: result.settled });
  invoice.balance = 0;
  return { ...base, status: "paid", invoice_number: invoice.invoice_number, reason: null };
}

/**
 * Whether the booking is the reduced amount an invoice offered its customer
 * for paying early, booked by the bank on the last day at the latest.
 */
function takesDiscount(invoice: OpenInvoice, txn: CamtTransaction): boolean {
  if (!invoice.discount_offer_until || invoice.balance <= 0) return false;
  const { reduced } = toPay(invoice.id, txn.date);
  return reduced !== null && Math.abs(round2(txn.amount) - reduced) < 0.005;
}

/** The letters and digits of a text, part by part: "RE-2026-0001," has RE, 2026 and 0001. */
const partsOf = (text: string) => [...text.matchAll(/[\p{L}\p{N}]+/gu)];

/** Part `from` to part `to` of a text with what is between them, as a lookup key. */
function keyOf(text: string, parts: RegExpExecArray[], from = 0, to = parts.length - 1): string {
  return text.slice(parts[from].index, parts[to].index + parts[to][0].length).toUpperCase();
}

/** The invoices a booking could pay (neither draft, voided nor complete), by number. */
function payableInvoices(): Map<string, OpenInvoice> {
  const rows = getDb()
    .query(
      `SELECT i.id, i.invoice_number, i.currency, ${OPEN_AMOUNT} AS balance,
              i.discount_offer_until
       FROM invoices i
       WHERE i.deleted_at IS NULL AND i.status NOT IN ('draft', 'voided', 'complete')
         AND (i.type = 'invoice' OR i.type IS NULL)`,
    )
    .all() as OpenInvoice[];
  const byNumber = new Map<string, OpenInvoice>();
  for (const invoice of rows) {
    const parts = partsOf(invoice.invoice_number);
    if (parts.length) byNumber.set(keyOf(invoice.invoice_number, parts), invoice);
  }
  return byNumber;
}

/** The invoices whose number stands anywhere in the references, as "Rechnung:RE-2026-0001, danke". */
function namedInvoices(refs: string[], invoices: Map<string, OpenInvoice>): OpenInvoice[] {
  const named = new Set<OpenInvoice>();
  for (const ref of refs) {
    const parts = partsOf(ref);
    for (let from = 0; from < parts.length; from++) {
      // The longest number first, so RE-2026-1 isn't read as 2026-1.
      for (let to = Math.min(from + MAX_NUMBER_PARTS, parts.length) - 1; to >= from; to--) {
        const invoice = invoices.get(keyOf(ref, parts, from, to));
        if (!invoice) continue;
        named.add(invoice);
        from = to;
        break;
      }
    }
  }
  return [...named];
}

/**
 * Whether this exact booking was already recorded for the invoice: same
 * reference, amount and date. A second, different payment for the same
 * invoice passes; only re-importing the statement is caught.
 */
function paymentRecorded(invoiceId: string, txn: CamtTransaction): boolean {
  const db = getDb();
  for (const ref of txn.refs) {
    const row = db
      .query(
        `SELECT 1 FROM payments
         WHERE invoice_id = ? AND (reference = ? OR notes = ?) AND amount = ? AND payment_date = ?
         LIMIT 1`,
      )
      .get(invoiceId, ref, noteWith(ref), round2(txn.amount), txn.date);
    if (row) return true;
  }
  return false;
}

/** Whether the reference column is already taken on the invoice (schema: one payment per reference). */
function referenceTaken(invoiceId: string, reference: string): boolean {
  const db = getDb();
  const row = db
    .query("SELECT 1 FROM payments WHERE invoice_id = ? AND reference = ? LIMIT 1")
    .get(invoiceId, reference);
  return !!row;
}
