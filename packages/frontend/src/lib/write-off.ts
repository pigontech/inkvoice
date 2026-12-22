/** Why the business gave up on what is open on an invoice, as the server names it. */
export type WriteOffKind = "small_difference" | "bad_debt";

/** Up to this share of the total, a rest is more likely bank fees than a customer who won't pay. */
const SMALL_SHARE = 0.05;

/** Whether the rest can be a small difference: only where something was paid. */
export function canBeSmallDifference(invoice: { amount_paid?: number | null }): boolean {
  return (invoice.amount_paid ?? 0) > 0;
}

/** The kind the write-off dialog starts with. */
export function suggestedWriteOffKind(invoice: {
  total: number;
  amount_paid?: number | null;
  open_amount: number;
}): WriteOffKind {
  return canBeSmallDifference(invoice) && invoice.open_amount <= invoice.total * SMALL_SHARE
    ? "small_difference"
    : "bad_debt";
}
