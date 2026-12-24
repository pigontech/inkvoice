import type { XmlInvoiceData } from "../xml/types";
import { type EinvoiceIssue, warning } from "./einvoice-issue";

/** The VAT rates of the French rules (BR-FR-16). */
const FRENCH_RATES = [0, 0.9, 1.05, 1.75, 2.1, 5.5, 7, 8.5, 9.2, 9.6, 10, 13, 19.6, 20, 20.6];

/**
 * What a platform in France refuses in a file of a business there, by the rules
 * that FNFE-MPE publishes (version 1.4.0.04), on top of EN 16931. They only
 * warn: the file is a valid Factur-X without them. The rules a file of ours
 * can't break are left out.
 */
export function frenchChecks(data: XmlInvoiceData): EinvoiceIssue[] {
  const issues: EinvoiceIssue[] = [];
  const notes = data.french?.notes;
  if (!notes?.recovery_costs || !notes.late_payment || !notes.early_payment) {
    issues.push(
      warning(
        "fr_notes",
        "The notes on recovery costs, late payment and early payment are missing. Add them in Settings → E-invoicing. An invoice keeps the ones it was issued with. [BR-FR-05]",
      ),
    );
  }
  if (!data.french?.operation) {
    issues.push(
      warning(
        "fr_operation",
        "The invoice doesn't say whether it is for goods, services or both. Choose it in Settings → E-invoicing. [BR-FR-08]",
      ),
    );
  }
  if (!/^\d{9}$/.test(data.supplier.siren ?? "")) {
    issues.push(
      warning(
        "fr_seller_siren",
        "Your SIREN is missing or doesn't have 9 digits (Settings → E-invoicing). [BR-FR-10]",
      ),
    );
  }
  const { siren, siret } = data.customer;
  if (siret && !(/^\d{14}$/.test(siret) && siren && siret.startsWith(siren))) {
    issues.push(
      warning(
        "fr_buyer_siret",
        "The customer's SIRET needs 14 digits, and the first 9 are the SIREN, which has to be there as well. [BR-FR-09]",
      ),
    );
  }
  if (
    !data.supplier.email &&
    !(data.supplier.peppol_endpoint_id && data.supplier.peppol_scheme_id)
  ) {
    issues.push(
      warning(
        "fr_seller_address",
        "Your email address is missing (Settings → Business), so the e-invoice has no electronic address of yours. [BR-FR-13]",
      ),
    );
  }
  const { leitweg_id, einvoice_receiver_id, einvoice_receiver_scheme, email } = data.customer;
  if (!leitweg_id && !(einvoice_receiver_id && einvoice_receiver_scheme) && !email) {
    issues.push(
      warning(
        "fr_buyer_address",
        "The customer has no receiver ID with a scheme and no email address, so the e-invoice has no electronic address of theirs. [BR-FR-12]",
      ),
    );
  }
  if (!/^[A-Za-z0-9+\-_/]{1,35}$/.test(data.invoice_number)) {
    issues.push(
      warning(
        "fr_invoice_number",
        `The invoice number ${data.invoice_number} may only have letters, digits and + - _ /, at most 35 characters. [BR-FR-01, BR-FR-02]`,
        { number: data.invoice_number },
      ),
    );
  }
  const rate = data.tax_breakdown.find((t) => !FRENCH_RATES.includes(t.tax_rate));
  if (rate) {
    issues.push(
      warning("fr_vat_rate", `${rate.tax_rate}% is not a VAT rate of France. [BR-FR-16]`, {
        rate: String(rate.tax_rate),
      }),
    );
  }
  if (data.due_date && data.due_date < data.issue_date) {
    issues.push(warning("fr_due_date", "The due date is before the invoice date. [BR-FR-CO-07]"));
  }
  if (data.type === "credit_note" && !data.preceding_invoice?.issue_date) {
    issues.push(
      warning(
        "fr_credit_note",
        "A credit note has to name the invoice it corrects, with its date. Create it from that invoice. [BR-FR-CO-05]",
      ),
    );
  }
  if (data.currency !== "EUR" && !data.euro_rate) {
    issues.push(
      warning(
        "fr_euro_vat",
        "An invoice in another currency needs its VAT in euro as well. Inkvoice works it out when your reporting currency is the euro and the invoice has an exchange rate. [BR-FR-CO-12]",
      ),
    );
  }
  return issues;
}
