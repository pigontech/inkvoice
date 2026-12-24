import type { LineKind } from "../utils/line-kinds";
import type { TaxSummaryRow } from "../utils/tax-calculator";
import type { CustomFieldValues } from "./custom-field";
import type { LineTax } from "./invoice";

export type QuoteStatus = "draft" | "sent" | "accepted" | "rejected" | "expired" | "converted";

/** What a row of the quotes is: an offer, or a pro forma invoice, which asks for payment. */
export type QuoteKind = "quote" | "proforma";

export interface Quote {
  id: string;
  kind: QuoteKind;
  /** The quote a pro forma invoice was made from. */
  from_quote_id: string | null;
  quote_number: string;
  customer_id: string;
  status: QuoteStatus;
  issue_date: string;
  valid_until: string | null;
  subtotal: number;
  tax_total: number;
  discount_type: string | null;
  discount_value: number;
  discount_amount: number;
  total: number;
  notes: string | null;
  currency: string;
  share_token: string | null;
  is_published: number;
  converted_invoice_id: string | null;
  locale: string | null;
  /** The language it went out in, 'none' when that was before documents had one; null until then. */
  issued_locale: string | null;
  /** 1 when that was the workspace's language, as neither it nor the customer had one. */
  issued_locale_is_region: number;
  /** Whether its texts are Markdown (0 or 1), as Settings had it when it went out; null until then. */
  markdown: number | null;
  template_id: string | null;
  /** Entered prices include tax; lines are stored net (as on invoices). */
  prices_include_tax: number;
  /** Date of supply: one date and/or a period, carried to the invoice. */
  service_date: string | null;
  service_period_start: string | null;
  service_period_end: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  /** When it last went to the customer. */
  sent_at: string | null;
  /** The To and CC addresses of that email, separated by commas; null when it went without one. */
  sent_to: string | null;
}

export interface QuoteItem {
  id: string;
  quote_id: string;
  kind: LineKind;
  product_id: string | null;
  description: string;
  quantity: number;
  unit_price: number;
  unit: string;
  tax_id: string | null;
  tax_rate: number;
  tax_amount: number;
  line_total: number;
  sort_order: number;
  /** An option: only in the totals once it is chosen (0 or 1). */
  is_optional: number;
  /** Whether it was chosen when the quote was accepted (0 or 1). */
  is_selected: number;
  created_at: string;
  /** Every tax on the line (set on lines getQuote returns). */
  taxes?: LineTax[];
}

export type RelatedQuote = Pick<Quote, "id" | "quote_number" | "status">;

export interface QuoteWithItems extends Quote, CustomFieldValues {
  items: (QuoteItem & { taxes: LineTax[] } & CustomFieldValues)[];
  /** The tax rows of the totals: one per tax, after the document discount. */
  tax_summary: TaxSummaryRow[];
  /** What it comes to with every option, as long as none could be chosen yet; else null. */
  total_with_options: number | null;
  /** The quote a pro forma invoice was made from. */
  from_quote: RelatedQuote | null;
  /** The pro forma invoices that were made from a quote, the oldest first. */
  proformas: RelatedQuote[];
  tags: string[];
  customer?: {
    id: string;
    name: string;
    email: string | null;
    language?: string | null;
  };
}
