import { getDb } from "../database/connection";
import type { InvoiceWithItems } from "../types/invoice";
import { todayIso } from "../utils/date";
import { HttpError } from "../utils/http-error";
import { logActivity } from "./activity.service";
import { getInvoice } from "./invoice.service";
import type { PaidBy } from "./invoice-paid";
import { restartLateFeeGrace } from "./late-fee.service";
import { NO_DISPUTE } from "./payment.service";

// The mark on an invoice the customer contests. It is no status: the invoice
// stays owed and counts everywhere as before, but nothing goes out about it on
// its own (reminders, late fees, automatic charges and statements).

function invoiceInDispute(id: string): InvoiceWithItems {
  const invoice = getInvoice(id);
  if (!invoice || invoice.deleted_at) throw new HttpError(404, "Invoice not found");
  return invoice;
}

/** Marks an invoice as disputed. On one that already is, it changes the note. */
export function disputeInvoice(id: string, note: string | null, by: PaidBy): InvoiceWithItems {
  const invoice = invoiceInDispute(id);
  if (invoice.type === "credit_note") {
    throw new HttpError(400, "A credit note cannot be marked as disputed");
  }
  if (!["sent", "partially_paid", "overdue"].includes(invoice.status)) {
    throw new HttpError(
      400,
      "Only sent, partially paid or overdue invoices can be marked as disputed",
    );
  }
  if (invoice.open_amount <= 0) throw new HttpError(400, "Nothing is open on this invoice");
  getDb().run(
    `UPDATE invoices SET disputed_at = COALESCE(disputed_at, ?), dispute_note = ?,
       updated_at = datetime('now') WHERE id = ?`,
    [todayIso(), note?.trim() || null, id],
  );
  logDispute(invoice.disputed_at ? "dispute_note_changed" : "disputed", invoice, by);
  return getInvoice(id)!;
}

/** Takes the mark off. Late fees wait for another grace period. */
export function endDispute(id: string, by: PaidBy): InvoiceWithItems {
  const invoice = invoiceInDispute(id);
  if (!invoice.disputed_at) throw new HttpError(400, "This invoice is not marked as disputed");
  getDb().run(`UPDATE invoices SET ${NO_DISPUTE}, updated_at = datetime('now') WHERE id = ?`, [id]);
  restartLateFeeGrace(id);
  logDispute("dispute_removed", invoice, by);
  return getInvoice(id)!;
}

function logDispute(
  action: "disputed" | "dispute_note_changed" | "dispute_removed",
  invoice: InvoiceWithItems,
  by: PaidBy,
): void {
  logActivity({
    user_id: by.id,
    user_name: by.name,
    action,
    resource_type: "invoice",
    resource_id: invoice.id,
    metadata: { invoice_number: invoice.invoice_number },
  });
}
