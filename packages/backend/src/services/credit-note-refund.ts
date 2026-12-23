import { getDb } from "../database/connection";
import type { Invoice } from "../types/invoice";
import { outstandingBalance, round2 } from "../utils/currency";
import { latestToday, todayIso } from "../utils/date";
import { HttpError } from "../utils/http-error";
import { OVER_CREDITED, refuseOverCredit } from "./credit-note-limit";
import { freeCredit } from "./customer-account";
import { TOO_MUCH } from "./open-amount";

// A credit note lowers its invoice first. What the invoice did not need is
// credit of the customer, which is used on another invoice or paid back. Once
// it is paid back the credit note is marked as paid, and the amount and the day
// stay on it.

type CreditNote = Pick<
  Invoice,
  | "id"
  | "type"
  | "status"
  | "customer_id"
  | "issue_date"
  | "total"
  | "currency"
  | "exchange_rate"
  | "deleted_at"
>;

/** The first day a credit note can be paid back from now on: today, or its own date if that is later. */
const fromNowOn = (note: CreditNote) => {
  const today = todayIso();
  return note.issue_date > today ? note.issue_date : today;
};

/**
 * What marking a credit note as paid records as paid back, in its own currency:
 * its total, but not more than what its invoice has too much and its other
 * credit notes did not pay back, nor than the credit the customer can still
 * use at the end of a day. What the credit notes have beyond the total of the
 * invoice was never paid, so it does not go back. Zero for anything but an open
 * credit note.
 */
export function refundableAmount(note: CreditNote, day = fromNowOn(note)): number {
  if (
    note.type !== "credit_note" ||
    note.deleted_at ||
    !["sent", "partially_paid", "overdue"].includes(note.status)
  ) {
    return 0;
  }
  const invoice = getDb()
    .query(
      `SELECT ${TOO_MUCH} - ${OVER_CREDITED} - (
         SELECT COALESCE(SUM(cn.refunded_amount), 0) FROM invoices cn
         WHERE cn.reference_invoice_id = i.id AND cn.deleted_at IS NULL AND cn.status != 'voided'
       ) AS too_much
       FROM invoices i JOIN invoices n ON n.reference_invoice_id = i.id
       WHERE n.id = ? AND i.customer_id = n.customer_id AND i.deleted_at IS NULL
         AND i.status != 'voided'`,
    )
    .get(note.id) as { too_much: number } | null;
  const amount = Math.min(
    -note.total,
    invoice?.too_much ?? Number.POSITIVE_INFINITY,
    freeCredit(note.customer_id, day) / (note.exchange_rate || 1),
  );
  return round2(outstandingBalance(amount, 0, note.currency));
}

/**
 * What goes on a credit note that is marked as paid: how much went back, and
 * the day, which is today when none is given. No day when nothing went back.
 * Refused when nothing can go back because the other credit notes already cover
 * the invoice.
 */
export function refundFor(
  note: CreditNote,
  given?: string,
): { amount: number; day: string | null } {
  const day = given ?? fromNowOn(note);
  if (given && given > latestToday()) throw new HttpError(400, "The refund date is in the future");
  if (day < note.issue_date) {
    throw new HttpError(400, "The refund date is before the credit note's date");
  }
  const amount = refundableAmount(note);
  if (amount === 0) refuseOverCredit(note.id, "issued");
  if (refundableAmount(note, day) < amount) {
    throw new HttpError(
      400,
      "On that day the customer had less credit than what goes back now. Pick a later day.",
    );
  }
  return { amount, day: amount > 0 ? day : null };
}
