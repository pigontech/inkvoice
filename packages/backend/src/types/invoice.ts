import type { LineKind } from "../utils/line-kinds";
import type { TaxRounding, TaxSummaryRow } from "../utils/tax-calculator";
import type { CustomFieldValues } from "./custom-field";

export type InvoiceType = "invoice" | "credit_note";

/**
 * Why the business gave up on what is open: a "small_difference" (bank fees,
 * rounding) counts as settled, a "bad_debt" is still owed.
 */
export type WriteOffKind = "small_difference" | "bad_debt";

export interface WriteOff {
  kind: WriteOffKind;
  /** The day it counts from, ISO date. */
  date: string;
  /** In the invoice's currency. */
  amount: number;
  note: string | null;
}

/**
 * The early-payment discount an invoice offers its customer: what the invoice
 * says, which stays as it was issued, and what that comes to now. A draft has
 * the one it would get.
 */
export interface DiscountOffer {
  /** The last day of the offer, ISO date. */
  until: string;
  /** What was open when the invoice was issued, and what to pay with the discount. */
  full_amount: number;
  reduced_amount: number;
  /** What settles the invoice until that day: what is open now, less what is left of the discount. */
  to_pay: number;
  /** Whether that day is not over yet where the business is. */
  running: boolean;
}

/** What an invoice bills, which one from France has to say. */
export type OperationKind = "services" | "goods" | "both";

