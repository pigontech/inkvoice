export interface Customer {
  id: string;
  name: string;
  /** The person to address at a customer that is a company; printed under the name. */
  contact_person: string | null;
  email: string | null;
  /** More addresses, such as its departments', separated by commas. */
  extra_emails: string | null;
  phone: string | null;
  address_line1: string | null;
  address_line2: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  country: string | null;
  tax_id: string | null;
  /** German Steuernummer (tax number; not the USt-IdNr). */
  tax_number: string | null;
  /** Per-customer e-invoice format override (zugferd | xrechnung | peppol | auto). */
  einvoice_format: string | null;
  /** German Leitweg-ID for B2G e-invoices (schemeID "0204"). */
  leitweg_id: string | null;
  /** PEPPOL/e-invoice receiver endpoint id. */
  einvoice_receiver_id: string | null;
  /** PEPPOL/e-invoice receiver scheme (an EAS code, e.g. 9930 for a German VAT ID). */
  einvoice_receiver_scheme: string | null;
  /** French SIREN (9 digits), used for e-invoice delivery on the Annuaire. */
  siren: string | null;
  /** French SIRET (14 digits), optional establishment id. */
  siret: string | null;
  notes: string | null;
  /** BCP 47 tag (e.g. "en-US", "tr-TR"); when set, PDFs render in this locale. */
  language: string | null;
  /** Optional template override; used when an invoice/quote has no template_id set. */
  default_template_id: string | null;
  /** Default currency for this customer's invoices (null = business currency). */
  currency: string | null;
  /** When true, the customer can view their invoices via a per-customer portal URL. */
  portal_enabled: number;
  /** 0 leaves the customer out of the statements that go out on a schedule. */
  statement_auto: number;
  /** The addresses statements go to, separated by commas; null means the main one. */
  statement_to: string | null;
  /** Where their own invoice sequence goes on, as the number it makes ("AWC-1274"). */
  invoice_number_start: string | null;
  created_at: string;
  updated_at: string;
}
