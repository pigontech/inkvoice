import { exampleForInvalid, hasValidCharacters, isPeppolCode } from "../utils/electronic-address";
import { normalizeIban, passesIbanCheck } from "../utils/epc-qr";
import { countryCode, hasVatIds } from "../utils/tax-name";
import { type En16931Doc, percent, taxIds } from "../xml/en16931";
import { peppolParties } from "../xml/profiles/ubl-peppol";
import type { XmlInvoiceData } from "../xml/types";
import { type EinvoiceIssue, error, warning } from "./einvoice-issue";

/**
 * What a business has to enter for a PEPPOL BIS Billing 3.0 file, on top of
 * EN 16931: the rules of version 3.0.21, and those of 3.1.0 (mandatory from 22
 * February 2027) where they are stricter. The rules a file of ours can't break
 * are left out. The customer's receiver ID is checked with the other formats'.
 */
export function peppolChecks(data: XmlInvoiceData, doc: En16931Doc): EinvoiceIssue[] {
  const { supplier: s, customer: c } = data;
  const { seller, buyer } = peppolParties(data, doc);
  const from = countryCode(s.country);
  const to = countryCode(c.country);
  // The rules of Greece, Italy, Norway and Sweden go by the seller's VAT ID first.
  const registered = seller.vatId?.slice(0, 2) ?? from;
  const issues: EinvoiceIssue[] = [];

  // --- Electronic addresses ---
  const { address } = seller;
  if (!address || !hasValidCharacters(address)) {
    issues.push(
      error(
        "peppol_seller_id",
        "PEPPOL needs your own PEPPOL ID: the scheme and the identifier (Settings → PEPPOL). An email address can't be used. [PEPPOL-EN16931-R020]",
      ),
    );
  } else if (!isPeppolCode(address.scheme)) {
    issues.push(
      error(
        "peppol_seller_scheme",
        `PEPPOL doesn't accept your sender scheme ${address.scheme}. Choose another one (Settings → PEPPOL). [PEPPOL-EN16931-CL008]`,
        { scheme: address.scheme },
      ),
    );
  }
  const sellerExample = address && exampleForInvalid(address);
  if (sellerExample) {
    issues.push(
      error(
        "peppol_seller_id_format",
        `Your PEPPOL ID "${address.id}" is not a valid number of the scheme ${address.scheme}, such as ${sellerExample}. A digit may be missing or mistyped (Settings → PEPPOL).`,
        { id: address.id, scheme: address.scheme, example: sellerExample },
      ),
    );
  }
  const buyerExample = buyer.address && exampleForInvalid(buyer.address);
  if (buyer.address && buyerExample) {
    issues.push(
      error(
        "peppol_buyer_id_format",
        `The customer's receiver ID "${buyer.address.id}" is not a valid number of the scheme ${buyer.address.scheme}, such as ${buyerExample}. A digit may be missing or mistyped.`,
        { id: buyer.address.id, scheme: buyer.address.scheme, example: buyerExample },
      ),
    );
  }

  // --- VAT IDs (BR-CO-09, PEPPOL-COMMON-R056, NO-R-001, SE-R-001, SE-R-002) ---
  // A German seller's has a check in every format.
  if (doc.sellerVatId && from !== "DE") {
    const example = invalidVatId(seller.vatId, "seller", from);
    if (example) issues.push(sellerVatIdIssue(doc.sellerVatId, example));
  }
  if (doc.buyerVatId) {
    // Without a country in front it stays out of the file, which matters to
    // reverse charge and intra-community supplies only.
    const needed = doc.groups.some((g) => g.category === "AE" || g.category === "K");
    const example = (buyer.vatId || needed) && invalidVatId(buyer.vatId, "buyer", to);
    if (example) issues.push(buyerVatIdIssue(doc.buyerVatId, example));
  }
  if (!seller.vatId && doc.groups.some((g) => g.category === "G")) {
    issues.push(exportVatIdIssue());
  }

  // --- Postal addresses ---
  const missing = (rule: string | undefined, values: (string | null)[]) =>
    rule && values.some((value) => !value?.trim()) ? rule : null;
  const domestic = from === to;
  const street = s.street || s.address;
  const sellerAddress =
    from === "DE"
      ? missing(domestic ? "DE-R-003, DE-R-004" : undefined, [s.city, s.postal_code])
      : from === "IS"
        ? missing("IS-R-003", [street, s.postal_code])
        : missing(
            from === "NL" ? "NL-R-002" : registered === "IT" ? "IT-R-002, -003, -004" : undefined,
            [street, s.city, s.postal_code],
          );
  if (sellerAddress) {
    issues.push(
      error(
        "peppol_seller_postal_address",
        `PEPPOL needs your street, postcode and city. [${sellerAddress}]`,
        { rule: sellerAddress },
      ),
    );
  }
  const buyerAddress = !domestic
    ? null
    : from === "DE"
      ? missing("DE-R-008, DE-R-009", [c.city, c.postal_code])
      : from === "IS"
        ? missing("IS-R-005", [c.address_line1, c.postal_code])
        : missing(from === "NL" ? "NL-R-004" : undefined, [c.address_line1, c.city, c.postal_code]);
  if (buyerAddress) {
    issues.push(
      error(
        "peppol_buyer_postal_address",
        `PEPPOL needs the customer's street, postcode and city. [${buyerAddress}]`,
        { rule: buyerAddress },
      ),
    );
  }

  // --- Germany ---
  if (from === "DE" && domestic) {
    if (!s.phone?.trim() || !s.email?.trim()) {
      issues.push(
        error(
          "peppol_seller_contact",
          "Between two German companies PEPPOL needs your phone number and your email address. [DE-R-006, DE-R-007]",
        ),
      );
    } else if (s.phone.replace(/\D/g, "").length < 3) {
      issues.push(
        warning("peppol_seller_phone", "Your phone number needs at least three digits. [DE-R-027]"),
      );
    }
    if (s.iban && !passesIbanCheck(normalizeIban(s.iban))) {
      issues.push(warning("peppol_seller_iban", "Your IBAN is not a valid one. [DE-R-019]"));
    }
  }

  // --- The Netherlands ---
  if (from === "NL") {
    if (doc.credit && !data.preceding_invoice) {
      issues.push(
        error(
          "peppol_credit_reference",
          "A Dutch credit note has to name the invoice it corrects. Make it from that invoice. [NL-R-001]",
        ),
      );
    }
    if (domestic && !s.iban) {
      issues.push(
        error(
          "peppol_seller_iban_nl",
          "Between two Dutch companies PEPPOL needs your IBAN. [NL-R-008]",
        ),
      );
    }
  }

  // --- Denmark and Iceland ---
  if (from === "DK" && !seller.legalId) {
    issues.push(
      error(
        "peppol_seller_cvr",
        "PEPPOL needs your CVR number: a VAT ID such as DK12345674, or a PEPPOL ID with the scheme 0184. [DK-R-002]",
      ),
    );
  }
  if (from === "IS" && !seller.legalId) {
    issues.push(
      error(
        "peppol_seller_kennitala",
        "PEPPOL needs your kennitala: a PEPPOL ID with the scheme 0196 (Settings → PEPPOL). [IS-R-002]",
      ),
    );
  }
  if (from === "IS" && domestic && !buyer.legalId) {
    issues.push(
      error(
        "peppol_buyer_kennitala",
        "PEPPOL needs the customer's kennitala: a receiver ID with the scheme 0196. [IS-R-004]",
      ),
    );
  }

  // --- Sweden, Norway and Greece ---
  const rate = doc.groups.find((g) => g.category === "S" && ![25, 12, 6].includes(g.rate))?.rate;
  if (registered === "SE" && rate !== undefined) {
    issues.push(
      error(
        "peppol_rate_se",
        `PEPPOL takes 25, 12 and 6 % from a Swedish company, not ${percent(rate)} %. [SE-R-006]`,
        { rate: percent(rate) },
      ),
    );
  }
  if (registered === "NO" && s.tax_number?.trim() !== "Foretaksregisteret") {
    issues.push(
      warning(
        "peppol_foretaksregisteret",
        `Is your company in the Norwegian Register of Business Enterprises? Then enter "Foretaksregisteret" as your tax number (Settings → Business). [NO-R-002]`,
      ),
    );
  }
  if (registered === "GR" || registered === "EL") {
    issues.push(
      error(
        "peppol_seller_greece",
        "Greek companies can't send a PEPPOL file from here: Greece wants a number from myDATA in it (MARK). [GR-R-004]",
      ),
    );
  }
  return issues;
}

