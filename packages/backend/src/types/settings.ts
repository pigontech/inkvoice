export interface Settings {
  company_name: string;
  company_email: string;
  company_phone: string;
  /**
   * Typed address text that documents print instead of the address fields
   * below. Empty: they print the fields (utils/company-details.ts).
   */
  company_address: string;
  company_street?: string;
  company_postal_code?: string;
  company_city?: string;
  /** State or province, for countries that write one in addresses. */
  company_state?: string;
  /** ISO 3166-1 alpha-2. */
  company_country?: string;
  /** VAT ID; outside the EU, the business tax ID. */
  company_tax_id: string;
  /** The tax office's number (Steuernummer), for e-invoices without a VAT ID. */
  company_tax_number?: string;
  /**
   * Typed bank text that documents print instead of the bank fields below;
   * multiline, rendered as HTML line breaks in PDF templates.
   */
  company_bank_details?: string;
  /** Structured bank details: the printed bank block, e-invoices and the EPC/SEPA QR code. */
  company_iban?: string;
  company_bic?: string;
  company_bank_name?: string;
  /** Account holder, when it differs from company_name. */
  company_account_holder?: string;
  company_logo: string;
  currency: string;
  tax_label: string;
  invoice_number_pattern: string;
  quote_number_pattern: string;
  proforma_number_pattern: string;
  credit_note_number_pattern: string;
  default_payment_terms: string;
  default_notes: string;
  /** Days a new quote is valid from its issue date; empty for no end date. */
  default_quote_validity_days?: string;
  /** The note a new quote starts with. */
  default_quote_notes?: string;
  locale: string;
  /** Month (1-12) the fiscal year starts; defaults to "1" (January). */
  fiscal_year_start_month?: string;
}

export interface TaxDefinition {
  id: string;
  name: string;
  /** For a combined tax, the sum of its parts' rates. */
  rate: number;
  description: string | null;
  category_code: string;
  vendor_tax_id: string | null;
  is_default: number;
  is_active: number;
  created_at: string;
}

/** A tax that is part of a combined tax. */
export interface TaxComponent {
  id: string;
  name: string;
  rate: number;
  category_code: string;
}

/** A tax definition as the API lists it; `components` is empty unless it is a combined tax. */
export interface TaxDefinitionWithComponents extends TaxDefinition {
  components: TaxComponent[];
}

export interface Template {
  id: string;
  name: string;
  description: string | null;
  html_content: string;
  css_content: string | null;
  type: string;
  is_default: number;
  source_url: string | null;
  manifest_url: string | null;
  sha256_hash: string | null;
  file_size: number | null;
  installed_at: string | null;
  created_at: string;
  updated_at: string;
}
