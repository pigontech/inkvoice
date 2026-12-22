import { getDb } from "../database/connection";
import { inBackground } from "../utils/background";
import { logActivity } from "./activity.service";
import { dispatchEvent } from "./outgoing-webhooks.service";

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
 * Tells the bell and the `invoice.paid` webhook about invoices that were open
 * before and are paid now. The webhooks go out in the background, one after
 * the other.
 */
export function invoicesPaid(invoiceIds: string[], by: PaidBy): void {
  const paid = invoiceIds.map(paidInvoice).filter((invoice) => invoice !== null);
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
