import { inBackground } from "../utils/background";
import { invoicesPaid, type PaidBy } from "./invoice-paid";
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
  invoicesPaid(
    all.filter((m) => m.settled).map((m) => m.invoiceId),
    by,
  );
}
