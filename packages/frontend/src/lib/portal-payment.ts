// Extension point: an overlay can provide an online-payment flow for the
// client portal ("Pay now" on an invoice). The portal page shows the pay
// button only when both the server reports payments as available and a
// handler is registered.

/** The discount an invoice offers its customer for paying early, as the server sends it. */
export interface DiscountOffer {
  /** The last day it counts. */
  until: string;
  full_amount: number;
  reduced_amount: number;
  /** What settles the invoice with it now. */
  to_pay: number;
  running: boolean;
}

export interface PortalPayRequest {
  invoice_id: string;
  amount: number;
  currency: string;
  description: string;
}

/** What the customer still owes on an invoice, or null when it is settled, voided or a credit note. */
export function portalBalance(invoice: {
  status: string;
  total: number;
  open_amount: number;
}): number | null {
  const open = ["sent", "overdue", "partially_paid"].includes(invoice.status);
  return open && invoice.total > 0 ? invoice.open_amount : null;
}

/** Returns the checkout redirect URL, or null when no session could be created. */
export type PortalPayHandler = (req: PortalPayRequest) => Promise<{ url: string } | null>;

let handler: PortalPayHandler | null = null;

export function setPortalPayHandler(fn: PortalPayHandler | null): void {
  handler = fn;
}

export function getPortalPayHandler(): PortalPayHandler | null {
  return handler;
}

const PAY_PROBLEMS: Record<string, string> = {
  NOTHING_DUE: "public.nothing_due",
  PAYMENT_PROCESSING: "public.payment_processing",
  PAYMENT_UNAVAILABLE: "public.payment_unavailable",
};

/** The text that says why an online payment could not start, by the server's code. */
export function payProblem(code?: string): string {
  return PAY_PROBLEMS[code ?? ""] ?? "public.payment_failed";
}
