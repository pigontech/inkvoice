import type Stripe from "stripe";
import type { InvoiceWithItems } from "../types/invoice";
import { round2 } from "../utils/currency";
import { HttpError } from "../utils/http-error";
import { logger } from "../utils/logger";
import { type CardFeeTerms, cardFeeOn, cardFeeTerms } from "./card-fee.service";
import { toPay } from "./discount-offer";
import { isEmailConfigured } from "./email.service";
import { getInvoice } from "./invoice.service";
import { getProcessingPayment } from "./payment-processing.service";
import { getSetting } from "./settings.service";
import {
  cardFeeMetadata,
  chargedCardFee,
  discountMetadata,
  fromStripeAmount,
  getStripe,
  handlePaymentIntentEvent,
  toStripeAmount,
} from "./stripe.service";

// Paying an invoice in the card form on our own page, which Stripe wants where
// a card fee comes on top. Without a fee, cards are paid on Stripe's page (see
// createCheckoutSession), and that is also where a customer goes when Stripe
// refuses something here: a payment never fails because of the fee.
//
// A payment has three steps, each a request of its own. `prepare` works out
// the fee for a card, `confirm` charges what the customer was shown, and
// `finish` books it after their bank asked them to approve it.

/** The version of Stripe's API that knows the fee; a preview, so for these calls only. */
const WITH_CARD_FEE = { apiVersion: "2026-03-25.preview" } as unknown as Stripe.RequestOptions;

type PayingInvoice = Pick<
  InvoiceWithItems,
  "id" | "status" | "currency" | "customer_id" | "customer"
>;

/**
 * What a customer pays online on an invoice now, with the early-payment
 * discount it takes. Refuses an invoice that has nothing to pay, and one whose
 * bank debit is still settling: a second payment would collect twice.
 */
export function dueOnline(invoice: Pick<PayingInvoice, "id" | "status">): {
  amount: number;
  cashDiscount: number;
} {
  const nothingDue = (error: string) => new HttpError(400, error, undefined, "NOTHING_DUE");
  if (invoice.status === "paid") throw nothingDue("Invoice already paid");
  if (invoice.status === "voided") throw nothingDue("Invoice is voided");
  if (getProcessingPayment(invoice.id)) throw alreadyPaying();
  // A credit note issued against the invoice lowers what may be charged for it,
  // and so does its early-payment discount until its last day.
  const { open, reduced } = toPay(invoice.id);
  const amount = reduced ?? open;
  if (amount <= 0) throw nothingDue("No balance due");
  return { amount, cashDiscount: round2(open - amount) };
}

const alreadyPaying = () =>
  new HttpError(409, "A payment for this invoice is processing", undefined, "PAYMENT_PROCESSING");

const useStripesPage = () =>
  new HttpError(
    502,
    "The card form is not available. Pay on Stripe's page instead.",
    undefined,
    "CARD_FORM_UNAVAILABLE",
  );

const declined = () => new HttpError(402, "The card was declined", undefined, "CARD_DECLINED");

/** What the customer sees before they pay, and agrees to by paying. */
export interface CardPaymentSummary extends Pick<CardFeeTerms, "cards" | "colorado"> {
  payment_intent: string;
  /** What is paid on the invoice, the fee for this card (0 for none) and both together. */
  amount: number;
  fee: number;
  total: number;
  /** The percent the fee is, null when Stripe's maximum lowered it. */
  percent: number | null;
}

/** Prepares the payment of an invoice with a card: nothing is charged yet. */
export async function prepareCardPayment(
  invoice: PayingInvoice,
  paymentMethod: string,
): Promise<CardPaymentSummary> {
  const { amount, cashDiscount } = dueOnline(invoice);
  const { currency } = invoice;
  const stripeAmount = toStripeAmount(amount, currency);
  const terms = cardFeeTerms(invoice);
  try {
    const stripe = await getStripe();
    const intent = await stripe.paymentIntents.create(
      {
        amount: stripeAmount,
        currency: currency.toLowerCase(),
        payment_method: paymentMethod,
        payment_method_types: ["card"],
        expand: ["payment_method"],
        ...((await needsStripeReceipt()) && invoice.customer?.email
          ? { receipt_email: invoice.customer.email }
          : {}),
        metadata: {
          invoice_id: invoice.id,
          card_form: String(stripeAmount),
          ...discountMetadata(cashDiscount),
        },
        ...(terms ? surcharge() : {}),
      },
      terms ? WITH_CARD_FEE : undefined,
    );
    const fee = terms ? feeFor(intent, terms, currency) : 0;
    if (terms && fee > 0) {
      await stripe.paymentIntents.update(
        intent.id,
        {
          // Stripe wants the total here, with the fee in it.
          amount: stripeAmount + fee,
          metadata: cardFeeMetadata({
            amount: fromStripeAmount(fee, currency),
            cards: terms.cards,
          }),
          ...surcharge(fee),
        },
        WITH_CARD_FEE,
      );
    }
    const inFull = terms && fee === cardFeeOn(stripeAmount, terms.percent, currency);
    return {
      payment_intent: intent.id,
      amount: fromStripeAmount(stripeAmount, currency),
      fee: fromStripeAmount(fee, currency),
      total: fromStripeAmount(stripeAmount + fee, currency),
      percent: inFull ? terms.percent : null,
      cards: terms?.cards ?? "credit",
      colorado: terms?.colorado ?? false,
    };
  } catch (err) {
    logger.error({ err, invoiceId: invoice.id }, "Could not prepare a card payment");
    throw useStripesPage();
  }
}

