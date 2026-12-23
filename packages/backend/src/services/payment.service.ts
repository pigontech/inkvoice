import crypto from "node:crypto";
import { getDb } from "../database/connection";
import type { Invoice } from "../types/invoice";
import {
  type CashDiscountConfig,
  cashDiscountOn,
  hasCashDiscount,
  isWithinCashDiscountWindow,
} from "../utils/cash-discount";
import { round2 } from "../utils/currency";
import { openStatus } from "../utils/invoice-status";
import { logger } from "../utils/logger";
import { logActivity } from "./activity.service";
import { openAmount } from "./open-amount";

export interface Payment {
  id: string;
  invoice_id: string;
  amount: number;
  payment_date: string;
  method: string;
  reference: string | null;
  notes: string | null;
  created_at: string;
}

/** The note on a payment that came through PayPal, which is stored as a card payment. */
export const PAYPAL_NOTE = "Paid via PayPal";

export type RecordPaymentResult =
  | {
      success: true;
      data: Payment;
      /** Whether this payment settled the invoice: it was not paid before and is now. */
      settled: boolean;
    }
  | { success: false; error: string };

/** SQL that takes the write-off off an invoice, for the SET of an UPDATE. */
export const NO_WRITE_OFF = `write_off_kind = NULL, written_off_at = NULL,
  written_off_amount = 0, write_off_note = NULL`;

/** SQL that takes the dispute mark off an invoice, for the SET of an UPDATE. */
export const NO_DISPUTE = "disputed_at = NULL, dispute_note = NULL";

/**
 * Brings what an invoice was paid, what is written off on it and its status up
 * to date, after its payments, its credit notes or its write-off changed.
 * Returns whether that settled it: it was not paid before and is now.
 *
 * A bad debt is always all that is still open. A small difference settles the
 * invoice, so it shrinks when a part of it is paid after all, and goes once
 * more than that is open again. Neither outlives the rest it stood for, and a
 * dispute ends when nothing is open or the rest is written off.
 */
export function recalculateInvoicePayments(invoiceId: string): boolean {
  const db = getDb();
  const row = db
    .query("SELECT COALESCE(SUM(amount), 0) as total_paid FROM payments WHERE invoice_id = ?")
    .get(invoiceId) as { total_paid: number };

  const invoice = db
    .query(
      `SELECT id, total, status, currency, due_date, amount_paid, cash_discount_applied,
              write_off_kind, written_off_amount
       FROM invoices WHERE id = ?`,
    )
    .get(invoiceId) as Pick<
    Invoice,
    | "id"
    | "total"
    | "status"
    | "currency"
    | "due_date"
    | "amount_paid"
    | "cash_discount_applied"
    | "write_off_kind"
    | "written_off_amount"
  > | null;
  if (!invoice) return false;

  const amountPaid = round2(row.total_paid);
  const rest = openAmount({ ...invoice, amount_paid: amountPaid, write_off_kind: null });
  const badDebt = invoice.write_off_kind === "bad_debt";
  const smallDifference =
    invoice.write_off_kind === "small_difference" && rest <= invoice.written_off_amount;
  const writtenOff = badDebt || smallDifference ? rest : 0;
  const open = smallDifference ? 0 : rest;
  const moneyIn = amountPaid + (invoice.cash_discount_applied || 0) > 0;
  let newStatus = invoice.status;

  // A draft or a voided invoice keeps its status, and so does a complete one
  // with nothing open. With something open on it, it is an open invoice again.
  if (invoice.status === "complete") {
    if (open > 0) newStatus = openStatus({ ...invoice, amount_paid: amountPaid });
  } else if (!["draft", "voided"].includes(invoice.status)) {
    if (open === 0 && moneyIn) {
      newStatus = "paid";
    } else if (badDebt) {
      // Credited in full without a payment, it is as open as before the write-off.
      newStatus = open > 0 ? "written_off" : openStatus(invoice);
    } else if (open > 0 || invoice.amount_paid > 0) {
      // Something is open, or the last payment is gone. Overdue stays overdue.
      if (invoice.status !== "overdue") newStatus = moneyIn ? "partially_paid" : "sent";
    }
    // Credited in full without a payment: the status stays.
  }

  const disputable = open > 0 && newStatus !== "written_off";
  db.run(
    `UPDATE invoices SET amount_paid = ?, status = ?, updated_at = datetime('now'),
       ${writtenOff > 0 ? "written_off_amount = ?" : NO_WRITE_OFF}
       ${disputable ? "" : `, ${NO_DISPUTE}`} WHERE id = ?`,
    writtenOff > 0
      ? [amountPaid, newStatus, writtenOff, invoiceId]
      : [amountPaid, newStatus, invoiceId],
  );
  return newStatus === "paid" && invoice.status !== "paid";
}

