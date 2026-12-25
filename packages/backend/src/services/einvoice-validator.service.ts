import { round2 } from "../utils/currency";
import { hasValidCharacters, isEasCode, isPeppolCode } from "../utils/electronic-address";
import { hasVatIds, vatIdOf } from "../utils/tax-name";
import { percent, prepareEn16931 } from "../xml/en16931";
import { numberFits } from "../xml/fatturapa-text";
import type { XmlInvoiceData } from "../xml/types";
import { frenchChecks } from "./einvoice-french-checks";
import { type EinvoiceIssue, error, warning } from "./einvoice-issue";
import { peppolChecks, vatIdChecks } from "./einvoice-peppol-checks";

export type { EinvoiceIssue } from "./einvoice-issue";

/**
 * Business-rule validation of invoice data before it is emitted as an
 * e-invoice (XRechnung / ZUGFeRD). Structural EN 16931 checks (invoice number,
 * monetary sums, VAT categories); German specifics (USt-IdNr format,
 * Steuernummer, reverse charge) surface as errors/warnings. With `format`
 * "xrechnung-ubl" the XRechnung (BR-DE) requirements are checked too, with
 * "peppol" those of PEPPOL BIS Billing 3.0.
 */
export function validateEinvoice(data: XmlInvoiceData, format?: string): EinvoiceIssue[] {
  const issues: EinvoiceIssue[] = [];
  const cur = data.currency || "";

  // --- Mandatory values (§ 14 UStG) ---
  if (!data.invoice_number) {
    issues.push(error("invoice_number", "Rechnungsnummer (invoice number) is required."));
  }
  if (!data.issue_date) {
    issues.push(error("issue_date", "Invoice date is required."));
  }
  if (!data.supplier.name) {
    issues.push(error("seller_name", "Seller name is required."));
  }
  if (!data.customer.name) {
    issues.push(error("buyer_name", "Buyer name is required."));
  }
  const sellerAddr = [data.supplier.address, data.supplier.street, data.supplier.city].some(
    (v) => !!v,
  );
  if (!sellerAddr) {
    issues.push(error("seller_address", "Seller address is required (street, city)."));
  }
  const buyerAddr = [data.customer.address_line1, data.customer.city].some((v) => !!v);
  if (!buyerAddr) {
    issues.push(error("buyer_address", "Buyer address is required."));
  }

  // German specifics
  if ((data.supplier.country || "").toUpperCase() === "DE" && !data.supplier.tax_id) {
    issues.push(
      warning(
        "seller_vat_id",
        "USt-IdNr of the seller is missing (recommended for German invoices).",
      ),
    );
  }
  if (
    (data.supplier.country || "").toUpperCase() === "DE" &&
    data.supplier.tax_id &&
    !/^DE\d{9}$/.test(vatIdOf(data.supplier.tax_id, "DE") ?? "")
  ) {
    issues.push(
      error(
        "seller_vat_format",
        `USt-IdNr "${data.supplier.tax_id}" is not a valid German VAT ID (expected format DE123456789).`,
        { vat_id: data.supplier.tax_id },
      ),
    );
  }
  if (
    (data.supplier.country || "").toUpperCase() === "DE" &&
    data.supplier.tax_number &&
    !/^R\d{9}$/.test(data.supplier.tax_number.trim()) &&
    !/^\d{2,5}\/\d{3,7}\/\d{3,7}$/.test(data.supplier.tax_number.trim()) &&
    !/^\d{2,4}\s?\d{3}\s?\d{3}\s?\d{4}$/.test(data.supplier.tax_number.trim())
  ) {
    issues.push(
      warning(
        "seller_tax_number_format",
        `Steuernummer "${data.supplier.tax_number}" does not look like a German tax number (e.g. 12/345/67890).`,
        { tax_number: data.supplier.tax_number },
      ),
    );
  }

  // Buyer tax id for cross-border (reverse charge / intra-EU)
  const sellerCountry = (data.supplier.country || "").toUpperCase();
  const buyerCountry = (data.customer.country || "").toUpperCase();
  if (sellerCountry === "DE" && buyerCountry && buyerCountry !== "DE" && !data.customer.tax_id) {
    issues.push(
      warning(
        "buyer_vat_id",
        `Buyer is in ${buyerCountry}; for intra-community B2B supplies the buyer VAT ID is required (reverse charge, 0% VAT).`,
        { country: buyerCountry },
      ),
    );
  }
  if (sellerCountry === "DE" && buyerCountry === "DE" && !data.customer.tax_id) {
    issues.push(
      warning(
        "buyer_vat_id_de",
        "Buyer USt-IdNr is missing (helps your recipient process the e-invoice).",
      ),
    );
  }

  // French specifics (buyer SIREN mandatory for French recipients)
  if (
    data.france_enabled &&
    (data.customer.country || "").toUpperCase() === "FR" &&
    !data.customer.siren
  ) {
    issues.push(
      warning(
        "buyer_siren_fr",
        "Buyer SIREN is missing (required to deliver e-invoices to French businesses).",
      ),
    );
  }

  // Reverse charge / Kleinunternehmer — tax should be zero
  const anyVat = Math.abs(data.tax_total) > 0.004 || data.tax_breakdown.some((t) => t.tax_rate > 0);
  if (data.kleinunternehmer && anyVat) {
    issues.push(
      error(
        "kleinunternehmer_vat",
        "The seller is flagged as Kleinunternehmer (§ 19 UStG) but the invoice carries VAT.",
      ),
    );
  }
  if (data.franchise_fr && anyVat) {
    issues.push(
      error(
        "franchise_fr_vat",
        "The seller is flagged as franchise en base (art. 293 B CGI) but the invoice carries VAT.",
      ),
    );
  }
  if (data.document_category_code === "AE" && data.tax_total !== 0) {
    issues.push(
      error("reverse_charge_vat", "Reverse charge invoices must not charge VAT (use the 0% rate)."),
    );
  }

  // VAT categories must be valid EN 16931 values
  const validCategories = new Set(["S", "AA", "Z", "E", "AE", "K", "G", "O", "L", "M"]);
  for (const tax of data.tax_breakdown) {
    if (tax.category_code && !validCategories.has(tax.category_code.toUpperCase())) {
      issues.push(
        error(
          "tax_category",
          `Tax category "${tax.category_code}" is not a valid EN 16931 category (use S, AA, Z, E, AE, …).`,
          { category: tax.category_code },
        ),
      );
    }
  }

  // Monetary consistency (EN 16931: Tolerance)
  const expectedTaxable = data.subtotal - data.discount_amount;
  if (
    Math.abs(expectedTaxable) < 0.005 &&
    data.tax_breakdown.some((t) => Math.abs(t.taxable_amount) > 0.005)
  ) {
    issues.push(
      error("monetary_subtotal", "Tax basis from line items does not match the document subtotal."),
    );
  }
  const taxBreakdownSum = Number(
    data.tax_breakdown.reduce((s, t) => s + t.tax_amount, 0).toFixed(2),
  );
  if (Math.abs(taxBreakdownSum - data.tax_total) > 0.02) {
    issues.push(
      error(
        "monetary_tax",
        `Tax breakdown (${taxBreakdownSum.toFixed(2)}) does not match document tax total (${data.tax_total.toFixed(2)}).`,
        { breakdown: taxBreakdownSum.toFixed(2), tax_total: data.tax_total.toFixed(2) },
      ),
    );
  }
  const computedTotal = Number((expectedTaxable + data.tax_total).toFixed(2));
  if (Math.abs(computedTotal - data.total) > 0.02) {
    issues.push(
      error(
        "monetary_total",
        `Total (${data.total.toFixed(
          2,
        )}) does not equal taxable amount + tax (${computedTotal.toFixed(2)}).`,
        { total: data.total.toFixed(2), expected: computedTotal.toFixed(2) },
      ),
    );
  }

  // Currency
  if (!cur) {
    issues.push(error("currency", "Invoice currency is required."));
  }

  issues.push(...en16931Checks(data, format));
  issues.push(...receiverChecks(data, format));
  if (format === "xrechnung-ubl") issues.push(...xrechnungChecks(data));
  if (format === "zugferd" && sellerCountry === "FR") issues.push(...frenchChecks(data));
  // The rates of combined taxes are no VAT rates.
  if (format === "peppol" && !combinedTaxIssue(data)) {
    issues.push(...peppolChecks(data, prepareEn16931(data)));
  }

  return issues;
}

