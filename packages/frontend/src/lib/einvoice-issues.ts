import type { TFunction } from "@/i18n";

/** A validation issue from the e-invoice emit and check endpoints. */
export interface EinvoiceIssue {
  severity: string;
  code: string;
  /** English text from the API. */
  message: string;
  /** The values quoted in `message`. */
  params?: Record<string, string>;
}

/** The issues that stop an e-invoice from being made at all; the others only warn. */
const REFUSALS = new Set(["multiple_taxes_per_line", "vat_rounding", "vat_rounding_credit_note"]);

export const isEinvoiceRefusal = (code: string | null | undefined): boolean =>
  !!code && REFUSALS.has(code);

/**
 * The issue in the UI language (`einvoice.issue.<code>`), or the API's
 * English message for a code the app has no translation for.
 */
export function einvoiceIssueText(issue: EinvoiceIssue, t: TFunction): string {
  const key = `einvoice.issue.${issue.code}`;
  const text = t(key, issue.params);
  return text === key ? issue.message : text;
}

/** Where in the app something is entered: a tab of the settings, or the customer's page. */
type Place = "business" | "einvoicing" | "peppol" | "tax" | "customer";

/** The issues that are put right somewhere else than on the invoice. */
const PLACES: Record<Place, string[]> = {
  business: [
    "seller_name",
    "seller_address",
    "seller_country",
    "seller_vat_id",
    "seller_vat_format",
    "seller_tax_number_format",
    "seller_tax_registration",
    "not_subject_tax_number",
    "payment_iban",
    "xr_seller_city_postcode",
    "xr_seller_phone",
    "xr_seller_email",
    "peppol_seller_vat_id",
    "peppol_export_vat_id",
    "peppol_seller_postal_address",
    "peppol_seller_contact",
    "peppol_seller_phone",
    "peppol_seller_iban",
    "peppol_seller_iban_nl",
    "peppol_seller_cvr",
    "peppol_foretaksregisteret",
    "fr_seller_address",
  ],
  einvoicing: ["kleinunternehmer_vat", "fr_notes", "fr_operation", "fr_seller_siren"],
  peppol: [
    "peppol_seller_id",
    "peppol_seller_scheme",
    "peppol_seller_id_format",
    "peppol_seller_kennitala",
  ],
  tax: ["tax_category"],
  customer: [
    "buyer_name",
    "buyer_address",
    "buyer_country",
    "buyer_vat_id",
    "buyer_vat_id_de",
    "buyer_siren_fr",
    "buyer_scheme_missing",
    "buyer_scheme_unknown",
    "buyer_receiver_id",
    "xr_buyer_city_postcode",
    "xr_buyer_address",
    "xr_buyer_reference",
    "peppol_buyer_address",
    "peppol_buyer_scheme",
    "peppol_buyer_id_format",
    "peppol_buyer_vat_id",
    "peppol_buyer_postal_address",
    "peppol_buyer_kennitala",
    "fr_buyer_siret",
    "fr_buyer_address",
  ],
};

export function einvoiceIssuePlace(code: string): Place | null {
  const found = Object.entries(PLACES).find(([, codes]) => codes.includes(code));
  return (found?.[0] as Place) ?? null;
}
