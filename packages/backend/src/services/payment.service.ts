import crypto from "node:crypto";
import { getDb } from "../database/connection";
import type { Invoice } from "../types/invoice";
import type { CardFeeCards } from "../utils/card-fee-places";
import {
  type CashDiscountConfig,
  cashDiscountOn,
  hasCashDiscount,
  isWithinCashDiscountWindow,
} from "../utils/cash-discount";
import { round2 } from "../utils/currency";
import { HttpError } from "../utils/http-error";
import { openStatus } from "../utils/invoice-status";
import { logger } from "../utils/logger";
import { refuseCash } from "../utils/payment-methods";
import { logActivity } from "./activity.service";
import { discountOffer, toPay } from "./discount-offer";
import type { PaidBy } from "./invoice-paid";
import { OPEN_AMOUNT, openAmount } from "./open-amount";
import { getAllSettings } from "./settings.service";

export interface Payment {
  id: string;
  invoice_id: string;
  amount: number;
  payment_date: string;
  method: string;
  reference: string | null;
  notes: string | null;
  /** The early-payment discount it took, in the invoice's currency; 0 for most. */
  cash_discount: number;
  /** The same on every payment of one that covers several invoices. */
  payment_group_id: string | null;
  /** The card fee the customer paid on top of `amount`; 0 for most. */
  surcharge_amount: number;
  /** Which cards had that fee, for its name: credit cards only, or all. Null without one. */
  surcharge_cards: CardFeeCards | null;
  created_at: string;
}

