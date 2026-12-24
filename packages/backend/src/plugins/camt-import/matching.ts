// Which invoice a booking is for. The strict match is booked by itself: the
// booking names the invoice, the currency agrees, and the amount is what the
// invoice has left open, or the reduced amount it offers until its last day
// for paying early. Everything looser is only a suggestion.

import { getDb } from "../../database/connection";
import { toPay } from "../../services/discount-offer";
import { OPEN_AMOUNT } from "../../services/open-amount";
import { round2 } from "../../utils/currency";

export interface PayableInvoice {
  id: string;
  invoice_number: string;
  customer_id: string;
  customer_name: string | null;
  contact_person: string | null;
  issue_date: string;
  due_date: string | null;
  currency: string;
  balance: number;
  discount_offer_until: string | null;
}

/** What is known of a booking for finding its invoice. */
export interface Payment {
  /** The texts that may name an invoice. */
  texts: string[];
  /** The name of who paid. */
  name: string | null;
  amount: number;
  currency: string;
  date: string;
}

/** The most parts an invoice number has, as RE-2026-0001 has three. */
const MAX_NUMBER_PARTS = 8;

/** The letters and digits of a text, part by part: "RE-2026-0001," has RE, 2026 and 0001. */
const partsOf = (text: string) => [...text.matchAll(/[\p{L}\p{N}]+/gu)];

/** Part `from` to part `to` of a text with what is between them, as a lookup key. */
function keyOf(text: string, parts: RegExpExecArray[], from = 0, to = parts.length - 1): string {
  return text.slice(parts[from].index, parts[to].index + parts[to][0].length).toUpperCase();
}

export type InvoicesByNumber = Map<string, PayableInvoice>;

/** The invoices a booking could pay (neither draft, voided nor complete), by number. */
export function payableInvoices(): InvoicesByNumber {
  const rows = getDb()
    .query(
      `SELECT i.id, i.invoice_number, i.customer_id, c.name AS customer_name, c.contact_person,
              i.issue_date, i.due_date, i.currency, ${OPEN_AMOUNT} AS balance,
              i.discount_offer_until
       FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
       WHERE i.deleted_at IS NULL AND i.status NOT IN ('draft', 'voided', 'complete')
         AND (i.type = 'invoice' OR i.type IS NULL)`,
    )
    .all() as PayableInvoice[];
  const byNumber: InvoicesByNumber = new Map();
  for (const invoice of rows) {
    const parts = partsOf(invoice.invoice_number);
    if (parts.length) byNumber.set(keyOf(invoice.invoice_number, parts), invoice);
  }
  return byNumber;
}

/** The invoices whose number stands anywhere in the texts, as "Rechnung:RE-2026-0001, danke". */
export function namedInvoices(texts: string[], invoices: InvoicesByNumber): PayableInvoice[] {
  const named = new Set<PayableInvoice>();
  for (const text of texts) {
    const parts = partsOf(text);
    for (let from = 0; from < parts.length; from++) {
      // The longest number first, so RE-2026-1 isn't read as 2026-1.
      for (let to = Math.min(from + MAX_NUMBER_PARTS, parts.length) - 1; to >= from; to--) {
        const invoice = invoices.get(keyOf(text, parts, from, to));
        if (!invoice) continue;
        named.add(invoice);
        from = to;
        break;
      }
    }
  }
  return [...named];
}

const same = (a: number, b: number) => Math.abs(round2(a) - b) < 0.005;

/**
 * Whether the booking is the reduced amount an invoice offered its customer
 * for paying early, booked by the bank on the last day at the latest.
 */
export function takesDiscount(invoice: PayableInvoice, payment: Payment): boolean {
  const { discount_offer_until: until, balance } = invoice;
  if (!until || until < payment.date || balance <= payment.amount) return false;
  const { reduced } = toPay(invoice.id, payment.date);
  return reduced !== null && same(payment.amount, reduced);
}

export const settles = (invoice: PayableInvoice, payment: Payment): boolean =>
  same(payment.amount, invoice.balance) || takesDiscount(invoice, payment);

// ---- Suggestions ---------------------------------------------------------

/** Why an invoice is suggested, best first. The app has its own words for each. */
export type SuggestionReason = "number" | "customer" | "amount";

export interface Suggestion {
  reason: SuggestionReason;
  invoices: { id: string; amount: number }[];
}

/** Words that say what kind of company it is, which banks and people leave out. */
const LEGAL_FORMS = new Set(
  "gmbh ag kg ohg ug gbr mbh ev ek se ltd limited llc llp inc corp co plc sarl sas sasu sa eurl srl sl slu sti ltdsti as bv nv und and et ve y the".split(
    " ",
  ),
);

/** The words of a name as banks write it: "Müller & Söhne GmbH" and "MUELLER SOEHNE" are the same. */
const nameWords = (text: string): string[] =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll("ı", "i")
    .replaceAll("ß", "ss")
    .replace(/[.']/g, "")
    .replace(/([aou])e/g, "$1")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1 && !LEGAL_FORMS.has(word));

/** Whether a booking has the whole name of the customer, or of the person to ask there. */
function namesCustomer(words: Set<string>, invoice: PayableInvoice): boolean {
  return [invoice.customer_name, invoice.contact_person].some((name) => {
    const own = nameWords(name ?? "");
    return own.length > 0 && own.some((w) => w.length > 2) && own.every((w) => words.has(w));
  });
}

const daysApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;

/** The invoice whose due date is nearest to the day of the payment, the older one first. */
const nearest = (invoices: PayableInvoice[], date: string): PayableInvoice | undefined =>
  invoices.toSorted(
    (a, b) =>
      daysApart(a.due_date ?? a.issue_date, date) - daysApart(b.due_date ?? b.issue_date, date) ||
      a.issue_date.localeCompare(b.issue_date),
  )[0];

/** What an open booking may be for, or null when nothing fits. */
export function suggestFor(payment: Payment, invoices: InvoicesByNumber): Suggestion | null {
  const texts = payment.name ? [...payment.texts, payment.name] : payment.texts;
  const payable = (invoice: PayableInvoice) =>
    invoice.currency === payment.currency && invoice.balance > 0;

  const mentioned = namedInvoices(texts, invoices);
  const named = mentioned.filter(payable);
  // It names an invoice that is paid already, so it is for no other.
  if (mentioned.length && !named.length) return null;
  const fits = named.filter((invoice) => settles(invoice, payment));
  if (named.length) {
    // One transfer for everything it names, or for the one with this amount.
    const oneCustomer = new Set(named.map((invoice) => invoice.customer_id)).size === 1;
    const all = round2(named.reduce((sum, invoice) => sum + invoice.balance, 0));
    if (named.length > 1 && oneCustomer && same(payment.amount, all)) {
      return {
        reason: "number",
        invoices: named.map(({ id, balance }) => ({ id, amount: balance })),
      };
    }
    const invoice = nearest(fits.length ? fits : named, payment.date)!;
    return { reason: "number", invoices: [{ id: invoice.id, amount: round2(payment.amount) }] };
  }

  const fitting = [...invoices.values()].filter(
    (invoice) => payable(invoice) && settles(invoice, payment),
  );
  const words = new Set(texts.flatMap(nameWords));
  const known = fitting.filter((invoice) => namesCustomer(words, invoice));
  const invoice = nearest(known, payment.date) ?? nearest(fitting, payment.date);
  if (!invoice) return null;
  return {
    reason: known.length ? "customer" : "amount",
    invoices: [{ id: invoice.id, amount: round2(payment.amount) }],
  };
}
