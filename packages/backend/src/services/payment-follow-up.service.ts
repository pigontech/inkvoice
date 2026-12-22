import { getDb } from "../database/connection";
import { inBackground } from "../utils/background";
import { logActivity } from "./activity.service";
import { dispatchEvent } from "./outgoing-webhooks.service";

/** What recording a payment did to its invoice. */
export interface PaymentMade {
  invoiceId: string;
  /** Whether the invoice was open before and is paid now. */
  settled: boolean;
}

/** Who made it, as the activity log and the bell name them. */
export interface PaidBy {
  id?: string | null;
  name?: string | null;
}

/** The customer paid online. */
export const BY_CLIENT: PaidBy = { name: "Client" };
/** The app took the payment on its own. */
export const BY_SYSTEM: PaidBy = { name: "System" };

/**
 * What follows a payment, however it came in: the bell and the `invoice.paid`
 * webhook hear about an invoice it settled. Every path that takes a payment
 * calls this after recording it. `recordPayment` does not, so that imports and
 * demo data stay silent.
 *
 * Webhooks go out in the background, one after the other: a bank statement or
 * a bulk action can settle hundreds of invoices.
 */
export function paymentMade(made: PaymentMade | PaymentMade[], by: PaidBy): void {
  const paid = [made]
    .flat()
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
