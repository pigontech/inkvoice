import type Stripe from "stripe";
import { getDb } from "../database/connection";
import type { Invoice } from "../types/invoice";
import { outstandingBalance, round2 } from "../utils/currency";
import { BY_SYSTEM } from "./invoice-paid";
import { openAmount } from "./open-amount";
import {
  enteredSince,
  hasReference,
  logPayment,
  logUnrecordedGatewayPayment,
  type Payment,
  recordGatewayPayment,
} from "./payment.service";
import {
  clearPaymentProcessing,
  getProcessingByReference,
  type ProcessingPayment,
} from "./payment-processing.service";
import {
  agreedDiscount,
  enteredFrom,
  fromStripeAmount,
  paymentMethodFor,
  stripeDay,
} from "./stripe.service";

// Payments on Stripe's page that Inkvoice never heard of: up to 0.7.1 no message
// from Stripe was accepted, and an endpoint that is off sends none. This asks
// Stripe what was paid. It works on the database of getDb(), with any account.

/** Why a payment is left for the business to look at. */
export type LeftAlone =
  | "in_trash"
  /** The invoice is a draft, voided or complete. */
  | "closed"
  /** All or a part of it went back to the customer. */
  | "refunded"
  | "currency"
  | "nothing_open"
  | "less_open";

export interface MissedPayment {
  /** The PaymentIntent, or the session when it has none: what the webhook would have saved. */
  reference: string;
  invoice: Pick<Invoice, "id" | "invoice_number" | "currency" | "status">;
  /** When the money was taken, in seconds, and the day of that. */
  paid_at: number;
  day: string;
  amount: number;
  currency: string;
  method: string;
  /** The early-payment discount that was agreed on Stripe's page. */
  discount: number;
  /** What is open on the invoice before this payment, and what would be left of it. */
  open: number;
  rest: number;
  /** Whether that rest is a late fee. */
  rest_is_late_fee: boolean;
  /** Null when it can be recorded. */
  left_alone: LeftAlone | null;
  /** Whether somebody entered a payment since then, which may be the same money. */
  entered_by_hand: boolean;
}

/** A bank debit that has been processing here for too long. */
export interface HangingDebit {
  debit: ProcessingPayment;
  invoice_number: string;
  /** What Stripe says; "unknown" when it could not be asked. */
  state: "failed" | "processing" | "unknown";
}

export interface MissedPayments {
  payments: MissedPayment[];
  debits: HangingDebit[];
  /** How many of the payments came with a card or bank account to save. */
  wanted_to_save: number;
}

/** A debit takes about five business days. */
const DAYS_TO_SETTLE = 7;

type Paid = Pick<MissedPayment, "reference" | "paid_at" | "amount" | "currency" | "method"> & {
  invoice_id: string;
  discount: number;
  refunded: boolean;
};

/** What Stripe took and Inkvoice has no payment for, oldest first. Changes nothing. */
export async function findMissedPayments(stripe: Stripe): Promise<MissedPayments> {
  const paid = new Map<string, Paid>();
  let wantedToSave = 0;
  for await (const session of paidSessions(stripe)) {
    const payment = fromSession(session);
    if (!payment || isRecorded(session)) continue;
    paid.set(payment.reference, payment);
    if (session.metadata?.save_card === "1") wantedToSave++;
  }

  const debits: HangingDebit[] = [];
  for (const debit of hangingDebits()) {
    if (paid.has(debit.reference)) continue;
    const invoice = invoiceOf(debit.invoice_id);
    if (!invoice) continue;
    const intent = await stripe.paymentIntents
      .retrieve(debit.reference, { expand: ["latest_charge"] })
      .catch(() => null);
    if (intent?.status === "succeeded") paid.set(debit.reference, fromIntent(intent, debit));
    else debits.push({ debit, invoice_number: invoice.invoice_number, state: stateOf(intent) });
  }

  // Two payments can be for one invoice, and then the second finds less open.
  const taken = new Map<string, number>();
  const payments = [...paid.values()]
    .sort((a, b) => a.paid_at - b.paid_at)
    .map((payment) => {
      const found = lookAt(payment, taken.get(payment.invoice_id) ?? 0);
      if (!found.left_alone) {
        taken.set(
          payment.invoice_id,
          (taken.get(payment.invoice_id) ?? 0) + found.open - found.rest,
        );
      }
      return found;
    });
  return { payments, debits, wanted_to_save: wantedToSave };
}

/**
 * Books a payment that was found, with its own day. Nobody is told: no email,
 * no webhook, only the activity log. Null for one that is left alone. A debit
 * that hung on its invoice is over either way, as after Stripe's own message.
 */
export function recordMissedPayment(found: MissedPayment): Payment | null {
  const { reference, invoice, amount } = found;
  const hung = getProcessingByReference(reference);
  if (found.left_alone) {
    if (hung) {
      endDebit(hung, "succeeded");
      const error = `Left alone by the command for missed payments: ${found.left_alone}`;
      logUnrecordedGatewayPayment({
        invoiceId: invoice.id,
        gateway: "Stripe",
        amount,
        reference,
        error,
      });
    }
    return null;
  }
  // Its message can have come since the search.
  if (hasReference(invoice.id, reference)) return null;
  const made = recordGatewayPayment(
    invoice.id,
    {
      amount,
      payment_date: found.day,
      method: found.method,
      reference,
      notes: "Paid via Stripe",
    },
    found.discount,
    enteredFrom(found.paid_at),
  );
  if (!made.success) return null;
  if (hung) endDebit(hung, "succeeded");
  logPayment("payment_recorded", invoice, made.data, 1, BY_SYSTEM);
  return made.data;
}