/** The part of a request that has the fee, which the types of Stripe's stable version don't know. */
const surcharge = (amount?: number): object => ({
  amount_details: { surcharge: { enforce_validation: "enabled", ...(amount && { amount }) } },
});

/** The fee for the card of a PaymentIntent, in the smallest unit: what Stripe allows of ours. */
function feeFor(intent: Stripe.PaymentIntent, terms: CardFeeTerms, currency: string): number {
  const allowed = (
    intent.amount_details as
      | { surcharge?: { status?: string; maximum_amount?: number } }
      | undefined
  )?.surcharge;
  const method = intent.payment_method as Stripe.PaymentMethod | null;
  if (allowed?.status !== "available") return 0;
  if (terms.cards === "credit" && method?.card?.funding !== "credit") return 0;
  const most = allowed.maximum_amount ?? 0;
  const fee = cardFeeOn(intent.amount, terms.percent, currency);
  return fee <= most ? fee : cardFeeOn(most, 100, currency);
}

/**
 * Whether Stripe has to send its receipt, which has the fee on it: our own
 * confirmation is off, or somebody rewrote it and left the fee out.
 */
async function needsStripeReceipt(): Promise<boolean> {
  if (getSetting("payment_confirmation_enabled") !== "true") return true;
  if (!(await isEmailConfigured())) return true;
  const ownText = getSetting("payment_email_body");
  return !!ownText && !ownText.includes("card_fee");
}

/** What came of a payment. With `requires_action` the customer's bank wants to ask them first. */
export type CardPaymentResult =
  | { status: "succeeded" | "processing" }
  | { status: "requires_action"; client_secret: string };

/** Invoices with a card being charged right now, so that two tabs can't pay twice. */
const charging = new Set<string>();

/**
 * Charges what `prepareCardPayment` told the customer, unless what is to be
 * paid has changed since: then they have to see the new amount first.
 */
export async function confirmCardPayment(
  invoiceId: string,
  intentId: string,
): Promise<CardPaymentResult> {
  if (charging.has(invoiceId)) throw alreadyPaying();
  charging.add(invoiceId);
  try {
    const intent = await readIntent(invoiceId, intentId);
    if (intent.status !== "requires_confirmation") return await outcome(intent);
    // Read again, as it may have been paid while Stripe answered.
    const invoice = getInvoice(invoiceId)!;
    const { amount } = dueOnline(invoice);
    const same = toStripeAmount(amount, invoice.currency) === Number(intent.metadata.card_form);
    if (!same || (chargedCardFee(intent.metadata) && !cardFeeTerms(invoice))) {
      throw new HttpError(
        409,
        "The amount to pay has changed. Look at the new one before you pay.",
        undefined,
        "AMOUNT_CHANGED",
      );
    }
    return await outcome(await charge(invoiceId, intentId));
  } finally {
    charging.delete(invoiceId);
  }
}

/** Books a payment once the customer's bank is done asking them. */
export async function finishCardPayment(
  invoiceId: string,
  intentId: string,
): Promise<CardPaymentResult> {
  return outcome(await readIntent(invoiceId, intentId));
}

/** A PaymentIntent of this invoice that was made here, whatever a request says. */
async function readIntent(invoiceId: string, intentId: string): Promise<Stripe.PaymentIntent> {
  let intent: Stripe.PaymentIntent;
  try {
    const stripe = await getStripe();
    intent = await stripe.paymentIntents.retrieve(intentId);
  } catch (err) {
    if (typeOf(err) !== "StripeInvalidRequestError") throw unconfirmed(err, invoiceId);
    throw new HttpError(404, "Payment not found", undefined, "NOT_FOUND");
  }
  if (intent.metadata?.invoice_id !== invoiceId || !intent.metadata.card_form) {
    throw new HttpError(404, "Payment not found", undefined, "NOT_FOUND");
  }
  return intent;
}

async function charge(invoiceId: string, intentId: string): Promise<Stripe.PaymentIntent> {
  try {
    const stripe = await getStripe();
    return await stripe.paymentIntents.confirm(intentId, {}, WITH_CARD_FEE);
  } catch (err) {
    if (typeOf(err) === "StripeCardError") throw declined();
    // Refused, so nothing was charged. Anything else may have gone through.
    if (typeOf(err) !== "StripeInvalidRequestError") throw unconfirmed(err, invoiceId);
    logger.error({ err, invoiceId }, "Stripe refused a card payment with a card fee");
    throw useStripesPage();
  }
}

const typeOf = (err: unknown) => (err as { type?: string } | null)?.type;

function unconfirmed(err: unknown, invoiceId: string): HttpError {
  logger.error({ err, invoiceId }, "Stripe did not answer about a card payment");
  return new HttpError(
    502,
    "The payment could not be confirmed yet. Look at the invoice again before you pay a second time.",
    undefined,
    "PAYMENT_UNCONFIRMED",
  );
}

/** Books a payment that went through; its webhook event does nothing more, whichever is first. */
async function outcome(intent: Stripe.PaymentIntent): Promise<CardPaymentResult> {
  switch (intent.status) {
    case "succeeded":
      await handlePaymentIntentEvent("payment_intent.succeeded", intent);
      return { status: "succeeded" };
    case "processing":
      return { status: "processing" };
    case "requires_action":
      return { status: "requires_action", client_secret: intent.client_secret! };
    default:
      throw declined();
  }
}
