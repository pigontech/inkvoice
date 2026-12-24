import type Stripe from "stripe";
import { getDb } from "../database/connection";
import type { CardFeeCards } from "../utils/card-fee-places";
import { round2 } from "../utils/currency";
import { todayIso, toIsoDate } from "../utils/date";
import { getEnv } from "../utils/env";
import { logger } from "../utils/logger";
import {
  logUnrecordedGatewayPayment,
  type RecordPaymentResult,
  recordGatewayPayment,
} from "./payment.service";
import { BY_CLIENT, paymentMade } from "./payment-follow-up.service";
import type {
  OffSessionContext,
  OffSessionResult,
  OffSessionStatus,
} from "./payment-gateways/types";
import {
  clearPaymentProcessing,
  getProcessingByReference,
  getProcessingPayment,
  markPaymentProcessing,
} from "./payment-processing.service";
import { getSetting } from "./settings.service";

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

/** The smallest amount of a currency that can be charged, as Stripe's integer amount. */
export function stripeAmountStep(currency: string): number {
  const code = currency.toUpperCase();
  if (WHOLE_UNIT_TWO_DECIMAL_CURRENCIES.has(code)) return 100;
  return THREE_DECIMAL_CURRENCIES.has(code) ? 10 : 1;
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

/**
 * The key that Stripe's card form on our own page needs. A deployment that
 * brings its own Stripe accounts has to bring theirs too: without a resolver
 * there, no page shows the form.
 */
export type StripePublishableKeyResolver = () => string | null;
let publishableKeyResolver: StripePublishableKeyResolver | null = null;
export function setStripePublishableKeyResolver(r: StripePublishableKeyResolver | null): void {
  publishableKeyResolver = r;
}

/** The publishable key, "" where there is none. */
export function stripePublishableKey(): string {
  if (publishableKeyResolver) return publishableKeyResolver() ?? "";
  return clientResolver || !isStripeConfigured() ? "" : getEnv().STRIPE_PUBLISHABLE_KEY;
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

/**
 * SEPA Direct Debit is offered next to cards when the workspace turned it on
 * and the invoice is in euros (SEPA debits only move euros). It settles in
 * about five business days, so its payments go through processing first.
 */
export function isSepaDebitEnabled(): boolean {
  return getSetting("stripe_sepa_enabled") === "true";
}

/** The payment method types a Checkout session for this currency offers. */
export function checkoutPaymentMethodTypes(currency: string): ("card" | "sepa_debit")[] {
  return isSepaDebitEnabled() && currency.toUpperCase() === "EUR"
    ? ["card", "sepa_debit"]
    : ["card"];
}

/** Webhook events a bank debit needs: without them it never leaves processing. */
export const SEPA_WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "payment_intent.succeeded",
  "payment_intent.payment_failed",
] as const;

export interface WebhookEventsCheck {
  /** Whether Stripe answered about webhook endpoints (false: the key may not read them). */
  webhooks_checked: boolean;
  /** Events no enabled endpoint listens to; empty when one endpoint covers them all. */
  missing_events: string[];
}

export interface SepaSetupCheck extends WebhookEventsCheck {
  /** Whether Stripe answered about the account's SEPA capability (null: the key may not read it). */
  sepa_active: boolean | null;
}

/**
 * What the owner still has to do in their own Stripe account before bank
 * debits work: SEPA Direct Debit turned on, and an endpoint that sends the
 * events a debit settles with. Restricted keys often may not read either, so
 * each part can come back unknown rather than failing the whole check.
 */
export async function checkSepaSetup(): Promise<SepaSetupCheck> {
  const stripe = await getStripe();
  let sepaActive: boolean | null = null;
  try {
    const account = await stripe.accounts.retrieveCurrent();
    const capability = account.capabilities?.sepa_debit_payments;
    sepaActive = capability === undefined ? null : capability === "active";
  } catch {
    sepaActive = null;
  }
  return { sepa_active: sepaActive, ...(await checkWebhookEvents(SEPA_WEBHOOK_EVENTS)) };
}

/** Which of these events no webhook endpoint of the account sends. */
export async function checkWebhookEvents(
  wanted: readonly Stripe.Event["type"][],
): Promise<WebhookEventsCheck> {
  let missing: string[] = [...wanted];
  try {
    const stripe = await getStripe();
    const endpoints = await stripe.webhookEndpoints.list({ limit: 100 });
    for (const endpoint of endpoints.data) {
      if (endpoint.status !== "enabled") continue;
      const events = new Set<string>(endpoint.enabled_events);
      const lacking = events.has("*") ? [] : wanted.filter((e) => !events.has(e));
      if (lacking.length < missing.length) missing = lacking;
    }
  } catch {
    return { webhooks_checked: false, missing_events: [] };
  }
  return { webhooks_checked: true, missing_events: missing };
}

type CheckoutSessionParams = NonNullable<Parameters<Stripe["checkout"]["sessions"]["create"]>[0]>;

/**
 * Creates a Checkout session, and when Stripe refuses SEPA Direct Debit (the
 * owner ticked it here but never turned it on in Stripe) offers cards alone,
 * so a customer can still pay.
 */
export async function createCheckoutSessionWithFallback(
  stripe: Stripe,
  params: CheckoutSessionParams,
): Promise<Stripe.Checkout.Session> {
  try {
    return await stripe.checkout.sessions.create(params);
  } catch (err) {
    const types = params.payment_method_types ?? [];
    const e = err as { type?: string; param?: string; message?: string };
    const refusedSepa =
      types.includes("sepa_debit") &&
      e.type === "StripeInvalidRequestError" &&
      (e.param === "payment_method_types" || /sepa_debit/i.test(e.message ?? ""));
    if (!refusedSepa) throw err;
    console.warn(
      "[stripe] SEPA Direct Debit is not active on this Stripe account; offering cards only",
    );
    return stripe.checkout.sessions.create({
      ...params,
      payment_method_types: types.filter((t: string) => t !== "sepa_debit"),
    });
  }
}

/** The method name a payment row carries for a Stripe method type. */
export function paymentMethodFor(methodType: string | null | undefined): string {
  return methodType === "sepa_debit" ? "direct_debit" : "card";
}

/**
 * The early-payment discount a charge was agreed with, for its metadata: the
 * webhook that confirms it, days later for a bank debit, books it from there.
 */
export function discountMetadata(cashDiscount: number | undefined): { cash_discount?: string } {
  return cashDiscount ? { cash_discount: cashDiscount.toFixed(2) } : {};
}

/** The discount in the metadata of a verified Stripe object, else 0. */
export function agreedDiscount(metadata: Stripe.Metadata | null | undefined): number {
  return Number(metadata?.cash_discount) || 0;
}

/** The card fee of a payment: how much, and whether only credit cards have it or debit cards too. */
export interface ChargedCardFee {
  amount: number;
  cards: CardFeeCards;
}

/**
 * The card fee a charge has on top, for its metadata. Stripe keeps it in a
 * field of its own as well, but the version of a webhook endpoint decides
 * whether an event has that.
 */
export function cardFeeMetadata(fee: ChargedCardFee | null): {
  card_fee?: string;
  card_fee_cards?: string;
} {
  return fee && fee.amount > 0 ? { card_fee: String(fee.amount), card_fee_cards: fee.cards } : {};
}

/** The card fee in the metadata of a verified Stripe object, or null. */
export function chargedCardFee(
  metadata: Stripe.Metadata | null | undefined,
): ChargedCardFee | null {
  const amount = Number(metadata?.card_fee) || 0;
  if (amount <= 0) return null;
  return { amount, cards: metadata?.card_fee_cards === "all" ? "all" : "credit" };
}

export async function createCheckoutSession(opts: {
  invoiceId: string;
  shareToken: string;
  amount: number;
  /** The early-payment discount this amount settles the invoice with. */
  cashDiscount?: number;
  currency: string;
  customerEmail: string | null;
  successUrl: string;
  cancelUrl: string;
  save_card?: boolean;
  customerId?: string | null;
  consentText?: string | null;
}): Promise<{ url: string }> {
  const stripe = await getStripe();
  const session = await createCheckoutSessionWithFallback(stripe, {
    payment_method_types: checkoutPaymentMethodTypes(opts.currency),
    mode: "payment",
    line_items: [
      {
        price_data: {
          currency: opts.currency.toLowerCase(),
          unit_amount: toStripeAmount(opts.amount, opts.currency),
          product_data: { name: `Invoice Payment` },
        },
        quantity: 1,
      },
    ],
    customer_email: opts.customerEmail || undefined,
    // The invoice rides on the PaymentIntent too: a bank debit settles days
    // later, and only the PaymentIntent's own events say how it ended.
    payment_intent_data: {
      metadata: { invoice_id: opts.invoiceId, ...discountMetadata(opts.cashDiscount) },
      ...(opts.save_card ? { setup_future_usage: "off_session" as const } : {}),
    },
    ...(opts.save_card ? { customer_creation: "always" as const } : {}),
    metadata: {
      invoice_id: opts.invoiceId,
      share_token: opts.shareToken,
      ...discountMetadata(opts.cashDiscount),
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
  // Bun gets the build of the package that can only check a signature asynchronously.
  return stripe.webhooks.constructEventAsync(payload, signature, env.STRIPE_WEBHOOK_SECRET);
}

function invoiceCurrency(invoiceId: string): string {
  const row = getDb().query("SELECT currency FROM invoices WHERE id = ?").get(invoiceId) as {
    currency: string;
  } | null;
  return row?.currency ?? "";
}

/**
 * The day of a payment that Stripe reported with `time` (in seconds). Stripe
 * repeats a message for days, and it can be sent again weeks later.
 */
export function stripeDay(time: number | undefined): string {
  const today = todayIso();
  const day = time ? toIsoDate(new Date(time * 1000)) : today;
  return day < today ? day : today;
}

/**
 * From when on a payment entered by hand may be the one the customer made at
 * `time` (both in seconds): who says "I am paying right now" may be marked as
 * paid before the payment is through.
 */
export const enteredFrom = (time: number): number => time - 1800;

/**
 * Record a completed Checkout session against its invoice; returns whether it
 * was recorded. `paidAt` is when Stripe says it happened, in seconds. `begunAt`
 * is for recordGatewayPayment: when the page was opened, unless the caller
 * knows when the customer paid.
 */
export function handlePaymentSuccess(
  session: Stripe.Checkout.Session,
  paidAt?: number,
  begunAt = session.created,
): boolean {
  const invoiceId = session.metadata?.invoice_id;
  if (!invoiceId) return false;
  // "complete" is not "paid": a delayed method (bank debit) completes the
  // session first and settles later, in checkout.session.async_payment_succeeded.
  if (session.payment_status !== "paid") return false;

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

  const pending = reference ? getProcessingByReference(reference) : null;
  let recorded: RecordPaymentResult;
  try {
    recorded = recordGatewayPayment(
      invoiceId,
      {
        amount,
        payment_date: stripeDay(paidAt),
        method: paymentMethodFor(pending?.method_type),
        reference,
        notes: "Paid via Stripe",
      },
      agreedDiscount(session.metadata),
      begunAt,
    );
    if (reference) clearPaymentProcessing(reference);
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
    return false;
  }
  paymentMade({ invoiceId, payment: recorded.data, settled: recorded.settled }, BY_CLIENT);
  return true;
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
    // Removed here meanwhile, which detaches it: a late message must not bring
    // it back.
    if (!method.customer) return;
    const { saveMethod } = await import("./customer-payment-method.service");
    const sepa = method.type === "sepa_debit";
    saveMethod({
      customerId,
      gatewayCustomerId,
      gatewayMethodId: methodId,
      methodType: sepa ? "sepa_debit" : "card",
      // A mandate shows its bank's country and the IBAN's last four digits.
      brand: sepa ? (method.sepa_debit?.country ?? null) : (method.card?.brand ?? null),
      last4: sepa ? (method.sepa_debit?.last4 ?? null) : (method.card?.last4 ?? null),
      expMonth: sepa ? null : (method.card?.exp_month ?? null),
      expYear: sepa ? null : (method.card?.exp_year ?? null),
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
        payment_method_types: [ctx.methodType === "sepa_debit" ? "sepa_debit" : "card"],
        off_session: true,
        confirm: true,
        metadata: {
          invoice_id: ctx.invoiceId,
          auto_bill: "1",
          ...discountMetadata(ctx.cashDiscount),
        },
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
    if (intent.status === "processing") {
      // A SEPA debit: accepted, and settled (or not) days from now.
      return { status: "processing", reference: intent.id };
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

/**
 * A Checkout session finished. A card payment is paid now and recorded; a
 * bank debit comes back "unpaid" and is shown as processing until its
 * PaymentIntent succeeds or fails. Returns whether a payment was recorded.
 */
export function handleCheckoutCompleted(
  session: Stripe.Checkout.Session,
  paidAt?: number,
  begunAt?: number,
): boolean {
  if (session.payment_status === "paid") return handlePaymentSuccess(session, paidAt, begunAt);
  const invoiceId = session.metadata?.invoice_id;
  const paymentIntentId =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : session.payment_intent?.id;
  if (session.payment_status === "unpaid" && invoiceId && paymentIntentId) {
    const currency = session.currency || invoiceCurrency(invoiceId);
    markPaymentProcessing({
      reference: paymentIntentId,
      invoice_id: invoiceId,
      gateway: "stripe",
      method_type: "sepa_debit",
      amount: fromStripeAmount(session.amount_total || 0, currency),
      currency: currency.toUpperCase(),
      source: "checkout",
    });
  }
  return false;
}

/** True while a payment for this invoice is still settling. */
export function hasProcessingPayment(invoiceId: string): boolean {
  return getProcessingPayment(invoiceId) !== null;
}

/**
 * A PaymentIntent ended. This is what marks a bank debit paid: only
 * payment_intent.succeeded records it. Card payments are recorded when the
 * charge or the Checkout session completes, and land here again as a
 * harmless duplicate (payments dedupe on the reference).
 */
export async function handlePaymentIntentEvent(
  type: "payment_intent.succeeded" | "payment_intent.payment_failed",
  intent: Stripe.PaymentIntent,
  happenedAt?: number,
): Promise<boolean> {
  const invoiceId = intent.metadata?.invoice_id;
  if (!invoiceId) return false;
  const pending = getProcessingByReference(intent.id);

  if (intent.metadata?.auto_bill === "1") {
    const { settleAutoBillIntent } = await import("./auto-bill.service");
    return settleAutoBillIntent(type, intent, happenedAt);
  }

  if (type === "payment_intent.succeeded") {
    if (
      getDb()
        .query("SELECT 1 FROM payments WHERE invoice_id = ? AND reference = ? LIMIT 1")
        .get(invoiceId, intent.id)
    ) {
      clearPaymentProcessing(intent.id);
      return false;
    }
    const currency = intent.currency || invoiceCurrency(invoiceId);
    const charged = fromStripeAmount(intent.amount_received || intent.amount || 0, currency);
    // The invoice gets what was paid on it; the card fee is kept beside it.
    const fee = chargedCardFee(intent.metadata);
    let recorded: RecordPaymentResult;
    try {
      recorded = recordGatewayPayment(
        invoiceId,
        {
          amount: round2(charged - (fee?.amount ?? 0)),
          payment_date: stripeDay(happenedAt),
          method: paymentMethodFor(pending?.method_type ?? intent.payment_method_types?.[0]),
          reference: intent.id,
          notes: "Paid via Stripe",
          surcharge_amount: fee?.amount,
          surcharge_cards: fee?.cards,
        },
        agreedDiscount(intent.metadata),
        enteredFrom(intent.created),
      );
    } catch (err) {
      if ((err as { code?: string } | null)?.code === "SQLITE_CONSTRAINT_UNIQUE") return false;
      throw err;
    }
    clearPaymentProcessing(intent.id);
    if (!recorded.success) {
      logUnrecordedGatewayPayment({
        invoiceId,
        gateway: "Stripe",
        amount: charged,
        reference: intent.id,
        error: recorded.error,
      });
      return false;
    }
    paymentMade({ invoiceId, payment: recorded.data, settled: recorded.settled }, BY_CLIENT);
    return true;
  }

  // A payment the customer started from the invoice page failed. The invoice
  // stays open with its Pay button; a revoked mandate is also forgotten so
  // nothing tries it again.
  if (!pending) return false;
  clearPaymentProcessing(intent.id);
  const code = intent.last_payment_error?.code ?? intent.last_payment_error?.decline_code;
  const { reportDebitFailure } = await import("./auto-bill.service");
  await reportDebitFailure(invoiceId, intent, code ?? "payment_failed", happenedAt);
  return false;
}

/**
 * Whether the bank debit of a session has still not ended. The message about
 * its start can come after the one about its end, and would leave the invoice
 * processing for good.
 */
async function isStillProcessing(session: Stripe.Checkout.Session): Promise<boolean> {
  const id = session.payment_intent;
  if (!id) return true;
  if (typeof id === "object") return id.status === "processing";
  try {
    const intent = await (await getStripe()).paymentIntents.retrieve(id);
    return intent.status === "processing";
  } catch (err) {
    logger.warn({ err, sessionId: session.id }, "Could not ask Stripe how a debit stands");
    return true;
  }
}

/** Takes what a finished Checkout session brought: the payment or the debit on its way, and the card to save. */
async function takeCheckoutSession(
  session: Stripe.Checkout.Session,
  paidAt?: number,
  begunAt?: number,
): Promise<boolean> {
  const recorded =
    session.payment_status === "unpaid" && !(await isStillProcessing(session))
      ? false
      : handleCheckoutCompleted(session, paidAt, begunAt);
  await saveMethodFromCheckoutSession(session);
  return recorded;
}

const wasDeleted = (invoiceId: string, reference: string): boolean =>
  !!getDb()
    .query(
      `SELECT 1 FROM activity_log WHERE action = 'payment_deleted' AND resource_id = ?
       AND json_extract(metadata, '$.reference') = ? LIMIT 1`,
    )
    .get(invoiceId, reference);

/** How a payment on Stripe's page stands when its customer is back. */
export type CheckoutState = "paid" | "processing" | "open";

/**
 * A customer is back from Stripe's page. Asks Stripe about the session and
 * takes what it brought, as its message does: that one can come before, at the
 * same moment or, without an endpoint, never. Null for a session that is not
 * one of this invoice. Throws when Stripe doesn't answer.
 */
export async function finishCheckout(
  invoiceId: string,
  sessionId: string,
): Promise<CheckoutState | null> {
  const stripe = await getStripe();
  let session: Stripe.Checkout.Session;
  try {
    session = await stripe.checkout.sessions.retrieve(
      sessionId,
      { expand: ["payment_intent.latest_charge"] },
      { timeout: 8000, maxNetworkRetries: 0 },
    );
  } catch (err) {
    if ((err as { type?: string } | null)?.type === "StripeInvalidRequestError") return null;
    throw err;
  }
  if (session.metadata?.invoice_id !== invoiceId) return null;

  const intent = typeof session.payment_intent === "object" ? session.payment_intent : null;
  const charge = typeof intent?.latest_charge === "object" ? intent.latest_charge : null;
  // The address can be opened again long after the money went back or the
  // business deleted the payment.
  if (!charge?.amount_refunded && !(intent && wasDeleted(invoiceId, intent.id))) {
    const begunAt = charge ? enteredFrom(charge.created) : undefined;
    await takeCheckoutSession(session, charge?.created, begunAt);
  }
  if (session.payment_status === "paid") return "paid";
  return intent?.status === "processing" ? "processing" : "open";
}

/**
 * Process one verified Stripe event. Shared by the gateway webhook here and
 * by a deployment that verifies events on its own endpoint.
 */
export async function processStripeEvent(
  event: Stripe.Event,
): Promise<{ handled: boolean; recorded: boolean }> {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      const session = event.data.object as Stripe.Checkout.Session;
      // A card is paid when its session completes, days after the page was opened at times.
      const begunAt =
        event.type === "checkout.session.completed" ? enteredFrom(event.created) : undefined;
      return {
        handled: true,
        recorded: await takeCheckoutSession(session, event.created, begunAt),
      };
    }
    case "checkout.session.async_payment_failed":
      // The PaymentIntent's own payment_failed event carries the reason.
      return { handled: true, recorded: false };
    case "payment_intent.succeeded":
    case "payment_intent.payment_failed": {
      const recorded = await handlePaymentIntentEvent(
        event.type,
        event.data.object as Stripe.PaymentIntent,
        event.created,
      );
      return { handled: true, recorded };
    }
    default:
      return { handled: false, recorded: false };
  }
}
