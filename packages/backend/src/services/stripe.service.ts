import type Stripe from "stripe";
import { getDb } from "../database/connection";
import { todayIso } from "../utils/date";
import { getEnv } from "../utils/env";
import { logger } from "../utils/logger";
import { logUnrecordedGatewayPayment, recordPayment } from "./payment.service";
import { invoiceLabel, stripeLocale } from "./payment-gateways/strings";
import type {
  OffSessionContext,
  OffSessionResult,
  OffSessionStatus,
} from "./payment-gateways/types";

/**
 * Derived from the SDK rather than named directly — the namespace path for
 * these params has moved between stripe-node versions.
 */
type CheckoutSessionParams = NonNullable<Parameters<Stripe["checkout"]["sessions"]["create"]>[0]>;

// The `stripe` package is heavy to load (~17ms on Bun); defer it until first
// use so it stays out of the cold-start path for self-hosted instances that
// never enable Stripe.
let stripeClientPromise: Promise<Stripe> | null = null;

// Stripe takes amounts in the currency's smallest unit, which is not always
// a hundredth: https://docs.stripe.com/currencies#zero-decimal
const ZERO_DECIMAL_CURRENCIES = new Set([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "JPY",
  "KMF",
  "KRW",
  "MGA",
  "PYG",
  "RWF",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF",
]);
// https://docs.stripe.com/currencies#three-decimal
const THREE_DECIMAL_CURRENCIES = new Set(["BHD", "JOD", "KWD", "OMR", "TND"]);
// Zero-decimal currencies Stripe still takes as two-decimal values for
// backwards compatibility, with the decimal part always 00.
// https://docs.stripe.com/currencies#special-cases
const WHOLE_UNIT_TWO_DECIMAL_CURRENCIES = new Set(["ISK", "UGX"]);

// Round half down to a whole unit, so the customer is never charged more than
// the balance. The remainder this can leave (at most half a unit) counts as
// settled, see outstandingBalance in utils/currency.
function toWholeUnits(amount: number): number {
  return Math.ceil(amount - 0.5);
}

/** Convert an amount in the invoice currency (e.g. 12.5 USD) to Stripe's integer amount. */
export function toStripeAmount(amount: number, currency: string): number {
  const code = currency.toUpperCase();
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return toWholeUnits(amount);
  if (WHOLE_UNIT_TWO_DECIMAL_CURRENCIES.has(code)) return toWholeUnits(amount) * 100;
  // Stripe requires three-decimal amounts to end in 0, so round to cents first.
  if (THREE_DECIMAL_CURRENCIES.has(code)) return Math.round(amount * 100) * 10;
  return Math.round(amount * 100);
}

/** Convert a Stripe integer amount back to the invoice currency. */
export function fromStripeAmount(amount: number, currency: string): number {
  const code = currency.toUpperCase();
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return amount;
  if (THREE_DECIMAL_CURRENCIES.has(code)) return amount / 1000;
  return amount / 100;
}

/**
 * Extension point for deployments where the Stripe account is not a process-wide
 * env var. The cloud overlay registers a resolver that decrypts the current
 * tenant's own key, so one charge engine serves both deployments. Self-hosted
 * never registers one and keeps the env singleton below.
 */
export type StripeClientResolver = () => Promise<Stripe | null>;
let clientResolver: StripeClientResolver | null = null;
export function setStripeClientResolver(r: StripeClientResolver | null): void {
  clientResolver = r;
}

export type StripeConfiguredChecker = () => boolean;
let configuredChecker: StripeConfiguredChecker | null = null;
export function setStripeConfiguredChecker(c: StripeConfiguredChecker | null): void {
  configuredChecker = c;
}

export function isStripeConfigured(): boolean {
  if (configuredChecker) return configuredChecker();
  const env = getEnv();
  return !!(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET);
}

export function getStripe(): Promise<Stripe> {
  if (clientResolver) {
    return clientResolver().then((client) => {
      if (!client) throw new Error("Stripe is not configured for this workspace");
      return client;
    });
  }
  if (stripeClientPromise) return stripeClientPromise;
  stripeClientPromise = (async () => {
    const env = getEnv();
    const { default: StripeMod } = await import("stripe");
    return new StripeMod(env.STRIPE_SECRET_KEY);
  })();
  return stripeClientPromise;
}

