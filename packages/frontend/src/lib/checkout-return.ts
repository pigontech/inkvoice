import { isAway } from "@/lib/read-again";

/** What the server found out about a payment on Stripe's page. */
export type CheckoutReturn =
  | "paid"
  /** A bank debit that takes days. */
  | "processing"
  /** Nothing was paid. */
  | "open"
  /** Stripe or the server did not answer. */
  | "unconfirmed"
  /** Not a payment of this invoice. */
  | "unknown";

/**
 * A customer is back from Stripe's page: has the server look the payment up and
 * record it. Waits 15 seconds at most, and never throws.
 */
export async function finishCheckout(token: string, sessionId: string): Promise<CheckoutReturn> {
  const asked = fetch(`/api/v1/public/invoices/${encodeURIComponent(token)}/checkout/finish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session_id: sessionId }),
  }).then(async (res) => {
    if (res.ok) return (await res.json()).data.state as CheckoutReturn;
    return res.status === 404 && !isAway(res) ? "unknown" : "unconfirmed";
  });
  const late = new Promise<CheckoutReturn>((resolve) =>
    setTimeout(() => resolve("unconfirmed"), 15_000),
  );
  return Promise.race([asked, late]).catch(() => "unconfirmed");
}