/**
 * The error for an invoice with lines that carry more than one tax (a
 * combined tax such as GST + QST), or null. Every e-invoice format allows one
 * VAT rate per line (EN 16931 BG-30, BR-CO-04; FatturaPA's AliquotaIVA), so
 * no e-invoice is made for such an invoice.
 */
export function combinedTaxIssue(data: XmlInvoiceData): EinvoiceIssue | null {
  const lines = data.items
    .map((item, i) => ((item.tax_count ?? 1) > 1 ? i + 1 : 0))
    .filter((line) => line > 0);
  if (lines.length === 0) return null;
  return error(
    "multiple_taxes_per_line",
    `Combined tax on line ${lines.join(", ")}: an e-invoice (XRechnung, ZUGFeRD, PEPPOL) allows one VAT rate per line, so it can't be created for this invoice. Give each line one tax, or send the invoice without the e-invoice. [BR-CO-04]`,
    { lines: lines.join(", ") },
  );
}

/**
 * The error for an invoice whose VAT at a rate is too far from the rate times
 * the taxable amount, or null. EN 16931 validators and the PEPPOL network
 * reject a file that is 1.00 or more off (BR-S-09), Italy's SdI one that is
 * more than a cent off (error 00421). Only invoices whose VAT was rounded line
 * by line (tax_rounding "line"), or was entered or imported by hand, get there.
 */