const sellerVatIdIssue = (vatId: string, example: string) =>
  error(
    "peppol_seller_vat_id",
    `Your VAT ID "${vatId}" has to start with the country code and look like ${example}. [BR-CO-09]`,
    { vat_id: vatId, example },
  );

const buyerVatIdIssue = (vatId: string, example: string, severity = error) =>
  severity(
    "peppol_buyer_vat_id",
    `The customer's VAT ID "${vatId}" has to start with the country code and look like ${example}. [BR-CO-09]`,
    { vat_id: vatId, example },
  );

const exportVatIdIssue = () =>
  error("peppol_export_vat_id", "An export (category G) needs your VAT ID. [BR-G-02]");

/**
 * The same for XRechnung and ZUGFeRD, which leave a number without a country in
 * front out as well. For a country without VAT IDs that is as it should be.
 */
export function vatIdChecks(data: XmlInvoiceData, doc: En16931Doc): EinvoiceIssue[] {
  const from = countryCode(data.supplier.country);
  const to = countryCode(data.customer.country);
  const { sellerVatId, buyerVatId } = taxIds(data, doc);
  const issues: EinvoiceIssue[] = [];
  // A German seller's has a check of its own.
  if (doc.sellerVatId && !sellerVatId && from !== "DE" && hasVatIds(from)) {
    issues.push(sellerVatIdIssue(doc.sellerVatId, invalidVatId(null, "seller", from) ?? ""));
  }
  if (doc.buyerVatId && !buyerVatId && hasVatIds(to)) {
    const needed = doc.groups.some((g) => g.category === "AE" || g.category === "K");
    const example = invalidVatId(null, "buyer", to) ?? "";
    issues.push(buyerVatIdIssue(doc.buyerVatId, example, needed ? error : warning));
  }
  if (!sellerVatId && doc.groups.some((g) => g.category === "G")) issues.push(exportVatIdIssue());
  return issues;
}

/** What a VAT ID has to look like when this one is refused, or null when it is fine. */
function invalidVatId(
  vatId: string | null,
  whose: "seller" | "buyer",
  country: string,
): string | null {
  const [prefix, number] = [vatId?.slice(0, 2) ?? country, vatId?.slice(2) ?? ""];
  if (prefix === "NL") return /^\d{9}B\d{2}$/.test(number) ? null : "NL123456789B01";
  if (whose === "seller" && prefix === "SE")
    return /^\d{12}$/.test(number) ? null : "SE123456789701";
  if (whose === "seller" && prefix === "NO") {
    const organisation = { scheme: "0192", id: number.slice(0, -3) };
    const fits = number.endsWith("MVA") && !exampleForInvalid(organisation);
    return fits ? null : "NO123456785MVA";
  }
  if (vatId) return null;
  const letters: Record<string, string> = { AT: "ATU12345678", CH: "CHE123456789MWST" };
  return letters[country] ?? `${country}123456789`;
}
