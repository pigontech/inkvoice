// Provider-agnostic payment gateway abstraction.
//
// Each online payment provider (Stripe, PayPal, …) implements `PaymentGateway`.
// The public invoice flow creates a hosted checkout via `createCheckout` and
// confirms the payment server-side via `handleWebhook`, so the rest of the app
// never needs to know which provider processed a given invoice.

/** Everything a gateway needs to start a hosted checkout for one invoice. */
export interface CheckoutContext {
  invoiceId: string;
  shareToken: string;
  /** What to charge, in the invoice currency. */
  amount: number;
  /**
   * The early-payment discount this amount settles the invoice with. The
   * gateway sends it along and books it with the payment, whenever that is
   * confirmed (see recordGatewayPayment).
   */
  cashDiscount?: number;
  /** ISO 4217 currency code (e.g. "USD"). */
  currency: string;
  customerEmail: string | null;
  /** Where the provider sends the payer after a successful payment. Has a query already. */
  successUrl: string;
  /** Where the provider sends the payer if they cancel. */
  cancelUrl: string;
  /** Payer opted in to saving this card for future invoices. */
  save_card?: boolean;
  /** Inkvoice customer id, needed to attach a saved method on the way back. */
  customerId?: string | null;
  /** Mandate copy shown at capture, stored verbatim with the saved method. */
  consentText?: string | null;
}

/** A raw inbound webhook, normalised so gateways can verify it themselves. */
export interface WebhookRequest {
  /** Unparsed request body — required for signature verification. */
  rawBody: string;
  /** Lower-cased request headers. */
  headers: Record<string, string>;
}

export interface WebhookResult {
  /** The event was recognised and processed by this gateway. */
  handled: boolean;
  /** A payment was recorded against an invoice as a result. */
  recorded: boolean;
}

export interface PaymentGateway {
  /** Stable identifier, also the settings-key prefix (`{id}_enabled`). */
  readonly id: string;
  /** Human-readable name shown on the public invoice page. */
  readonly label: string;
  /** True when the provider's credentials are present in the environment. */
  isConfigured(): boolean;
  /** Start a hosted checkout and return the URL to redirect the payer to. */
  createCheckout(ctx: CheckoutContext): Promise<{ url: string }>;
  /** Verify and process an inbound webhook from this provider. */
  handleWebhook(req: WebhookRequest): Promise<WebhookResult>;
  /** True when this gateway can charge a stored method with nobody present. */
  readonly supportsAutoBill?: boolean;
  /** Charge a stored method. Only defined when supportsAutoBill is true. */
  chargeOffSession?(ctx: OffSessionContext): Promise<OffSessionResult>;
}

/** Everything a gateway needs to charge a stored method with nobody present. */
export interface OffSessionContext {
  invoiceId: string;
  /** What to charge, in the invoice currency. Always server-derived. */
  amount: number;
  /** The early-payment discount this amount settles the invoice with. */
  cashDiscount?: number;
  currency: string;
  gatewayCustomerId: string;
  gatewayMethodId: string;
  /** "card" (the default) or "sepa_debit". */
  methodType?: string;
  /** 1-based. Forms the idempotency key, so a retry is a distinct charge. */
  attemptNo: number;
}

export type OffSessionStatus =
  | "succeeded"
  /** Needs the customer present (SCA). Retrying off-session can never work. */
  | "requires_action"
  /** Transient. Worth retrying on a schedule. */
  | "soft_failed"
  /** Permanent for this card. Retrying only burns retries. */
  | "hard_failed"
  /**
   * Accepted but not settled: a bank debit takes days. The outcome arrives
   * later as a webhook, so this is neither a success nor a failure yet.
   */
  | "processing";

export interface OffSessionResult {
  status: OffSessionStatus;
  reference?: string;
  errorCode?: string;
  errorMessage?: string;
  /**
   * What the card was actually charged, in the invoice currency. It can differ
   * from the requested amount when the currency cannot carry the fraction
   * (a JPY balance of 1,357.40 is charged as 1,357).
   */
  amountCharged?: number;
}