export function vatRoundingIssue(data: XmlInvoiceData, profileId?: string): EinvoiceIssue | null {
  const [limit, rule] = profileId === "fatturapa" ? [0.02, "SdI 00421"] : [1, "BR-S-09"];
  const group = prepareEn16931(data).groups.find(
    (g) => round2(Math.abs(g.tax - round2(g.taxable * (g.rate / 100)))) >= limit,
  );
  if (!group) return null;
  const params = {
    rate: percent(group.rate),
    stated: group.tax.toFixed(2),
    expected: round2(group.taxable * (group.rate / 100)).toFixed(2),
  };
  const reason = `The VAT at ${params.rate}% is ${params.stated}, but an e-invoice needs ${params.expected} (the rate times the net total), and a difference of ${limit.toFixed(2)} or more is rejected. It comes from rounding the VAT on every line.`;
  // Where e-invoices are mandatory, the correction has to be one too, so sending
  // without it is only for the sales that don't need one.
  if (data.type === "credit_note") {
    const split =
      limit === 1
        ? " Otherwise, credit the lines in two or more credit notes, so that the difference in each stays below 1.00."
        : "";
    return error(
      "vat_rounding_credit_note",
      `${reason} A credit note is calculated like its invoice, so that it reverses what was charged. Send it without the e-invoice only if this sale doesn't need one.${split} [${rule}]`,
      params,
    );
  }
  return error(
    "vat_rounding",
    `${reason} If the invoice is still a draft, open it and save it again. If it has been issued, correct it as your country's rules require, usually with a credit note for the full amount and a new invoice. Send it without the e-invoice only if this sale doesn't need one. [${rule}]`,
    params,
  );
}

/**
 * Why no e-invoice can be made for this invoice, whatever its other issues, or
 * null. `profileId` is the XML profile, for the limits of its receivers.
 */
export function refusalIssue(data: XmlInvoiceData, profileId?: string): EinvoiceIssue | null {
  // The VAT per rate assumes one rate per line.
  return (
    combinedTaxIssue(data) ??
    vatRoundingIssue(data, profileId) ??
    (profileId === "fatturapa" ? fatturaPaNumberIssue(data) : null)
  );
}

