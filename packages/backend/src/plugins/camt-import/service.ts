// CAMT.053 import: match a statement's transactions against invoices and
// record the payments. A transaction settles an invoice when its reference
// names the invoice, the currency agrees, and the amount equals what is left
// open — so partial payments import as partial payments, and the payment
// service's own recalculation flips the invoice to paid. Re-importing the
// same statement is a no-op: a reference already recorded for the invoice is
// a duplicate. Nothing that does not match is recorded; it is only reported.

import { getDb } from "../../database/connection";
import { recordPayment } from "../../services/payment.service";
import { round2 } from "../../utils/currency";
import { type CamtTransaction, parseCamt053 } from "./camt-parser";

export type ImportRowStatus =
  | "paid"
  | "duplicate"
  | "no_invoice"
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
}

interface InvoiceRow {
  id: string;
  invoice_number: string;
  currency: string;
  total: number;
  amount_paid: number;
}

export function importCamt(xmlText: string): ImportResult | { error: string } {
  const parsed = parseCamt053(xmlText);
  if ("error" in parsed) return parsed;

  const rows: ImportRow[] = [];
  let paid = 0;
  for (const txn of parsed.transactions) {
    const row = importTransaction(txn);
    if (row.status === "paid") paid += 1;
    rows.push(row);
  }
  return { rows, paid };
}

function importTransaction(txn: CamtTransaction): ImportRow {
  const base = {
    reference: txn.refs[0] ?? null,
    amount: txn.incomplete ? null : txn.amount,
    currency: txn.currency || null,
    date: txn.date || null,
  };
  if (txn.incomplete || !txn.refs.length) {
    return {
      ...base,
      status: "invalid",
      invoice_number: null,
      reason: "The transaction lacks a usable amount, currency, date or reference",
    };
  }

  const invoice = findInvoice(txn.refs);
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
  if (paymentRecorded(invoice.id, txn.refs)) {
    return {
      ...base,
      status: "duplicate",
      invoice_number: invoice.invoice_number,
      reason: "This reference is already recorded for the invoice",
    };
  }
  if (Math.abs(round2(txn.amount) - invoice.balance) > 0.01) {
    return {
      ...base,
      status: "amount_mismatch",
      invoice_number: invoice.invoice_number,
      reason: `The invoice has ${invoice.balance.toFixed(2)} ${invoice.currency} left open`,
    };
  }

  const result = recordPayment(invoice.id, {
    amount: invoice.balance,
    payment_date: txn.date,
    method: "bank_transfer",
    reference: txn.refs[0],
    notes: "Imported from a CAMT.053 statement",
  });
  if (!result.success) {
    return {
      ...base,
      status: "invalid",
      invoice_number: invoice.invoice_number,
      reason: result.error,
    };
  }
  return { ...base, status: "paid", invoice_number: invoice.invoice_number, reason: null };
}

/**
 * The invoice a transaction names, if it could pay one: an invoice that is
 * neither draft, voided nor complete, found by any of the reference candidates.
 */
function findInvoice(refs: string[]): OpenInvoice | null {
  const db = getDb();
  for (const ref of refs) {
    const row = db
      .query(
        `SELECT id, invoice_number, currency, total, amount_paid FROM invoices
         WHERE invoice_number = ? COLLATE NOCASE AND deleted_at IS NULL
           AND status NOT IN ('draft', 'voided', 'complete')`,
      )
      .get(ref) as InvoiceRow | undefined;
    if (row) {
      return { ...row, balance: round2(row.total - (row.amount_paid || 0)) };
    }
  }
  return null;
}

/** Whether any candidate reference was already recorded for the invoice. */
function paymentRecorded(invoiceId: string, refs: string[]): boolean {
  const db = getDb();
  const placeholders = refs.map(() => "?").join(", ");
  const row = db
    .query(`SELECT 1 FROM payments WHERE invoice_id = ? AND reference IN (${placeholders}) LIMIT 1`)
    .get(invoiceId, ...refs);
  return !!row;
}