export function recordPayment(
  invoiceId: string,
  data: {
    amount: number;
    payment_date: string;
    method?: string;
    reference?: string;
    notes?: string;
    apply_cash_discount?: boolean;
  },
): RecordPaymentResult {
  const db = getDb();

  const invoice = db
    .query(
      `SELECT id, type, status, total, currency, amount_paid, issue_date, cash_discount_type,
              cash_discount_value, cash_discount_days, cash_discount_applied, write_off_kind,
              written_off_amount
       FROM invoices WHERE id = ? AND deleted_at IS NULL`,
    )
    .get(invoiceId) as {
    id: string;
    type: Invoice["type"];
    status: string;
    total: number;
    currency: string;
    amount_paid: number;
    issue_date: string;
    cash_discount_type: string | null;
    cash_discount_value: number;
    cash_discount_days: number;
    cash_discount_applied: number;
    write_off_kind: Invoice["write_off_kind"];
    written_off_amount: number;
  } | null;

  if (!invoice) return { success: false, error: "Invoice not found" };
  if (invoice.type === "credit_note") {
    return {
      success: false,
      error:
        "A credit note takes no payment. Mark it as paid once the money went back to the customer.",
    };
  }
  if (["draft", "voided", "complete"].includes(invoice.status)) {
    return {
      success: false,
      error: "Cannot record payment for draft, voided, or complete invoices",
    };
  }
  if (data.amount <= 0) return { success: false, error: "Payment amount must be greater than 0" };

  let effectiveAmount = data.amount;

  // Early-payment (cash) discount: allow settling for less than the balance on
  // condition the payment arrives inside the discount window.
  if (data.apply_cash_discount) {
    const config: CashDiscountConfig = {
      type: invoice.cash_discount_type,
      value: invoice.cash_discount_value,
      days: invoice.cash_discount_days,
    };
    const balance = openAmount(invoice);
    if (!hasCashDiscount(config)) {
      return { success: false, error: "This invoice has no early-payment discount" };
    }
    if (!isWithinCashDiscountWindow(invoice.issue_date, data.payment_date, config.days || 0)) {
      return { success: false, error: "Early-payment discount window has passed" };
    }
    if (invoice.status === "paid") {
      return { success: false, error: "Invoice is already paid" };
    }
    const discount = cashDiscountOn(balance, {
      type: config.type!,
      value: config.value!,
      days: config.days!,
    });
    if (Math.abs(round2(data.amount) - round2(balance - discount)) > 0.01) {
      return { success: false, error: "Payment amount must equal the discounted balance" };
    }
    effectiveAmount = round2(balance - discount);
    db.run(
      "UPDATE invoices SET cash_discount_applied = cash_discount_applied + ?, updated_at = datetime('now') WHERE id = ?",
      [discount, invoiceId],
    );
  }

  const id = crypto.randomBytes(16).toString("hex");
  db.run(
    `INSERT INTO payments (id, invoice_id, amount, payment_date, method, reference, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      invoiceId,
      effectiveAmount,
      data.payment_date,
      data.method || "bank_transfer",
      data.reference || null,
      data.notes || null,
    ],
  );

  const settled = recalculateInvoicePayments(invoiceId);
  const payment = db.query("SELECT * FROM payments WHERE id = ?").get(id) as Payment;
  return { success: true, data: payment, settled };
}

/**
 * A gateway confirmed a payment, so the money has moved, but recordPayment
 * refused it: the invoice was voided, completed or moved to the trash before
 * the customer finished paying. Leave a trace the merchant can find, as
 * auto-bill does for a charge it cannot record. A redelivered event is not
 * logged when its reference is already recorded as a payment (the invoice
 * may have been completed since) or already logged here.
 */
export function logUnrecordedGatewayPayment(details: {
  invoiceId: string;
  gateway: string;
  amount: number;
  reference?: string;
  error: string;
}): void {
  const { invoiceId, gateway, amount, reference, error } = details;
  // Nothing was paid, so there is nothing to reconcile.
  if (!(amount > 0)) return;
  const db = getDb();
  if (
    reference &&
    (db
      .query("SELECT 1 FROM payments WHERE invoice_id = ? AND reference = ? LIMIT 1")
      .get(invoiceId, reference) ||
      db
        .query(
          `SELECT 1 FROM activity_log WHERE action = 'payment_unrecorded' AND resource_id = ?
           AND json_extract(metadata, '$.reference') = ? LIMIT 1`,
        )
        .get(invoiceId, reference))
  ) {
    return;
  }

  logger.error(
    { invoiceId, gateway, reference, amount, error },
    `${gateway} payment received but not recorded`,
  );
  // No deleted_at filter: a trashed invoice is one of the cases that lands here.
  const invoice = db.query("SELECT invoice_number FROM invoices WHERE id = ?").get(invoiceId) as {
    invoice_number: string;
  } | null;
  logActivity({
    user_id: null,
    user_name: "System",
    action: "payment_unrecorded",
    resource_type: "invoice",
    resource_id: invoiceId,
    metadata: {
      invoice_number: invoice?.invoice_number,
      gateway,
      amount,
      reference: reference ?? null,
      reason: error,
    },
  });
}

/**
 * What was paid on an invoice when it was issued: the payments dated up to the
 * invoice date, and the early-payment discount when no later payment can have
 * brought it. An e-invoice says this in both of its parts, whatever came after.
 */
export function paidAtIssue(
  invoice: Pick<Invoice, "id" | "issue_date" | "total" | "amount_paid" | "cash_discount_applied">,
): Pick<Invoice, "amount_paid" | "cash_discount_applied"> & { payments: Payment[] } {
  const payments = getDb()
    .query(
      `SELECT * FROM payments WHERE invoice_id = ? AND date(payment_date) <= date(?)
       ORDER BY payment_date DESC, created_at DESC`,
    )
    .all(invoice.id, invoice.issue_date) as Payment[];
  const paid = round2(payments.reduce((sum, p) => sum + p.amount, 0));
  const discount = paid === invoice.amount_paid ? invoice.cash_discount_applied || 0 : 0;
  // More than the total is the customer's credit and no part of this invoice.
  const most = Math.max(0, round2(invoice.total - discount));
  return { payments, amount_paid: Math.min(paid, most), cash_discount_applied: discount };
}

export function listPayments(invoiceId: string): Payment[] {
  const db = getDb();
  return db
    .query(
      "SELECT * FROM payments WHERE invoice_id = ? ORDER BY payment_date DESC, created_at DESC",
    )
    .all(invoiceId) as Payment[];
}

export function deletePayment(
  invoiceId: string,
  paymentId: string,
): { success: true; invoiceId: string } | { success: false; error: string } {
  const db = getDb();
  const payment = db
    .query("SELECT * FROM payments WHERE id = ? AND invoice_id = ?")
    .get(paymentId, invoiceId) as Payment | null;
  if (!payment) return { success: false, error: "Payment not found" };

  // The early-payment discount came with the latest payment, as the statement has it.
  const latest = db
    .query(
      `SELECT id FROM payments WHERE invoice_id = ?
       ORDER BY payment_date DESC, rowid DESC LIMIT 1`,
    )
    .get(payment.invoice_id) as { id: string };

  db.run("DELETE FROM payments WHERE id = ?", [paymentId]);
  // The discount goes with its payment; a fresh payment can re-claim it if
  // still inside the window. A small difference written off goes with every
  // payment, since more than that is open now.
  if (latest.id === paymentId) {
    db.run("UPDATE invoices SET cash_discount_applied = 0 WHERE id = ?", [payment.invoice_id]);
  }
  recalculateInvoicePayments(payment.invoice_id);
  // A credit note can have payments from before refunds were kept. Without
  // them it is open again, and nothing went back.
  db.run(
    `UPDATE invoices SET refunded_amount = 0, refunded_on = NULL
     WHERE id = ? AND type = 'credit_note' AND status = 'sent'`,
    [payment.invoice_id],
  );

  return { success: true, invoiceId: payment.invoice_id };
}