/** Takes a debit that failed off its invoice, so that the customer can pay again. Nobody is told. */
export function clearFailedDebit({ debit }: HangingDebit): void {
  endDebit(debit, "hard_failed");
}

function endDebit(debit: ProcessingPayment, status: "succeeded" | "hard_failed"): void {
  clearPaymentProcessing(debit.reference);
  // One that auto-bill started is not tried again.
  getDb().run(
    `UPDATE auto_bill_attempts SET status = ?, settled_at = datetime('now'), next_retry_at = NULL
     WHERE invoice_id = ? AND gateway_reference = ? AND status = 'processing'`,
    [status, debit.invoice_id, debit.reference],
  );
}

/** The paid sessions since the first invoice, with the charge that took the money. */
async function* paidSessions(stripe: Stripe): AsyncGenerator<Stripe.Checkout.Session> {
  const { first } = getDb()
    .query("SELECT MIN(MIN(date(issue_date)), MIN(date(created_at))) AS first FROM invoices")
    .get() as { first: string | null };
  if (!first) return;
  const sessions = stripe.checkout.sessions.list({
    created: { gte: Math.floor(Date.parse(first) / 1000) },
    status: "complete",
    limit: 100,
    expand: ["data.payment_intent.latest_charge"],
  });
  for await (const session of sessions) {
    // A bank debit completes its session days before it is paid.
    if (session.payment_status === "paid") yield session;
  }
}

function hangingDebits(): ProcessingPayment[] {
  return getDb()
    .query(
      `SELECT * FROM processing_payments
       WHERE gateway = 'stripe' AND created_at < datetime('now', ?) ORDER BY created_at`,
    )
    .all(`-${DAYS_TO_SETTLE} days`) as ProcessingPayment[];
}

const idOf = (object: string | { id: string } | null | undefined) =>
  typeof object === "string" ? object : object?.id;
const chargeOf = (intent: Stripe.PaymentIntent | string | null) => {
  const charge = typeof intent === "object" ? intent?.latest_charge : null;
  return typeof charge === "object" ? charge : null;
};

function isRecorded(session: Stripe.Checkout.Session): boolean {
  return !!getDb()
    .query("SELECT 1 FROM payments WHERE reference IN (?, ?) LIMIT 1")
    .get(idOf(session.payment_intent) ?? null, session.id);
}

/** Null for a session of something else, or of an invoice that is not here. */
function fromSession(session: Stripe.Checkout.Session): Paid | null {
  const invoice = invoiceOf(session.metadata?.invoice_id ?? "");
  if (!invoice) return null;
  const charge = chargeOf(session.payment_intent);
  const currency = (session.currency ?? invoice.currency).toUpperCase();
  return {
    reference: idOf(session.payment_intent) ?? session.id,
    invoice_id: invoice.id,
    paid_at: charge?.created ?? session.created,
    amount: fromStripeAmount(session.amount_total ?? 0, currency),
    currency,
    method: paymentMethodFor(charge?.payment_method_details?.type),
    discount: agreedDiscount(session.metadata),
    refunded: !!charge?.amount_refunded,
  };
}

function fromIntent(intent: Stripe.PaymentIntent, debit: ProcessingPayment): Paid {
  const charge = chargeOf(intent);
  return {
    reference: intent.id,
    invoice_id: debit.invoice_id,
    paid_at: charge?.created ?? intent.created,
    amount: fromStripeAmount(intent.amount_received, intent.currency),
    currency: intent.currency.toUpperCase(),
    method: paymentMethodFor(debit.method_type),
    discount: agreedDiscount(intent.metadata),
    refunded: !!charge?.amount_refunded,
  };
}

function stateOf(intent: Stripe.PaymentIntent | null): HangingDebit["state"] {
  if (!intent) return "unknown";
  const failed = intent.status === "requires_payment_method" || intent.status === "canceled";
  return failed ? "failed" : "processing";
}

function invoiceOf(id: string): Invoice | null {
  return getDb().query("SELECT * FROM invoices WHERE id = ?").get(id) as Invoice | null;
}

/** Whether a payment fits its invoice, of which `taken` is used up by others in the list. */
function lookAt(payment: Paid, taken: number): MissedPayment {
  const { invoice_id, refunded, discount: agreed, ...paid } = payment;
  const { id, invoice_number, currency, status, deleted_at, ...invoice } = invoiceOf(invoice_id)!;
  const open = round2(openAmount({ ...invoice, id, currency }) - taken);
  const left = Math.max(0, round2(open - paid.amount));
  const discount = Math.min(agreed, left);
  const rest = round2(outstandingBalance(left, discount, currency));

  const leftAlone = (): LeftAlone | null => {
    if (deleted_at) return "in_trash";
    if (["draft", "voided", "complete"].includes(status)) return "closed";
    if (refunded) return "refunded";
    if (paid.currency !== currency.toUpperCase()) return "currency";
    if (open === 0) return "nothing_open";
    // More than is open, by more than Stripe rounds in a currency without decimals.
    return outstandingBalance(paid.amount, open, currency) > 0 ? "less_open" : null;
  };
  return {
    ...paid,
    invoice: { id, invoice_number, currency, status },
    day: stripeDay(paid.paid_at),
    discount,
    open,
    rest,
    rest_is_late_fee: rest > 0 && rest <= lateFees(id),
    left_alone: leftAlone(),
    entered_by_hand: enteredSince(id, enteredFrom(paid.paid_at)),
  };
}

function lateFees(invoiceId: string): number {
  const { fees } = getDb()
    .query(
      `SELECT COALESCE(SUM(line_total), 0) AS fees FROM invoice_items
       WHERE invoice_id = ? AND is_late_fee = 1`,
    )
    .get(invoiceId) as { fees: number };
  return round2(fees);
}
