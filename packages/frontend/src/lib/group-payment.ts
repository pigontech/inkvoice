import type { PayableInvoice } from "@/api/client";
import { round2 } from "@/lib/utils";

/** What settles an invoice on a day with the early-payment discount it offers; null without one. */
export function reducedOn(
  { reduced, reduced_until }: Pick<PayableInvoice, "reduced" | "reduced_until">,
  day: string,
): number | null {
  return reduced !== null && reduced_until !== null && day <= reduced_until ? reduced : null;
}

/**
 * Hands what was received on `day` to the ticked invoices, oldest first, each
 * up to what settles it. While an early-payment discount runs that is the
 * reduced amount; what is left after that tops the invoices up to what is open.
 */
export function shareOut(
  invoices: PayableInvoice[],
  selected: Set<string>,
  received: number,
  day: string,
): Record<string, number> {
  const ticked = invoices.filter((invoice) => selected.has(invoice.id));
  const shares: Record<string, number> = {};
  let left = round2(received);
  const give = (invoice: PayableInvoice, upTo: number) => {
    const share = shares[invoice.id] ?? 0;
    const more = Math.max(0, Math.min(left, round2(upTo - share)));
    shares[invoice.id] = round2(share + more);
    left = round2(left - more);
  };
  for (const invoice of ticked) give(invoice, reducedOn(invoice, day) ?? invoice.balance);
  for (const invoice of ticked) give(invoice, invoice.balance);
  return shares;
}
