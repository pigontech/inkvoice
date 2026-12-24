import { getDb } from "../database/connection";
import type { Invoice } from "../types/invoice";
import {
  type CardFeeRules,
  cardFeeLimit,
  cardFeeRules,
  countryHasCardFee,
  type NoCardFee,
  type Place,
} from "../utils/card-fee-places";
import { companyBankText } from "../utils/company-details";
import { HttpError } from "../utils/http-error";
import { toPay } from "./discount-offer";
import { getEnabledGateways } from "./payment-gateways/registry";
import { getAllSettings, getSetting } from "./settings.service";
import {
  checkoutPaymentMethodTypes,
  fromStripeAmount,
  stripeAmountStep,
  stripePublishableKey,
  toStripeAmount,
} from "./stripe.service";

// The card fee: a business in the United States, Canada or New Zealand can pass
// what a card payment costs it on to the customer who pays by card. It is off
// until somebody confirms that it is allowed. The fee is never part of the
// invoice: it comes on top of what is paid and is kept with the payment.

/** What the settings for the card fee say, and what stands in its way. */
export interface CardFeeStatus {
  /** Whether this install can offer it: Stripe has a publishable key. */
  has_key: boolean;
  /** The most the business may charge where it is, in percent; null when nothing. */
  limit: number | null;
  problem: NoCardFee | "company_name" | null;
  /** Whether invoices show a way to pay without the fee, which New Zealand needs. */
  free_way: boolean;
}

/** The business's place, as a customer has one. */
const businessPlace = (settings: Record<string, string>) => ({
  country: settings.company_country,
  state: settings.company_state,
});

/** Whether an invoice shows a way to pay that costs no fee: a bank account, or PayPal. */
const hasFreeWay = (settings: Record<string, string>) =>
  companyBankText(settings, "en").trim() !== "" ||
  getEnabledGateways().some((gateway) => gateway.id !== "stripe");

/** What the settings have to say about the card fee, for the place in `settings`. */
export function cardFeeStatus(settings: Record<string, string>): CardFeeStatus {
  const limit = cardFeeLimit(businessPlace(settings));
  const refused = typeof limit !== "number";
  return {
    has_key: stripePublishableKey() !== "",
    limit: refused ? null : limit,
    // Customers have to read who charges the fee.
    problem: refused ? limit : settings.company_name?.trim() ? null : "company_name",
    free_way: hasFreeWay(settings),
  };
}

/** The settings of the card fee. Who confirmed it, when and for which country is worked out here. */
const CARD_FEE_SETTINGS = ["card_fee_enabled", "card_fee_percent"] as const;

/** Whether the text somebody confirmed was the one for this country. */
const confirmedFor = (settings: Record<string, string>) =>
  !!settings.company_country &&
  settings.card_fee_confirmed_country === settings.company_country.toUpperCase();

/** Whether a request changes or confirms the card fee; one that repeats what is stored doesn't. */
export const touchesCardFee = (
  before: Record<string, string>,
  sent: Record<string, string>,
  confirmed: boolean,
) =>
  confirmed ||
  CARD_FEE_SETTINGS.some((key) => sent[key] !== undefined && sent[key] !== (before[key] ?? ""));

/**
 * What saving the card fee stores besides the settings themselves, or why it
 * can't be saved. Switching it on, raising it, and a move to another country
 * need somebody to confirm it again; nothing else does.
 */
export function confirmCardFee(
  before: Record<string, string>,
  after: Record<string, string>,
  confirmedBy: string | null,
): Record<string, string> {
  if (!["true", "false", "", undefined].includes(after.card_fee_enabled)) {
    throw new HttpError(400, 'Setting "card_fee_enabled" must be "true" or "false"');
  }
  if (after.card_fee_enabled !== "true") return {};
  const { has_key, limit, problem } = cardFeeStatus(after);
  if (!has_key || limit === null || problem) {
    const why = !has_key
      ? "it needs STRIPE_PUBLISHABLE_KEY"
      : limit === null
        ? "the law where your business is does not allow it, or its state is missing"
        : "it needs the name of your business";
    throw new HttpError(
      400,
      `A card fee can't be switched on: ${why}`,
      undefined,
      "CARD_FEE_UNAVAILABLE",
    );
  }
  const percent = readPercent(after.card_fee_percent);
  if (percent === null || percent > limit) {
    throw new HttpError(
      400,
      `Setting "card_fee_percent" must be a number above 0 and up to ${limit}`,
      undefined,
      "CARD_FEE_PERCENT",
      { limit },
    );
  }
  const confirmed =
    before.card_fee_enabled === "true" &&
    confirmedFor({ ...before, company_country: after.company_country }) &&
    percent <= (readPercent(before.card_fee_percent) ?? 0);
  if (confirmed) return {};
  if (confirmedBy === null) {
    throw new HttpError(
      400,
      'Send "card_fee_confirm": "true" to confirm that the card fee is allowed',
      undefined,
      "CARD_FEE_CONFIRM",
    );
  }
  return {
    card_fee_confirmed_at: new Date().toISOString(),
    card_fee_confirmed_by: confirmedBy,
    card_fee_confirmed_country: after.company_country.toUpperCase(),
  };
}

/** A percent above 0 with up to two decimals; null for anything else. */
function readPercent(value: string | undefined): number | null {
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(value ?? "")) return null;
  return Number(value) || null;
}

