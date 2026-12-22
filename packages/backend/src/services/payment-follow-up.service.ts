import { getDb } from "../database/connection";
import { inBackground } from "../utils/background";
import { logActivity } from "./activity.service";
import { dispatchEvent } from "./outgoing-webhooks.service";
import type { Payment } from "./payment.service";
import { confirmsByItself, sendPaymentConfirmations } from "./payment-confirmation.service";

/** What recording a payment did to its invoice. */
export interface PaymentMade {
  invoiceId: string;
  /** Null for an invoice marked as paid with nothing left open. */
  payment: Payment | null;
  /** Whether the invoice was open before and is paid now. */
  settled: boolean;
}

/** Who made it, as the activity log and the bell name them. */
export interface PaidBy {
  id?: string | null;
  name?: string | null;
}

export interface FollowUpOptions {
  /** Whether to email the customers a confirmation. Left out, the setting decides. */
  confirm?: boolean;
  /** Request origin when there is one, for the link in the email. */
  origin?: string;
}

/** The customer paid online. */
export const BY_CLIENT: PaidBy = { name: "Client" };
/** The app took the payment on its own. */
export const BY_SYSTEM: PaidBy = { name: "System" };

/**
 * What follows a payment, however it came in: the bell and the `invoice.paid`
 * webhook hear about an invoice it settled, and the customer can get an email
 * about each payment. Every path that takes a payment calls this after
 * recording it. `recordPayment` does not, so that imports and demo data stay
 * silent.
 *
 * Webhooks and emails go out in the background, one after the other: a bank
 * statement or a bulk action can settle hundreds of invoices. Neither waits
 * for the other.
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

  const paid = all
    .filter((m) => m.settled)
    .map((m) => paidInvoice(m.invoiceId))
    .filter((invoice) => invoice !== null);
  if (!paid.length) return;

  for (const invoice of paid) {
    logActivity({
      user_id: by.id,
      user_name: by.name,
      action: "paid",
      resource_type: "invoice",
      resource_id: invoice.invoice_id,
      metadata: { invoice_number: invoice.invoice_number },
    });
  }
  inBackground(async () => {
    for (const invoice of paid) await dispatchEvent("invoice.paid", { ...invoice });
  });
}

/** The invoice as the `invoice.paid` webhook sends it. */
function paidInvoice(invoiceId: string) {
  return getDb()
    .query(
      `SELECT i.id AS invoice_id, i.invoice_number, i.total, i.currency, c.name AS customer_name
       FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id WHERE i.id = ?`,
    )
    .get(invoiceId) as {
    invoice_id: string;
    invoice_number: string;
    total: number;
    currency: string;
    customer_name: string | null;
  } | null;
}
