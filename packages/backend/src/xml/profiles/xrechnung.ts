import type { XmlProfile } from "../base-profile";
import { prepareEn16931, taxIds } from "../en16931";
import type { XmlInvoiceData } from "../types";
import { writeUbl } from "../ubl-writer";

// XRechnung 3.0 (UBL 2.1), the German CIUS of EN 16931. The business rules
// (BR-DE-*) are checked by the KoSIT validator with the XRechnung configuration.

/** CustomizationID (BT-24) of XRechnung 3.0. */
export const XRECHNUNG_3_0_ID =
  "urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0";

export class XRechnungProfile implements XmlProfile {
  getProfileId(): string {
    return "xrechnung-ubl";
  }
  getProfileName(): string {
    return "XRechnung 3.0 (UBL 2.1)";
  }
  getMimeType(): string {
    return "application/xml";
  }

  generateXml(data: XmlInvoiceData): string {
    const doc = prepareEn16931(data);
    const { supplier: s, customer: c } = data;
    const { sellerVatId, sellerTaxNumber, buyerVatId } = taxIds(data, doc);
    // An email address stands in for a missing electronic address.
    const email = (address: string | null) => (address ? { scheme: "EM", id: address } : null);
    return writeUbl(data, doc, {
      customizationId: XRECHNUNG_3_0_ID,
      notes: doc.notes,
      seller: {
        address:
          s.peppol_scheme_id && s.peppol_endpoint_id
            ? { scheme: s.peppol_scheme_id, id: s.peppol_endpoint_id }
            : email(s.email),
        // BR-CO-26: without a VAT ID the tax number identifies the seller.
        id: sellerVatId ? null : sellerTaxNumber,
        vatId: sellerVatId,
        taxRegistration: sellerTaxNumber ? { scheme: "FC", id: sellerTaxNumber } : null,
      },
      buyer: {
        address: c.leitweg_id
          ? { scheme: "0204", id: c.leitweg_id }
          : c.einvoice_receiver_scheme && c.einvoice_receiver_id
            ? { scheme: c.einvoice_receiver_scheme, id: c.einvoice_receiver_id }
            : email(c.email),
        vatId: buyerVatId,
      },
      allowanceReason: "Rabatt",
      chargeReason: "Zuschlag",
    });
  }
}