/**
 * Whether the card fee is switched on here. The pages where customers pay load
 * Stripe's card form only then. False where no settings answer.
 */
export function isCardFeeOn(): boolean {
  try {
    return (
      getSetting("card_fee_enabled") === "true" &&
      getSetting("stripe_enabled") === "true" &&
      stripePublishableKey() !== "" &&
      countryHasCardFee(getSetting("company_country"))
    );
  } catch {
    return false;
  }
}

/** The fee that a customer pays with a card, on top of what is to be paid. */
export interface CardFeeTerms extends Omit<CardFeeRules, "limit"> {
  percent: number;
}

/**
 * The terms of the card fee on an invoice, or null when paying it by card is
 * free: it is switched off, a place forbids it, or the page also offers a bank
 * debit, which goes through Stripe's own page with the card.
 */
export function cardFeeTerms(
  invoice: Pick<Invoice, "customer_id" | "currency">,
): CardFeeTerms | null {
  if (!isCardFeeOn() || checkoutPaymentMethodTypes(invoice.currency).length > 1) return null;
  const settings = getAllSettings();
  const percent = readPercent(settings.card_fee_percent);
  const customer = getDb()
    .query("SELECT country, state FROM customers WHERE id = ?")
    .get(invoice.customer_id) as Place | null;
  const rules = cardFeeRules(businessPlace(settings), customer ?? {});
  if (!percent || !rules || !confirmedFor(settings) || !settings.company_name?.trim()) return null;
  if (rules.cards === "all" && !hasFreeWay(settings)) return null;
  const { limit, ...terms } = rules;
  return { ...terms, percent: Math.min(percent, limit) };
}

/**
 * The fee on an amount, both in the smallest unit as Stripe takes them. It is
 * rounded down to what the currency can be paid in.
 */
export function cardFeeOn(stripeAmount: number, percent: number, currency: string): number {
  // In hundredths of a percent, so that no fraction gets lost on the way.
  const fee = Math.floor((stripeAmount * Math.round(percent * 100)) / 10000);
  return fee - (fee % stripeAmountStep(currency));
}

/** What the page of an invoice says about the card fee before anybody clicks. */
export interface CardFeeNotice extends CardFeeTerms {
  /** What is paid on the invoice, the highest fee on it and both together. */
  amount: number;
  fee: number;
  total: number;
  /** `amount` in the smallest unit, for Stripe's card form. */
  stripe_amount: number;
  publishable_key: string;
}

export function cardFeeNotice(
  invoice: Pick<Invoice, "id" | "customer_id" | "currency">,
): CardFeeNotice | null {
  const terms = cardFeeTerms(invoice);
  if (!terms) return null;
  const { currency } = invoice;
  const { open, reduced } = toPay(invoice.id);
  const stripeAmount = toStripeAmount(reduced ?? open, currency);
  const fee = cardFeeOn(stripeAmount, terms.percent, currency);
  if (fee <= 0) return null;
  return {
    ...terms,
    amount: fromStripeAmount(stripeAmount, currency),
    fee: fromStripeAmount(fee, currency),
    total: fromStripeAmount(stripeAmount + fee, currency),
    stripe_amount: stripeAmount,
    publishable_key: stripePublishableKey(),
  };
}

/** What a business gives back of the card fee when it refunds a credit note. */
export interface CardFeeRefund {
  /** The whole fee that was paid on the credit note's invoice. */
  fee: number;
  /** The part of it that goes back with this credit note. */
  share: number;
}

/**
 * The part of a card fee that goes back with a credit note: all of it for what
 * was paid by card, else the same share. The card networks want that. It is
 * rounded up, and all credit notes of an invoice together never give back more
 * than the fee.
 */
export function cardFeeRefund(
  creditNote: Pick<
    Invoice,
    "id" | "type" | "status" | "total" | "currency" | "reference_invoice_id" | "created_at"
  >,
): CardFeeRefund | null {
  const { reference_invoice_id: invoiceId, currency } = creditNote;
  if (creditNote.type !== "credit_note" || creditNote.status === "voided" || !invoiceId)
    return null;
  const paid = getDb()
    .query(
      `SELECT COALESCE(SUM(amount), 0) AS amount, COALESCE(SUM(surcharge_amount), 0) AS fee
       FROM payments WHERE invoice_id = ? AND surcharge_amount > 0`,
    )
    .get(invoiceId) as { amount: number; fee: number };
  if (paid.fee <= 0) return null;
  const { before } = getDb()
    .query(
      `SELECT COALESCE(SUM(-cn.total), 0) AS before FROM invoices cn
       WHERE cn.reference_invoice_id = ?1 AND cn.type = 'credit_note' AND cn.deleted_at IS NULL
         AND cn.status NOT IN ('draft', 'voided')
         AND cn.rowid < (SELECT rowid FROM invoices WHERE id = ?2)`,
    )
    .get(invoiceId, creditNote.id) as { before: number };
  const fee = toStripeAmount(paid.fee, currency);
  const step = stripeAmountStep(currency);
  /** The part of the fee that has gone back once `credited` was refunded. */
  const back = (credited: number) => {
    const part = Math.min(1, credited / paid.amount);
    // Less a trace, so that 0.1 + 0.2 doesn't round up by one more.
    return Math.min(fee, Math.ceil((fee * part) / step - 1e-6) * step);
  };
  const share = back(before - creditNote.total) - back(before);
  return { fee: paid.fee, share: fromStripeAmount(share, currency) };
}
