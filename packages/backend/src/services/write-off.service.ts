import { getDb } from "../database/connection";
import type { Invoice, InvoiceWithItems, WriteOffKind } from "../types/invoice";
import { latestToday, todayIso } from "../utils/date";
import { HttpError } from "../utils/http-error";
import { openStatus } from "../utils/invoice-status";
import { logActivity } from "./activity.service";
import { getInvoice } from "./invoice.service";
import { invoicesPaid, type PaidBy } from "./invoice-paid";
import { NO_WRITE_OFF, recalculateInvoicePayments } from "./payment.service";

// Writing off what is open on an invoice. It is a mark in the books, not a
// waiver: a small difference settles the invoice, a bad debt is still owed, and
// the customer hears of neither.

export interface WriteOffInput {
  kind: WriteOffKind;
  /** ISO date; today when left out. */
  date?: string;
  note?: string | null;
}

function invoiceToWriteOff(id: string): InvoiceWithItems {
  const invoice = getInvoice(id);
  if (!invoice || invoice.deleted_at) throw new HttpError(404, "Invoice not found");
  if (invoice.type === "credit_note") {
    throw new HttpError(400, "A credit note cannot be written off");
  }
  return invoice;
}

/** Writes off all that is open on an invoice. The server works out the amount. */
export function writeOffInvoice(id: string, input: WriteOffInput, by: PaidBy): InvoiceWithItems {
  const invoice = invoiceToWriteOff(id);
  if (invoice.write_off) throw new HttpError(400, "This invoice is already written off");
  if (!["sent", "partially_paid", "overdue"].includes(invoice.status)) {
    throw new HttpError(400, "Only sent, partially paid or overdue invoices can be written off");
  }
  const amount = invoice.open_amount;
  if (amount <= 0) throw new HttpError(400, "Nothing is open on this invoice");
  if (input.kind === "small_difference" && !(invoice.amount_paid > 0)) {
    throw new HttpError(
      400,
      "Nothing was paid on this invoice, so what is open is not a small difference. Create a credit note if the customer no longer owes it.",
    );
  }
  const date = input.date || todayIso();
  if (date > latestToday()) throw new HttpError(400, "The write-off date is in the future");
  if (date < invoice.issue_date) {
    throw new HttpError(400, "The write-off date is before the invoice date");
  }

  getDb().run(
    `UPDATE invoices SET write_off_kind = ?, written_off_at = ?, written_off_amount = ?,
       write_off_note = ? WHERE id = ?`,
    [input.kind, date, amount, input.note?.trim() || null, id],
  );
  const settled = recalculateInvoicePayments(id);
  logWriteOff("written_off", invoice, { kind: input.kind, amount }, by);
  // The customer paid nothing just now, so they get no payment confirmation.
  if (settled) invoicesPaid([id], by);
  return getInvoice(id)!;
}

/**
 * Takes a write-off back. An invoice past its due date is overdue again at
 * once, so that it is not announced as overdue a second time.
 */
export function undoWriteOff(id: string, by: PaidBy): InvoiceWithItems {
  const invoice = invoiceToWriteOff(id);
  if (!invoice.write_off) throw new HttpError(400, "This invoice is not written off");
  if (invoice.status === "complete") {
    throw new HttpError(400, "The write-off on a complete invoice cannot be undone");
  }

  getDb().run(
    `UPDATE invoices SET status = ?, ${NO_WRITE_OFF}, updated_at = datetime('now') WHERE id = ?`,
    [openStatus(invoice), id],
  );
  const { kind, amount } = invoice.write_off;
  logWriteOff("write_off_undone", invoice, { kind, amount }, by);
  return getInvoice(id)!;
}

function logWriteOff(
  action: "written_off" | "write_off_undone",
  invoice: Pick<Invoice, "id" | "invoice_number" | "currency">,
  what: { kind: WriteOffKind; amount: number },
  by: PaidBy,
): void {
  logActivity({
    user_id: by.id,
    user_name: by.name,
    action,
    resource_type: "invoice",
    resource_id: invoice.id,
    metadata: { invoice_number: invoice.invoice_number, ...what, currency: invoice.currency },
  });
}
