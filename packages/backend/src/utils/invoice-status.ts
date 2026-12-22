import type { Invoice, InvoiceStatus } from "../types/invoice";
import { todayIso } from "./date";

/** The status of a sent invoice with something open on it. */
export function openStatus(invoice: Pick<Invoice, "due_date" | "amount_paid">): InvoiceStatus {
  if (invoice.due_date && invoice.due_date < todayIso()) return "overdue";
  return invoice.amount_paid > 0 ? "partially_paid" : "sent";
}

/**
 * The status the customer may see. Whatever reaches them goes through here:
 * they still owe an invoice that was written off, and are not told that it was.
 */
export function statusForCustomer(
  invoice: Pick<Invoice, "status" | "due_date" | "amount_paid">,
): InvoiceStatus {
  return invoice.status === "written_off" ? openStatus(invoice) : invoice.status;
}
