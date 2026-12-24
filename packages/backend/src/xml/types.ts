import type { FrenchDetails } from "../services/french-notes";
import type { DocumentLanguage } from "../utils/tax-name";

/** Structured invoice data DTO for XML generation */
export interface XmlInvoiceData {
  invoice_number: string;
  issue_date: string;
  due_date: string | null;
  /** Actual delivery date (BT-72), the date of supply; ISO date. */
  service_date?: string | null;
  /** Invoicing period (BG-14: BT-73 start, BT-74 end); ISO dates. */
  service_period?: { start: string; end: string } | null;
  currency: string;
  /** What the paper of this document is in, German when it is from before 0.9.0. */
  language: DocumentLanguage;
  /** What its amounts and dates are written in; null leaves that to the formats below. */
  locale: string | null;
  /** Number format preference from workspace settings (e.g. "1.000,00"). */
  number_format?: string | null;
  /** Date format preference from workspace settings (e.g. "DD.MM.YYYY"). */
  date_format?: string | null;
  type: "invoice" | "credit_note";
  notes: string | null;
  /** With the offer of an early-payment discount, in the words of the paper. */
  payment_terms: string | null;
  /** That offer as data. */
  early_payment?: XmlEarlyPayment | null;

  subtotal: number;
  tax_total: number;
  discount_amount: number;
  total: number;
  /** The unit prices were worked out from prices including tax (how the PDF writes them). */
  prices_include_tax?: boolean;
  /**
   * The invoice went out before 0.9.0 and stays as it was: its PDF is in German
   * and writes 6.5 whatever the customer's language is, and its sentence for a
   * small business is the old one.
   */
  before_0_9?: boolean;
  /** Paid up to the invoice date (BT-113): taken off what the document asks for. */
  prepaid_amount?: number;

  /** EU VAT category for the whole document (overrides per-line when set). */
  document_category_code?: string;
  /** True when the seller is a German Kleinunternehmer (§ 19 UStG). */
  kleinunternehmer?: boolean;
  /** True when the seller is a French franchise en base (art. 293 B CGI). */
  franchise_fr?: boolean;
  /** The notes and the kind of operation that an invoice from France has to have. */
  french?: FrenchDetails | null;
  /** Euro per unit of `currency`, on an invoice from France in another currency; null when nobody set a rate. */
  euro_rate?: number | null;
  /** True when the France network is enabled (drives FR-specific validation). */
  france_enabled?: boolean;

  supplier: {
    name: string;
    email: string | null;
    phone: string | null;
    address: string | null;
    street: string | null;
    city: string | null;
    postal_code: string | null;
    /** ISO 3166-1 alpha-2, e.g. "DE". */
    country: string | null;
    /** USt-IdNr (VAT id). */
    tax_id: string | null;
    /** German Steuernummer (tax number; not the USt-IdNr). */
    tax_number: string | null;
    /** "Tax label" in Settings, "Tax" until someone changes it. */
    tax_label?: string | null;
    bank_details: string | null;
    /** IBAN for SEPA credit transfer (payment instructions, BG-16/BG-17). */
    iban?: string | null;
    bic?: string | null;
    account_holder?: string | null;
    peppol_endpoint_id: string | null;
    /** The EAS code, without which the endpoint ID stays out of the document. */
    peppol_scheme_id: string | null;
    /** French SIREN (9 digits), legal registration BT-30, ICD scheme "0002". */
    siren?: string | null;
  };

  customer: {
    name: string;
    email: string | null;
    phone: string | null;
    address_line1: string | null;
    address_line2: string | null;
    city: string | null;
    state: string | null;
    postal_code: string | null;
    country: string | null;
    tax_id: string | null;
    tax_number: string | null;
    einvoice_format: string | null;
    /** German Leitweg-ID for B2G (schemeID "0204"). */
    leitweg_id: string | null;
    einvoice_receiver_id: string | null;
    /** The EAS code. Null when the scheme isn't known: then the ID stays out of the document. */
    einvoice_receiver_scheme: string | null;
    /** French SIREN (9 digits), legal registration BT-47, ICD scheme "0002". */
    siren: string | null;
    /** French SIRET (14 digits), buyer identifier BT-46, ICD scheme "0009". */
    siret: string | null;
  };

  /** Number and date of the invoice a credit note corrects (BT-25/BT-26). */
  preceding_invoice?: { number: string; issue_date: string | null } | null;

  items: XmlLineItem[];
  /** The headings, texts and subtotals between the items, absent when there are none. */
  between?: XmlOtherLine[];
  tax_breakdown: XmlTaxBreakdown[];
}

export interface XmlEarlyPayment {
  /** The sentence on the paper. */
  text: string;
  /** Days after the invoice date; `until` is the last day. */
  days: number;
  until: string;
  /** Null for a fixed amount. */
  percentage: number | null;
  full_amount: number;
  reduced_amount: number;
}

export interface XmlLineItem {
  id: string;
  description: string;
  quantity: number;
  unit_price: number;
  unit: string;
  line_total: number;
  tax_rate: number;
  tax_amount: number;
  tax_category_code: string;
  /** Name of the tax definition (used as the VAT exemption reason for "E"). */
  tax_name?: string | null;
  /**
   * How many taxes the line carries, when more than one (a combined tax such
   * as GST + QST). EN 16931 allows one VAT rate per line, so such an invoice
   * can't be an e-invoice (see combinedTaxIssue).
   */
  tax_count?: number;
}

export interface XmlOtherLine {
  kind: "text" | "heading" | "subtotal";
  text: string;
  /** How many items stand above it. */
  after: number;
  /** What a subtotal comes to. */
  amount?: number;
}

export interface XmlTaxBreakdown {
  tax_name: string;
  tax_rate: number;
  category_code: string;
  taxable_amount: number;
  tax_amount: number;
}