/** The error for an invoice number that Italy's SdI doesn't take, or null. */
function fatturaPaNumberIssue(data: XmlInvoiceData): EinvoiceIssue | null {
  if (numberFits(data.invoice_number)) return null;
  return error(
    "fatturapa_invoice_number",
    `The invoice number ${data.invoice_number} can't go into a FatturaPA: it takes at most 20 characters, only letters from A to Z, digits and signs such as - and /, with at least one digit. [SdI 00200, 00425]`,
    { number: data.invoice_number },
  );
}

/** EN 16931 rules every format must meet (XRechnung, ZUGFeRD, PEPPOL). */
function en16931Checks(data: XmlInvoiceData, format?: string): EinvoiceIssue[] {
  const issues: EinvoiceIssue[] = [];
  const combined = combinedTaxIssue(data);
  const refused = refusalIssue(data);
  if (refused) issues.push(refused);
  const s = data.supplier;
  const c = data.customer;
  if (!s.country) {
    issues.push(error("seller_country", "Your country is required (Settings → Business). [BR-9]"));
  }
  if (!c.country) {
    issues.push(error("buyer_country", "The customer's country is required. [BR-11]"));
  }
  if (!s.tax_id && !s.tax_number) {
    issues.push(
      error(
        "seller_tax_registration",
        "Add your USt-IdNr or your Steuernummer (Settings). [BR-S-02, BR-E-02, BR-CO-26]",
      ),
    );
  }
  if (data.type !== "credit_note" && data.total > 0.004 && !data.due_date && !data.payment_terms) {
    issues.push(
      warning("payment_due", "Set a due date or payment terms on the invoice. [BR-CO-25]"),
    );
  }
  if (!s.iban) {
    issues.push(
      warning(
        "payment_iban",
        "No IBAN in Settings, so the e-invoice carries no bank details for the transfer.",
      ),
    );
  }
  // The VAT breakdown checks assume one rate per line, so they wait until
  // the combined taxes are gone.
  if (data.items.length > 0 && !combined) {
    const doc = prepareEn16931(data);
    if (format !== "peppol") issues.push(...vatIdChecks(data, doc));
    // One that stays out of the file is as good as none, unless its own check names it.
    const vatIdGiven = ({
      tax_id: id,
      country,
    }: {
      tax_id: string | null;
      country: string | null;
    }) => !!id && (format === "peppol" || hasVatIds(country) || !!vatIdOf(id, country));
    if (doc.groups.some((g) => g.category === "AE") && (!s.tax_id || !vatIdGiven(c))) {
      issues.push(
        error(
          "reverse_charge_vat_ids",
          "Reverse charge needs your USt-IdNr and the customer's VAT ID. [BR-AE-02]",
        ),
      );
    }
    const notSubject = doc.groups.some((g) => g.category === "O");
    if (notSubject && doc.groups.some((g) => g.category !== "O")) {
      issues.push(
        error(
          "not_subject_mixed",
          "Lines not subject to VAT (category O) can't share an invoice with other VAT categories. Bill them on a separate invoice. [BR-O-11]",
        ),
      );
    }
    if (notSubject && s.tax_id && !s.tax_number) {
      issues.push(
        error(
          "not_subject_tax_number",
          "An invoice not subject to VAT (category O) can't carry your USt-IdNr, so it needs your Steuernummer (Settings). [BR-O-02, BR-CO-26]",
        ),
      );
    }
    // An intra-community supply sends the customer's address as the deliver-to
    // address (BR-IC-12); it also needs both VAT IDs and the date of supply.
    if (doc.intraCommunity && !(vatIdGiven(s) && vatIdGiven(c))) {
      issues.push(
        error(
          "intra_community_vat_ids",
          "An intra-community supply (category K) needs your USt-IdNr and the customer's VAT ID. [BR-IC-02]",
        ),
      );
    }
    if (doc.intraCommunity && !data.service_date && !data.service_period) {
      issues.push(
        error(
          "intra_community_delivery",
          "An intra-community supply (category K) needs a service date or period. The customer's address is sent as the delivery address. [BR-IC-11]",
        ),
      );
    }
    if (Math.abs(doc.grandTotal - Math.abs(data.total)) > 0.01) {
      issues.push(
        error(
          "en16931_totals",
          "The stored totals do not add up as EN 16931 requires (VAT on a discount). Open the invoice and save it again to recalculate.",
        ),
      );
    }
  }
  return issues;
}