/** A payment as listed on an invoice: when it covers several invoices, the group's total and the others. */
export interface PaymentWithGroup extends Payment {
  group_total: number | null;
  group_invoices: { id: string; invoice_number: string; amount: number }[];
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
  | PaymentRefusal;

/** Why a payment was not recorded. */
export interface PaymentRefusal {
  success: false;
  error: string;
  /** Set when the invoice has a payment with this reference already. */
  code?: "PAYMENT_REFERENCE_TAKEN";
  /** The invoice it is about, for a payment that covers several. */
  data?: { invoice_number: string };
}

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

interface PaymentInput {
  amount: number;
  payment_date: string;
  method?: string;
  reference?: string;
  notes?: string;
  /** Set by recordGroupPayment only: no request may put a payment in a group. */
  payment_group_id?: string | null;
  /** The card fee on top of the amount, set for a gateway's payment only. */
  surcharge_amount?: number;
  surcharge_cards?: CardFeeCards;
  /** Set for the history another app kept, which comes over as it was: no request may set it. */
  imported?: boolean;
}

/** What a payment comes to, and the early-payment discount that goes with it. */
interface Booking {
  amount: number;
  discount: number;
}

type PayableInvoice = Pick<
  Invoice,
  | "id"
  | "type"
  | "status"
  | "total"
  | "currency"
  | "amount_paid"
  | "issue_date"
  | "cash_discount_type"
  | "cash_discount_value"
  | "cash_discount_days"
  | "cash_discount_applied"
  | "write_off_kind"
  | "written_off_amount"
  | "discount_offer_until"
  | "discount_offer_full"
  | "discount_offer_reduced"
>;

/**
 * Records a payment somebody entered or a bank file has. With
 * `apply_cash_discount` it has to be what settles the invoice with the
 * early-payment discount, in time. When that is left out, a payment of exactly
 * the reduced amount an invoice offers its customer, in time, takes it too.
 */
export function recordPayment(
  invoiceId: string,
  data: PaymentInput & { apply_cash_discount?: boolean },
): RecordPaymentResult {
  return bookPayment(invoiceId, data, (invoice) => {
    if (data.reference && hasReference(invoiceId, data.reference)) {
      return {
        success: false,
        error:
          "This invoice already has a payment with this reference. If this is another payment, add something to the reference, for example the day.",
        code: "PAYMENT_REFERENCE_TAKEN",
      };
    }
    if (data.apply_cash_discount) return claimDiscount(invoice, data);
    const { amount } = data;
    const { open, reduced } = toPay(invoice, data.payment_date);
    const takesOffer = data.apply_cash_discount === undefined && round2(amount) === reduced;
    return { amount, discount: takesOffer ? round2(open - reduced) : 0 };
  });
}

/**
 * Records a payment a gateway confirmed. `agreedDiscount` is what the checkout
 * took off for paying early: it was agreed when the customer started to pay,
 * so it counts however long the confirmation takes, but never for more than is
 * open besides the payment. Only for what a gateway has verified: no request
 * may bring a discount in here. `begunAt` is when the customer began to pay, in
 * seconds, for a message that can come late, as a bank debit's always does: a
 * payment entered by hand since then may be the same money, and booking it as
 * well would make credit that nobody has.
 */
export function recordGatewayPayment(
  invoiceId: string,
  data: PaymentInput,
  agreedDiscount = 0,
  begunAt?: number,
): RecordPaymentResult {
  const { amount } = data;
  return bookPayment(invoiceId, data, (invoice) => {
    const open = openAmount(invoice);
    if (begunAt !== undefined && amount > open && enteredSince(invoiceId, begunAt)) {
      return "Not booked: a payment entered here since the customer paid may be the same money";
    }
    return { amount, discount: Math.max(0, Math.min(agreedDiscount, round2(open - amount))) };
  });
}

/** Whether the invoice has a payment with this reference. It can have each only once. */
export function hasReference(invoiceId: string, reference: string): boolean {
  return !!getDb()
    .query("SELECT 1 FROM payments WHERE invoice_id = ? AND reference = ? LIMIT 1")
    .get(invoiceId, reference);
}

/**
 * Whether somebody entered a payment after `time` (in seconds), so that a late
 * message of the gateway may be about the same money. Stripe's own payments
 * don't count: each of them is money of its own.
 */
export function enteredSince(invoiceId: string, time: number): boolean {
  return !!getDb()
    .query(
      `SELECT 1 FROM payments WHERE invoice_id = ? AND created_at > datetime(?, 'unixepoch')
       AND COALESCE(reference, '') NOT GLOB 'pi_*' AND COALESCE(reference, '') NOT GLOB 'cs_*' LIMIT 1`,
    )
    .get(invoiceId, time);
}

/** The early-payment discount for a payment that has to take it, or why it can't. */
function claimDiscount(invoice: PayableInvoice, data: PaymentInput): Booking | string {
  const config: CashDiscountConfig = {
    type: invoice.cash_discount_type,
    value: invoice.cash_discount_value,
    days: invoice.cash_discount_days,
  };
  if (!hasCashDiscount(config)) return "This invoice has no early-payment discount";
  // An invoice that told its customer what to pay goes by that. For any other,
  // the discount is on what is open.
  const offered = discountOffer(invoice);
  const inTime = offered
    ? data.payment_date <= offered.until
    : isWithinCashDiscountWindow(invoice.issue_date, data.payment_date, config.days || 0);
  if (!inTime) return "Early-payment discount window has passed";
  if (invoice.status === "paid") return "Invoice is already paid";
  const balance = openAmount(invoice);
  const discount = offered
    ? round2(balance - offered.to_pay)
    : cashDiscountOn(balance, { type: config.type!, value: config.value!, days: config.days! });
  const amount = round2(balance - discount);
  if (Math.abs(round2(data.amount) - amount) > 0.01) {
    return "Payment amount must equal the discounted balance";
  }
  return { amount, discount };
}

/** Books a payment with the early-payment discount that goes with it, both or neither. */
function bookPayment(
  invoiceId: string,
  data: PaymentInput,
  bookingFor: (invoice: PayableInvoice) => Booking | PaymentRefusal | string,
): RecordPaymentResult {
  const db = getDb();

  const invoice = db
    .query("SELECT * FROM invoices WHERE id = ? AND deleted_at IS NULL")
    .get(invoiceId) as PayableInvoice | null;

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
  if (data.method === "cash" && !data.imported) refuseCash(getAllSettings());

  const booking = bookingFor(invoice);
  if (typeof booking === "string") return { success: false, error: booking };
  if ("error" in booking) return booking;
  const { amount, discount } = booking;

  const id = crypto.randomBytes(16).toString("hex");
  // Together, so that a payment refused for a reference it already has takes
  // no discount either.
  const settled = db.transaction(() => {
    if (discount > 0) {
      db.run(
        "UPDATE invoices SET cash_discount_applied = cash_discount_applied + ?, updated_at = datetime('now') WHERE id = ?",
        [discount, invoiceId],
      );
    }
    db.run(
      `INSERT INTO payments (id, invoice_id, amount, payment_date, method, reference, notes,
         cash_discount, payment_group_id, surcharge_amount, surcharge_cards)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        invoiceId,
        amount,
        data.payment_date,
        data.method || "bank_transfer",
        data.reference || null,
        data.notes || null,
        discount,
        data.payment_group_id ?? null,
        data.surcharge_amount ?? 0,
        data.surcharge_cards ?? null,
      ],
    );
    return recalculateInvoicePayments(invoiceId);
  })();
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
    (hasReference(invoiceId, reference) ||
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

/** A payment with a card fee as its customer sees it: what was paid, the fee and both together. */
export interface CardFeePaid {
  amount: number;
  fee: number;
  total: number;
  cards: CardFeeCards;
}

/** The card payments of an invoice that had a fee on top, latest first. */
export function listCardFeesPaid(invoiceId: string): CardFeePaid[] {
  return listPayments(invoiceId)
    .filter((p) => p.surcharge_amount > 0)
    .map(({ amount, surcharge_amount: fee, surcharge_cards }) => ({
      amount,
      fee,
      total: round2(amount + fee),
      cards: surcharge_cards ?? "credit",
    }));
}

/** The payments of an invoice, each with the other invoices it covered. */
export function listPaymentsWithGroup(invoiceId: string): PaymentWithGroup[] {
  const others = getDb().query(
    `SELECT i.id, i.invoice_number, p.amount
     FROM payments p JOIN invoices i ON i.id = p.invoice_id
     WHERE p.payment_group_id = ? AND p.id <> ?
     ORDER BY i.issue_date, i.invoice_number`,
  );
  return listPayments(invoiceId).map((p) => {
    if (!p.payment_group_id) return { ...p, group_total: null, group_invoices: [] };
    const group_invoices = others.all(
      p.payment_group_id,
      p.id,
    ) as PaymentWithGroup["group_invoices"];
    const group_total = round2(group_invoices.reduce((sum, m) => sum + m.amount, p.amount));
    return { ...p, group_total, group_invoices };
  });
}

const PAYABLE_STATUSES = ["sent", "partially_paid", "overdue"];

/** An invoice of a customer that can take a payment, with what it still owes. */
export interface OpenInvoice {
  id: string;
  invoice_number: string;
  issue_date: string;
  due_date: string | null;
  status: string;
  currency: string;
  total: number;
  balance: number;
  /** What settles it with the early-payment discount it offers, and the last day of that. */
  reduced: number | null;
  reduced_until: string | null;
}

/** A customer's invoices that can take a payment, oldest first, with what each still owes. */
export function listPayableInvoices(customerId: string, currency?: string): OpenInvoice[] {
  const rows = getDb()
    .query(
      `SELECT i.* FROM invoices i
       WHERE i.customer_id = ? AND i.deleted_at IS NULL AND (i.type = 'invoice' OR i.type IS NULL)
         AND i.status IN (${PAYABLE_STATUSES.map((status) => `'${status}'`).join(", ")})
         AND (? IS NULL OR i.currency = ?) AND ${OPEN_AMOUNT} > 0
       ORDER BY i.issue_date, i.invoice_number`,
    )
    .all(customerId, currency ?? null, currency ?? null) as Invoice[];
  return rows.map((row) => {
    const { id, invoice_number, issue_date, due_date, status, currency, total } = row;
    const invoice = { id, invoice_number, issue_date, due_date, status, currency, total };
    const balance = openAmount(row);
    // Also once its last day is over: the payment may have come in before.
    const offer = discountOffer(row);
    const reduces = offer && offer.to_pay > 0 && offer.to_pay < balance;
    return {
      ...invoice,
      balance,
      reduced: reduces ? offer.to_pay : null,
      reduced_until: reduces ? offer.until : null,
    };
  });
}

export interface GroupPaymentInput {
  payment_date: string;
  method?: string;
  reference?: string;
  notes?: string;
  allocations: { invoice_id: string; amount: number }[];
}

export type RecordGroupPaymentResult =
  | {
      success: true;
      data: { payment_group_id: string | null; payments: Payment[]; settled: string[] };
    }
  | PaymentRefusal;

/**
 * One payment that covers several invoices of one customer: a row per invoice,
 * sharing a group id, so each invoice's status and totals work as before. A
 * share of exactly the reduced amount an invoice offers, in time, takes the
 * early-payment discount, as a payment of its own does.
 * Everything is checked first and saved together, or nothing is.
 */
export function recordGroupPayment(
  data: GroupPaymentInput,
  by: PaidBy = {},
): RecordGroupPaymentResult {
  const db = getDb();
  const lines = data.allocations;
  if (lines.length < 1) {
    return { success: false, error: "Choose at least one invoice" };
  }
  if (new Set(lines.map((l) => l.invoice_id)).size !== lines.length) {
    return { success: false, error: "An invoice can only be listed once" };
  }

  const rows = new Map<string, Invoice>();
  for (const line of lines) {
    const row = db
      .query("SELECT * FROM invoices WHERE id = ? AND deleted_at IS NULL")
      .get(line.invoice_id) as Invoice | null;
    if (!row) return { success: false, error: "Invoice not found" };
    rows.set(row.id, row);
  }
  if (new Set([...rows.values()].map((r) => r.customer_id)).size !== 1) {
    return { success: false, error: "All invoices must belong to the same customer" };
  }
  if (new Set([...rows.values()].map((r) => r.currency)).size !== 1) {
    return { success: false, error: "All invoices must be in the same currency" };
  }
  for (const line of lines) {
    const row = rows.get(line.invoice_id)!;
    if ((row.type ?? "invoice") !== "invoice") {
      return { success: false, error: `${row.invoice_number} is not an invoice` };
    }
    if (!PAYABLE_STATUSES.includes(row.status)) {
      return {
        success: false,
        error: `${row.invoice_number} cannot take a payment: only unpaid or partly paid invoices can`,
      };
    }
    const amount = round2(line.amount);
    if (!(amount > 0)) {
      return { success: false, error: `The amount for ${row.invoice_number} must be above 0` };
    }
    const balance = openAmount(row);
    if (amount > balance) {
      return {
        success: false,
        error: `The amount for ${row.invoice_number} is more than its balance of ${balance.toFixed(2)}`,
      };
    }
  }

  // A payment for a single invoice is an ordinary payment: no group.
  const groupId = lines.length > 1 ? crypto.randomBytes(16).toString("hex") : null;
  const { payment_date, method, reference, notes } = data;
  const payments: Payment[] = [];
  const settled: string[] = [];
  let refused: PaymentRefusal = { success: false, error: "" };
  try {
    db.transaction(() => {
      for (const { invoice_id, amount } of lines) {
        const made = recordPayment(invoice_id, {
          amount: round2(amount),
          payment_date,
          method,
          reference,
          notes,
          payment_group_id: groupId,
        });
        if (!made.success) {
          const { invoice_number } = rows.get(invoice_id)!;
          refused = {
            ...made,
            error: `${invoice_number}: ${made.error}`,
            data: { invoice_number },
          };
          throw new Error(refused.error);
        }
        payments.push(made.data);
        if (made.settled) settled.push(invoice_id);
      }
    })();
  } catch (err) {
    if (refused.error) return refused;
    throw err;
  }

  for (const payment of payments) {
    logPayment("payment_recorded", rows.get(payment.invoice_id)!, payment, lines.length, by);
  }
  return { success: true, data: { payment_group_id: groupId, payments, settled } };
}

/** Says in the activity log that a payment was entered or deleted. */
export function logPayment(
  action: "payment_recorded" | "payment_deleted",
  invoice: Pick<Invoice, "invoice_number" | "currency">,
  payment: Payment,
  /** How many invoices the payment is for. */
  covers: number,
  by: PaidBy,
): void {
  logActivity({
    user_id: by.id,
    user_name: by.name,
    action,
    resource_type: "invoice",
    resource_id: payment.invoice_id,
    metadata: {
      invoice_number: invoice.invoice_number,
      amount: payment.amount,
      currency: invoice.currency,
      method: payment.method,
      reference: payment.reference,
      ...(payment.payment_group_id && {
        payment_group_id: payment.payment_group_id,
        covers_invoices: covers,
      }),
    },
  });
}

/**
 * Deletes a payment. One that covered several invoices goes from all of them
 * at once: there is nowhere for the money of the other rows to go, so removing
 * a single share would leave the books out of balance. An invoice in the trash
 * doesn't change, so while one of them is there the payment stays.
 */
export function deletePayment(
  invoiceId: string,
  paymentId: string,
): { success: true; invoiceId: string; deleted: Payment[] } | { success: false; error: string } {
  const db = getDb();
  const payment = db
    .query("SELECT * FROM payments WHERE id = ? AND invoice_id = ?")
    .get(paymentId, invoiceId) as Payment | null;
  if (!payment) return { success: false, error: "Payment not found" };

  const deleted = payment.payment_group_id
    ? (db
        .query("SELECT * FROM payments WHERE payment_group_id = ? ORDER BY rowid")
        .all(payment.payment_group_id) as Payment[])
    : [payment];
  const trashed = db
    .query(
      `SELECT i.invoice_number FROM payments p JOIN invoices i ON i.id = p.invoice_id
       WHERE p.payment_group_id = ? AND i.deleted_at IS NOT NULL LIMIT 1`,
    )
    .get(payment.payment_group_id) as { invoice_number: string } | null;
  if (trashed) {
    throw new HttpError(
      409,
      `This payment also covers ${trashed.invoice_number}, which is in the trash. Restore it first.`,
      undefined,
      "PAYMENT_IN_TRASH",
      trashed,
    );
  }
  db.transaction(() => deleted.forEach(removePayment))();
  return { success: true, invoiceId: payment.invoice_id, deleted };
}

/** Takes one payment off its invoice, with the early-payment discount it took. */
function removePayment(payment: Payment): void {
  const db = getDb();
  db.run("DELETE FROM payments WHERE id = ?", [payment.id]);
  // The early-payment discount goes with the payment that took it; a fresh one
  // can re-claim it if still inside the window. A small difference written off
  // goes with every payment, since more than that is open now.
  if (payment.cash_discount > 0) {
    db.run(
      `UPDATE invoices
       SET cash_discount_applied = MAX(0, ROUND(cash_discount_applied - ?, 2)) WHERE id = ?`,
      [payment.cash_discount, payment.invoice_id],
    );
  }
  recalculateInvoicePayments(payment.invoice_id);
  // A credit note can have payments from before refunds were kept. Without
  // them it is open again, and nothing went back.
  db.run(
    `UPDATE invoices SET refunded_amount = 0, refunded_on = NULL, refund_method = NULL
     WHERE id = ? AND type = 'credit_note' AND status = 'sent'`,
    [payment.invoice_id],
  );
}
