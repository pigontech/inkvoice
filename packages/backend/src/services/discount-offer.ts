import { getDb } from "../database/connection";
import type { DiscountOffer, Invoice } from "../types/invoice";
import { cashDiscountDeadline, hasCashDiscount } from "../utils/cash-discount";
import { currencyDecimals, round2 } from "../utils/currency";
import { earliestTodayIn } from "../utils/date";
import {
  DOCUMENT_WORDS,
  documentLanguage,
  earlyPaymentOffer,
  type Formats,
  fill,
} from "./document-words";
import { creditedAmount, openAmount } from "./open-amount";
import { getSetting } from "./settings.service";

// The early-payment discount an invoice offers its customer. What the invoice
// says is what counts: the offer is stored when the invoice is issued, and the
// paper, the link, the emails, the e-invoice and every payment go by it. An
// invoice issued before 0.8.0 has none, as its customer was never told.

type OfferingInvoice = Pick<
  Invoice,
  | "id"
  | "type"
  | "status"
  | "issue_date"
  | "currency"
  | "total"
  | "amount_paid"
  | "write_off_kind"
  | "written_off_amount"
  | "cash_discount_type"
  | "cash_discount_value"
  | "cash_discount_days"
  | "cash_discount_applied"
  | "discount_offer_until"
  | "discount_offer_full"
  | "discount_offer_reduced"
>;

type Offer = Pick<DiscountOffer, "until" | "full_amount" | "reduced_amount">;

/** The day it is for the business: an offer lasts until its last day is over there. */
function businessToday(): string {
  return earliestTodayIn(getSetting("company_country"));
}

/** An amount the currency can be paid in. */
const payable = (amount: number, currency: string) =>
  currencyDecimals(currency) === 0 ? Math.round(amount) : round2(amount);

/**
 * The offer an invoice makes when it is issued on `today`. There is none on a
 * credit note, an invoice with a late fee, or after its last day. Belgium wants
 * VAT on the reduced price even when nobody takes the discount, which we can't
 * calculate, so a business there makes none.
 */
function offerAtIssue(invoice: OfferingInvoice, today: string): Offer | null {
  const { cash_discount_type: type, cash_discount_value: value } = invoice;
  const days = invoice.cash_discount_days;
  if (invoice.type === "credit_note" || !hasCashDiscount({ type, value, days })) return null;
  const until = cashDiscountDeadline(invoice.issue_date, days);
  if (until < today || getSetting("company_country")?.toUpperCase() === "BE") return null;
  if (
    getDb()
      .query("SELECT 1 FROM invoice_items WHERE invoice_id = ? AND is_late_fee = 1 LIMIT 1")
      .get(invoice.id)
  ) {
    return null;
  }

  const full = openAmount(invoice);
  const discount = type === "amount" ? value : round2((full * value) / 100);
  const reduced = payable(full - discount, invoice.currency);
  if (reduced <= 0 || reduced >= full) return null;
  return { until, full_amount: full, reduced_amount: reduced };
}

function storedOffer(invoice: OfferingInvoice): Offer | null {
  const {
    discount_offer_until: until,
    discount_offer_full: full_amount,
    discount_offer_reduced: reduced_amount,
  } = invoice;
  if (!until || full_amount === null || reduced_amount === null) return null;
  return { until, full_amount, reduced_amount };
}

const readInvoice = (id: string) =>
  getDb().query("SELECT * FROM invoices WHERE id = ?").get(id) as OfferingInvoice;

/** Stores the offer of an invoice that is being issued on `today`. */
export function storeDiscountOffer(invoiceId: string, today = businessToday()): void {
  const offer = offerAtIssue(readInvoice(invoiceId), today);
  getDb().run(
    `UPDATE invoices SET discount_offer_until = ?, discount_offer_full = ?,
       discount_offer_reduced = ? WHERE id = ?`,
    [offer?.until ?? null, offer?.full_amount ?? null, offer?.reduced_amount ?? null, invoiceId],
  );
}

/**
 * What is left of the discount on what is open. The customer owes what is
 * missing to the reduced amount the invoice names, whatever was paid already.
 * A credit note lowers both amounts in proportion; a fixed discount stays as
 * it is. Once taken, it is gone.
 */
function discountLeft(invoice: OfferingInvoice, offer: Offer, open: number): number {
  if (invoice.cash_discount_applied > 0) return 0;
  const discount = offer.full_amount - offer.reduced_amount;
  if (invoice.cash_discount_type === "amount") return Math.min(discount, open);
  const rest = Math.max(0, offer.full_amount - creditedAmount(invoice.id));
  const reduced = payable((offer.reduced_amount * rest) / offer.full_amount, invoice.currency);
  return Math.min(rest - reduced, open);
}

/** The offer of an invoice with what it comes to now; for a draft, the one it would get. */
export function discountOffer(invoice: OfferingInvoice): DiscountOffer | null {
  const today = businessToday();
  const offer = invoice.status === "draft" ? offerAtIssue(invoice, today) : storedOffer(invoice);
  if (!offer) return null;
  const open = openAmount(invoice);
  return {
    ...offer,
    to_pay: round2(open - discountLeft(invoice, offer, open)),
    running: today <= offer.until,
  };
}

/**
 * What is to be paid on an invoice, on a day or now: what is open, and while
 * its offer runs also the reduced amount that settles it, with the last day.
 * Whatever takes a payment asks this.
 */
export function toPay(
  invoice: OfferingInvoice | string,
  day?: string,
): { open: number; reduced: number | null; until: string | null } {
  const row = typeof invoice === "string" ? readInvoice(invoice) : invoice;
  const open = openAmount(row);
  const offer = row.status === "draft" ? null : discountOffer(row);
  const runs = offer && (day ? day <= offer.until : offer.running);
  if (!runs || offer.to_pay >= open) return { open, reduced: null, until: null };
  return { open, reduced: offer.to_pay, until: offer.until };
}

/**
 * The line an email about an invoice has while its offer runs: the sentence of
 * the paper, or once something was paid or credited, what the two amounts come
 * to now ("Early payment discount: 480.00 until 10 January 2027, then 500.00").
 */
export function offerLine(
  invoiceId: string,
  locale: string | null | undefined,
  formats: Formats,
): string | null {
  const invoice = readInvoice(invoiceId);
  // A draft that is about to go out gets its offer when it does.
  const offer = discountOffer(invoice);
  const open = openAmount(invoice);
  if (!offer?.running || offer.to_pay >= open) return null;
  if (open === offer.full_amount) return earlyPaymentOffer(invoice, offer, locale, formats);
  const words = DOCUMENT_WORDS[documentLanguage(locale)];
  const now = fill(words.early_payment_now, {
    date: formats.date(offer.until),
    reduced: formats.money(offer.to_pay),
    open: formats.money(open),
  });
  return `${words.early_payment_discount}${words.colon} ${now}`;
}
