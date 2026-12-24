import { getDb } from "../database/connection";
import { inBackground } from "../utils/background";
import { invoicesPaid, type PaidBy } from "./invoice-paid";
import { dispatchEvent } from "./outgoing-webhooks.service";
import type { Payment } from "./payment.service";
import { confirmsByItself, sendPaymentConfirmations } from "./payment-confirmation.service";

export { BY_CLIENT, BY_SYSTEM, type PaidBy } from "./invoice-paid";

/** What recording a payment did to its invoice. */
export interface PaymentMade {
  invoiceId: string;
  /** Null for an invoice marked as paid with nothing left open. */
  payment: Payment | null;
  /** Whether the invoice was open before and is paid now. */
  settled: boolean;
}

export interface FollowUpOptions {
  /** Whether to email the customers a confirmation. Left out, the setting decides. */
  confirm?: boolean;
  /** Request origin when there is one, for the link in the email. */
  origin?: string;
}

/**
 * What follows a payment, however it came in: the `payment.received` webhook
 * hears about it, the bell and the `invoice.paid` webhook about an invoice it
 * settled, and the customer can get an email about each payment. Every path
 * that takes a payment calls this after recording it. `recordPayment` does
 * not, so that imports and demo data stay silent.
 *
 * Webhooks and emails go out in the background: a bank statement or a bulk
 * action can settle hundreds of invoices. Neither waits for the other.
 */
export function paymentMade(
  made: PaymentMade | PaymentMade[],
  by: PaidBy,
  { confirm, origin }: FollowUpOptions = {},
): void {
  const all = [made].flat();
  const confirmed = all
    .map((m) => m.payment)
    .filter((payment) => payment !== null)
    .filter((payment) => confirm ?? confirmsByItself(payment));
  if (confirmed.length) {
    const ids = confirmed.map((payment) => payment.id);
    inBackground(() => sendPaymentConfirmations(ids, { asked: confirm, origin }));
  }
  paymentsReceived(all.map((m) => m.payment).filter((payment) => payment !== null));
  invoicesPaid(
    all.filter((m) => m.settled).map((m) => m.invoiceId),
    by,
  );
}

/** Tells the `payment.received` webhook about money that came in, which customer credit used up is not. */
function paymentsReceived(payments: Payment[]): void {
  const received = payments.filter((payment) => payment.method !== "credit");
  if (!received.length) return;
  const invoiceOf = getDb().query(
    `SELECT i.invoice_number, i.currency, c.name AS customer_name
     FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id WHERE i.id = ?`,
  );
  inBackground(() =>
    Promise.all(
      received.map((payment) =>
        dispatchEvent("payment.received", {
          payment_id: payment.id,
          invoice_id: payment.invoice_id,
          amount: payment.amount,
          surcharge_amount: payment.surcharge_amount,
          method: payment.method,
          payment_date: payment.payment_date,
          payment_group_id: payment.payment_group_id,
          ...(invoiceOf.get(payment.invoice_id) as object | null),
        }),
      ),
    ),
  );
}