export async function createCheckoutSession(opts: {
  invoiceId: string;
  invoiceNumber?: string;
  shareToken: string;
  amount: number;
  currency: string;
  customerEmail: string | null;
  customerName?: string | null;
  /** Payer's language; also sets the language of Stripe's own page. */
  locale?: string | null;
  successUrl: string;
  cancelUrl: string;
  save_card?: boolean;
  customerId?: string | null;
  consentText?: string | null;
}): Promise<{ url: string }> {
  const stripe = await getStripe();

  // The line item is the only thing on the page that says what is being paid
  // for. Without the number the payer sees a bare amount and has to trust it.
  const label = opts.invoiceNumber
    ? invoiceLabel(opts.locale, opts.invoiceNumber)
    : "Invoice Payment";

  const session = await stripe.checkout.sessions.create({
    payment_method_types: ["card"],
    mode: "payment",
    line_items: [
      {
        price_data: {
          currency: opts.currency.toLowerCase(),
          unit_amount: toStripeAmount(opts.amount, opts.currency),
          product_data: { name: label },
        },
        quantity: 1,
      },
    ],
    customer_email: opts.customerEmail || undefined,
    // Searchable in the Stripe dashboard and shown on the payment record,
    // which is where reconciliation questions actually get asked.
    client_reference_id: opts.invoiceId,
    // Without this Stripe guesses from the payer's browser, which gets a
    // German invoice rendered in English often enough to be worth pinning.
    locale: stripeLocale(opts.locale) as CheckoutSessionParams["locale"],
    ...(opts.save_card ? { customer_creation: "always" as const } : {}),
    payment_intent_data: {
      description: label,
      ...(opts.save_card ? { setup_future_usage: "off_session" as const } : {}),
    },
    metadata: {
      invoice_id: opts.invoiceId,
      share_token: opts.shareToken,
      ...(opts.invoiceNumber ? { invoice_number: opts.invoiceNumber } : {}),
      ...(opts.customerName ? { customer_name: opts.customerName } : {}),
      ...(opts.save_card
        ? {
            save_card: "1",
            customer_id: opts.customerId ?? "",
            consent_text: (opts.consentText ?? "").slice(0, 480),
          }
        : {}),
    },
    success_url: opts.successUrl,
    cancel_url: opts.cancelUrl,
  });

  return { url: session.url! };
}

export async function constructWebhookEvent(
  payload: string,
  signature: string,
): Promise<Stripe.Event> {
  const env = getEnv();
  const stripe = await getStripe();
  return stripe.webhooks.constructEvent(payload, signature, env.STRIPE_WEBHOOK_SECRET);
}

function invoiceCurrency(invoiceId: string): string {
  const row = getDb().query("SELECT currency FROM invoices WHERE id = ?").get(invoiceId) as {
    currency: string;
  } | null;
  return row?.currency ?? "";
}

/** Record a completed Checkout session against its invoice; returns whether it was recorded. */
export function handlePaymentSuccess(session: Stripe.Checkout.Session): boolean {
  const invoiceId = session.metadata?.invoice_id;
  if (!invoiceId) return false;

  // Fall back on the invoice's own currency: converting without one would
  // treat a JPY amount as cents and record a hundredth of the payment.
  const currency = session.currency || invoiceCurrency(invoiceId);
  const amount = fromStripeAmount(session.amount_total || 0, currency);
  const paymentIntentId =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : session.payment_intent?.id;
  // Fall back on the session id so a Checkout session without a PaymentIntent
  // still dedupes across webhook redeliveries.
  const reference = paymentIntentId || session.id || undefined;
  if (
    reference &&
    getDb()
      .query("SELECT 1 FROM payments WHERE invoice_id = ? AND reference = ? LIMIT 1")
      .get(invoiceId, reference)
  ) {
    return false;
  }

  let recorded: ReturnType<typeof recordPayment>;
  try {
    recorded = recordPayment(invoiceId, {
      amount,
      payment_date: todayIso(),
      method: "card",
      reference,
      notes: "Paid via Stripe",
    });
  } catch (err) {
    if ((err as { code?: string } | null)?.code === "SQLITE_CONSTRAINT_UNIQUE") {
      return false;
    }
    throw err;
  }
  if (!recorded.success) {
    logUnrecordedGatewayPayment({
      invoiceId,
      gateway: "Stripe",
      amount,
      reference,
      error: recorded.error,
    });
  }
  return recorded.success;
}

