import { countryCode, VAT_ID_PREFIXES } from "../../utils/tax-name";
import type { XmlProfile } from "../base-profile";
import { type En16931Doc, lineTexts, prepareEn16931 } from "../en16931";
import type { XmlInvoiceData } from "../types";
import { type UblIdentifier, type UblParty, writeUbl } from "../ubl-writer";

// PEPPOL BIS Billing 3.0 (UBL 2.1). Its rules (PEPPOL-EN16931-*) and those of
// each seller's country (DE-R-*, NL-R-* …) are checked by the KoSIT validator
// with the BIS configuration; what a business has to enter for them is in
// services/einvoice-peppol-checks.ts.

/** CustomizationID (BT-24) of PEPPOL BIS Billing 3.0. */
const PEPPOL_BIS_3_0_ID =
  "urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0";

export class UblPeppolProfile implements XmlProfile {
  getProfileId(): string {
    return "ubl-peppol";
  }
  getProfileName(): string {
    return "UBL 2.1 (PEPPOL BIS Billing 3.0)";
  }
  getMimeType(): string {
    return "application/xml";
  }

  generateXml(data: XmlInvoiceData): string {
    const doc = prepareEn16931(data);
    const german = countryCode(data.supplier.country) === "DE";
    // The sentences on § 19 UStG and reverse charge are German. Elsewhere the
    // exemption reason of the VAT breakdown says it.
    const notes = german ? doc.notes : [...lineTexts(data).document, data.notes];
    return writeUbl(data, doc, {
      customizationId: PEPPOL_BIS_3_0_ID,
      // One note at most (PEPPOL-EN16931-R002).
      notes: [notes.filter(Boolean).join("\n")],
      ...peppolParties(data, doc),
      allowanceReason: german ? "Rabatt" : "Discount",
      chargeReason: german ? "Zuschlag" : "Charge",
    });
  }
}

/** The seller and the buyer as PEPPOL and the rules of the seller's country want them. */
export function peppolParties(
  data: XmlInvoiceData,
  doc: Pick<En16931Doc, "sellerVatId" | "buyerVatId">,
): { seller: UblParty; buyer: UblParty } {
  const { supplier: s, customer: c } = data;
  const from = countryCode(s.country);
  const address = identifier(s.peppol_scheme_id, s.peppol_endpoint_id);
  // The receiver ID is where the document is sent to, so it comes before the
  // Leitweg-ID. There is no scheme for an email address (PEPPOL-EN16931-CL008).
  const receiver =
    identifier(c.einvoice_receiver_scheme, c.einvoice_receiver_id) ??
    identifier("0204", c.leitweg_id);
  const legalId =
    from === "DK"
      ? cvrNumber(s.tax_id, address)
      : from === "IS" && address?.scheme === "0196"
        ? address
        : null;
  const vatId = peppolVatId(doc.sellerVatId, from);
  const taxNumber = s.tax_number?.trim() || null;
  return {
    seller: {
      address,
      // BR-CO-26: without a VAT ID the tax number identifies the seller.
      id: vatId || legalId || !/\d/.test(taxNumber ?? "") ? null : taxNumber,
      vatId,
      taxRegistration: taxRegistration(taxNumber, vatId?.slice(0, 2) ?? from),
      legalId,
    },
    buyer: {
      address: receiver,
      vatId: peppolVatId(doc.buyerVatId, countryCode(c.country)),
      // Between two Icelandic parties (IS-R-004).
      legalId:
        from === "IS" && countryCode(c.country) === "IS" && receiver?.scheme === "0196"
          ? receiver
          : null,
    },
  };
}

const identifier = (
  scheme: string | null | undefined,
  id: string | null | undefined,
): UblIdentifier | null => (scheme && id ? { scheme, id } : null);

/**
 * A VAT ID as the rules read it: without spaces, dots and hyphens, in capitals.
 * Null for a number without a country in front (BR-CO-09), such as a tax number
 * from the United States.
 */
export function peppolVatId(id: string | null | undefined, country: string): string | null {
  const vatId = (id ?? "").replace(/[\s.\-/]/g, "").toUpperCase();
  const prefix = vatId.slice(0, 2);
  return VAT_ID_PREFIXES.has(prefix) || (country && prefix === country) ? vatId : null;
}

/** A Danish company's CVR number: the digits of its VAT ID, or its PEPPOL ID (DK-R-002, DK-R-014). */
function cvrNumber(vatId: string | null, address: UblIdentifier | null): UblIdentifier | null {
  const number = address?.scheme === "0184" ? address.id : (peppolVatId(vatId, "DK") ?? "");
  const id = /^(?:DK)?(\d{8})$/i.exec(number)?.[1];
  return id ? { scheme: "0184", id } : null;
}

/**
 * The tax registration that is no VAT ID. Norwegian and Swedish companies put a
 * statement there instead of a number ("Foretaksregisteret", NO-R-002; "Godkänd
 * för F-skatt"). Italy takes a tax code only (IT-R-001).
 */
function taxRegistration(taxNumber: string | null, country: string): UblIdentifier | null {
  if (!taxNumber || (country === "IT" && !/^[A-Z0-9]{11,16}$/.test(taxNumber))) return null;
  return { scheme: /\d/.test(taxNumber) ? "FC" : "TAX", id: taxNumber };
}