/** The customer's receiver ID (BT-49). In XRechnung and ZUGFeRD a Leitweg-ID takes its place. */
function receiverChecks(data: XmlInvoiceData, format?: string): EinvoiceIssue[] {
  const { leitweg_id, einvoice_receiver_id: id, einvoice_receiver_scheme: scheme } = data.customer;
  const peppol = format === "peppol";
  if (leitweg_id && !(peppol && id)) return [];
  if (!id || !scheme) {
    // PEPPOL has no scheme for an email address, which the other formats fall back to.
    if (peppol) {
      return [
        error(
          "peppol_buyer_address",
          "PEPPOL needs the customer's receiver ID and its scheme. An email address can't be used. [PEPPOL-EN16931-R010]",
        ),
      ];
    }
    if (!id) return [];
    return [
      warning(
        "buyer_scheme_missing",
        "The customer's receiver ID has no scheme, so it is not in the e-invoice. Choose the scheme on the customer's page. [BR-63]",
      ),
    ];
  }
  if (!isEasCode(scheme)) {
    return [
      error(
        "buyer_scheme_unknown",
        `The customer's receiver scheme "${scheme}" is not on the list of electronic address schemes (EAS). Choose one on the customer's page. [BR-CL-25]`,
        { scheme },
      ),
    ];
  }
  if (peppol && !isPeppolCode(scheme)) {
    return [
      error(
        "peppol_buyer_scheme",
        `PEPPOL doesn't accept the customer's receiver scheme ${scheme}. Choose another one on the customer's page. [PEPPOL-EN16931-CL008]`,
        { scheme },
      ),
    ];
  }
  if (!hasValidCharacters({ scheme, id })) {
    const issue = warning(
      "buyer_receiver_id",
      `The customer's receiver ID "${id}" should only have letters, digits and the characters - . _ ~`,
      { id },
    );
    // Only PEPPOL refuses the document for it.
    return [peppol ? { ...issue, severity: "error" } : issue];
  }
  return [];
}

/** XRechnung 3.0 (CIUS) requirements on top of EN 16931. */
function xrechnungChecks(data: XmlInvoiceData): EinvoiceIssue[] {
  const issues: EinvoiceIssue[] = [];
  const s = data.supplier;
  const c = data.customer;
  if (!s.city || !s.postal_code) {
    issues.push(
      error(
        "xr_seller_city_postcode",
        "XRechnung needs your postcode and city (Settings → Business). [BR-DE-3, BR-DE-4]",
      ),
    );
  }
  if (!s.phone) {
    issues.push(
      error("xr_seller_phone", "XRechnung needs your phone number (Settings). [BR-DE-6]"),
    );
  }
  if (!s.email) {
    issues.push(
      error("xr_seller_email", "XRechnung needs your email address (Settings). [BR-DE-7]"),
    );
  }
  if (!c.city || !c.postal_code) {
    issues.push(
      error(
        "xr_buyer_city_postcode",
        "XRechnung needs the customer's postcode and city. [BR-DE-8, BR-DE-9]",
      ),
    );
  }
  if (!c.leitweg_id && !(c.einvoice_receiver_id && c.einvoice_receiver_scheme) && !c.email) {
    issues.push(
      error(
        "xr_buyer_address",
        "XRechnung needs the customer's Leitweg-ID, receiver ID with its scheme, or email address. [PEPPOL-EN16931-R010]",
      ),
    );
  }
  if (!c.leitweg_id) {
    issues.push(
      warning(
        "xr_buyer_reference",
        "The field for the buyer's reference (BT-10) holds your invoice number, because no Leitweg-ID is stored for this customer. Public buyers in Germany need theirs there: ask the customer for it.",
      ),
    );
  }
  return issues;
}