/**
 * Persist the card a payer opted to save during Checkout. A no-op unless the
 * session carries save_card, so both webhook paths can call it unconditionally.
 * Never throws: a capture failure must not fail the webhook that is confirming
 * a real payment.
 */
export async function saveMethodFromCheckoutSession(
  session: Stripe.Checkout.Session,
): Promise<void> {
  if (session.payment_status !== "paid") return;
  if (session.metadata?.save_card !== "1") return;

  const customerId = session.metadata?.customer_id;
  if (!customerId) return;

  try {
    const stripe = await getStripe();
    const paymentIntentId =
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : session.payment_intent?.id;
    if (!paymentIntentId) return;

    const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
    const methodId =
      typeof intent.payment_method === "string" ? intent.payment_method : intent.payment_method?.id;
    const gatewayCustomerId =
      typeof intent.customer === "string" ? intent.customer : intent.customer?.id;
    if (!methodId || !gatewayCustomerId) return;

    const method = await stripe.paymentMethods.retrieve(methodId);
    const { saveMethod } = await import("./customer-payment-method.service");
    saveMethod({
      customerId,
      gatewayCustomerId,
      gatewayMethodId: methodId,
      brand: method.card?.brand ?? null,
      last4: method.card?.last4 ?? null,
      expMonth: method.card?.exp_month ?? null,
      expYear: method.card?.exp_year ?? null,
      consentText: session.metadata?.consent_text || null,
    });
  } catch (err) {
    // The payment itself is already recorded by the caller. Losing the saved
    // card only costs the customer a re-entry next time.
    logger.error({ err, sessionId: session.id }, "Could not save payment method from checkout");
  }
}

// Codes that will never succeed on a retry: the card or account is wrong, not
// momentarily unable to pay. Retrying these only burns the attempt budget and
// can look like card testing to the issuer.
const HARD_DECLINE_CODES = new Set([
  "card_declined",
  "expired_card",
  "incorrect_number",
  "incorrect_cvc",
  "invalid_account",
  "invalid_card_type",
  "card_velocity_exceeded",
  "pickup_card",
  "lost_card",
  "stolen_card",
  "do_not_honor",
]);

/**
 * Map a Stripe error code onto a retry decision. Unrecognised codes are treated
 * as retryable: Stripe adds codes over time, and a transient failure wrongly
 * classified as permanent silently costs the merchant money.
 */
export function classifyStripeError(code: string | undefined): OffSessionStatus {
  if (code === "authentication_required") return "requires_action";
  if (code && HARD_DECLINE_CODES.has(code)) return "hard_failed";
  return "soft_failed";
}

export async function chargeOffSession(ctx: OffSessionContext): Promise<OffSessionResult> {
  try {
    // getStripe() must be called inside the try. A resolver failure (missing
    // key, decrypt error, transient store read) is a normal condition in a
    // multi-tenant deployment, not a bug, and must classify as a retryable
    // failure like any other Stripe error, not escape as a thrown exception.
    const stripe = await getStripe();
    const stripeAmount = toStripeAmount(ctx.amount, ctx.currency);
    const intent = await stripe.paymentIntents.create(
      {
        amount: stripeAmount,
        currency: ctx.currency.toLowerCase(),
        customer: ctx.gatewayCustomerId,
        payment_method: ctx.gatewayMethodId,
        off_session: true,
        confirm: true,
        metadata: { invoice_id: ctx.invoiceId, auto_bill: "1" },
      },
      // Keyed per attempt, so a duplicated scheduler tick replays the same
      // charge instead of creating a second one, while a genuine retry is new.
      { idempotencyKey: `autobill:${ctx.invoiceId}:${ctx.attemptNo}` },
    );

    if (intent.status === "succeeded") {
      return {
        status: "succeeded",
        reference: intent.id,
        amountCharged: fromStripeAmount(stripeAmount, ctx.currency),
      };
    }
    if (intent.status === "requires_action") {
      return { status: "requires_action", reference: intent.id, errorCode: "requires_action" };
    }
    return {
      status: "soft_failed",
      reference: intent.id,
      errorCode: intent.status,
      errorMessage: `PaymentIntent settled as ${intent.status}`,
    };
  } catch (err: any) {
    const code: string | undefined = err?.code ?? err?.raw?.code;
    return {
      status: classifyStripeError(code),
      reference: err?.raw?.payment_intent?.id,
      errorCode: code,
      errorMessage: typeof err?.message === "string" ? err.message.slice(0, 500) : undefined,
    };
  }
}