export interface Invoice {
  id: string;
  invoice_number: string;
  customer_id: string;
  status: InvoiceStatus;
  type: InvoiceType;
  reference_invoice_id: string | null;
  issue_date: string;
  due_date: string | null;
  /** Date of supply (Leistungsdatum, EN 16931 BT-72), ISO date. */
  service_date: string | null;
  /** Service period (EN 16931 BG-14), ISO dates; both set or both null. */
  service_period_start: string | null;
  service_period_end: string | null;
  subtotal: number;
  tax_total: number;
  discount_type: string | null;
  discount_value: number;
  discount_amount: number;
  /** Early-payment (cash) discount offer; null when not offered. */
  cash_discount_type: string | null;
  cash_discount_value: number;
  /** Discount valid for this many days after `issue_date`; 0 disables it. */
  cash_discount_days: number;
  /** Amount actually given up via the early-payment discount. */
  cash_discount_applied: number;
  /** The offer as it was issued (see `DiscountOffer`); null when it makes none. */
  discount_offer_until: string | null;
  discount_offer_full: number | null;
  discount_offer_reduced: number | null;
  /** What was written off; null, and an amount of 0, when nothing was. */
  write_off_kind: WriteOffKind | null;
  written_off_at: string | null;
  written_off_amount: number;
  write_off_note: string | null;
  /** Since when the customer contests the invoice (ISO date), null when they don't. */
  disputed_at: string | null;
  dispute_note: string | null;
  /** On a credit note: what went back to the customer, and the day it did (ISO date). */
  refunded_amount: number;
  refunded_on: string | null;
  /** How it went back, as payments have it. Null when nobody said it. */
  refund_method: string | null;
  total: number;
  amount_paid: number;
  notes: string | null;
  payment_terms: string | null;
  currency: string;
  /** Base-currency units per 1 unit of `currency`, frozen at issue. 1 = same as base. */
  exchange_rate: number;
  prices_include_tax: number;
  /** How the tax was rounded: once per rate, or on every line as before that. */
  tax_rounding: TaxRounding;
  share_token: string | null;
  /** First/most-recent time a client opened the public share link. */
  first_viewed_at: string | null;
  last_viewed_at: string | null;
  is_published: number;
  /** When its public link was taken back; null while it has one or never had. */
  unpublished_at: string | null;
  locale: string | null;
  /** The language it went out in, 'none' when that was before documents had one; null until then. */
  issued_locale: string | null;
  /** 1 when that was the workspace's language, as neither it nor the customer had one. */
  issued_locale_is_region: number;
  /** Whether its texts are Markdown (0 or 1), as Settings had it when it went out; null until then. */
  markdown: number | null;
  /** What it bills. Only for a business in France; a draft without it goes by the settings. */
  operation_kind: OperationKind | null;
  /** The French notes it was issued with, as JSON (see french-notes.ts); null for none. */
  french_notes: string | null;
  template_id: string | null;
  /** The customer's addresses picked for this invoice; null means the main one. */
  email_to: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export type InvoiceStatus =
  | "draft"
  | "sent"
  | "paid"
  | "partially_paid"
  | "overdue"
  | "written_off"
  | "voided"
  | "complete";

export interface InvoiceItem {
  id: string;
  invoice_id: string;
  kind: LineKind;
  product_id: string | null;
  description: string;
  quantity: number;
  unit_price: number;
  unit: string;
  /** The line's tax definition; a combined tax for a line with several taxes. */
  tax_id: string | null;
  /** The line's rate; for a combined tax, the sum of its parts. */
  tax_rate: number;
  /** The line's tax; for a combined tax, the sum of its parts. */
  tax_amount: number;
  line_total: number;
  sort_order: number;
  /** 1 for a late fee that was added because the invoice was overdue. */
  is_late_fee: number;
  created_at: string;
  /** Every tax on the line (set on lines getInvoice returns). */
  taxes?: LineTax[];
}

/**
 * One tax on a document line: a part of its combined tax, or its one tax.
 * A combined tax's parts are stored with the line, as its rate is.
 */
export interface LineTax {
  /** The tax definition; null for a line taxed at a rate without one. */
  tax_id: string | null;
  /** The definition's name, or the one the part was stored with. */
  tax_name: string | null;
  tax_rate: number;
  tax_amount: number;
}

/** One source invoice merged into a consolidated invoice. */
export interface InvoiceConsolidationSource {
  id: string;
  invoice_number: string;
  issue_date: string;
  service_date: string | null;
  service_period_start: string | null;
  service_period_end: string | null;
  subtotal: number;
  total: number;
  items: (InvoiceItem & CustomFieldValues)[];
}

/** Present on an invoice that is the product of consolidating several drafts. */
export interface InvoiceConsolidation {
  group_id: string;
  name: string;
  sources: InvoiceConsolidationSource[];
}

/** An invoice as the API returns it, with its write-off in one piece. Its offer is in `DiscountOffer`. */
export type WithWriteOff<T extends Invoice = Invoice> = Omit<
  T,
  | "write_off_kind"
  | "written_off_at"
  | "written_off_amount"
  | "write_off_note"
  | "discount_offer_until"
  | "discount_offer_full"
  | "discount_offer_reduced"
  | "french_notes"
> & { write_off: WriteOff | null };

export interface InvoiceWithItems extends WithWriteOff, CustomFieldValues {
  items: (InvoiceItem & { taxes: LineTax[] } & CustomFieldValues)[];
  /** The tax rows of the totals: one per tax, after the document discount. */
  tax_summary: TaxSummaryRow[];
  /** Free-form tag names attached to this invoice. */
  tags: string[];
  /** Set when this invoice was produced by consolidating several drafts. */
  consolidation?: InvoiceConsolidation;
  /** The invoice this draft was merged into, unless that is in the trash. */
  merged_into: { id: string; invoice_number: string } | null;
  /**
   * The total less payments, early-payment discount, a small difference written
   * off and issued credit notes (see `openAmount`).
   */
  open_amount: number;
  /** The early-payment discount it offers, null for none. */
  discount_offer: DiscountOffer | null;
  /** What marking a credit note as paid now records as paid back (see `refundableAmount`). */
  refundable_amount: number;
  /** The number of the invoice a credit note corrects. */
  reference_invoice_number: string | null;
  /** Who its emails go to (see `invoiceRecipients`). */
  recipients: string[];
  customer?: {
    id: string;
    name: string;
    email: string | null;
    language?: string | null;
  };
}
