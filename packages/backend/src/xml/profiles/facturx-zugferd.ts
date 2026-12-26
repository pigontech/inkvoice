import type { FrenchNotes } from "../../services/french-notes";
import { round2 } from "../../utils/currency";
import type { XmlProfile } from "../base-profile";
import {
  amt,
  cleanIban,
  decimal,
  esc,
  inFrench,
  percent,
  prepareEn16931,
  taxIds,
  transferCode,
} from "../en16931";
import type { XmlInvoiceData } from "../types";
import { paymentTerms } from "../ubl-text";

// Factur-X 1.0 / ZUGFeRD 2.x, profile EN 16931 (COMFORT): UN/CEFACT Cross
// Industry Invoice D16B. Used as the XML embedded in the ZUGFeRD PDF/A-3
// hybrid and as a standalone CII e-invoice. Element order follows the CII
// schema; the EN 16931 rules are checked by the KoSIT validator.

/** Guideline ID (BT-24) of the EN 16931 profile. */
export const FACTURX_EN16931_ID = "urn:cen.eu:en16931:2017";

/** The codes of the French rules (BR-FR-08): S services, B goods, M both, 1 for an ordinary invoice. */
const FRENCH_PROCESS = { services: "S1", goods: "B1", both: "M1" };

/** The notes with what kind each is (BT-21): BR-FR-05 wants all three, BR-FR-06 each only once. */
const codedNotes = (notes: FrenchNotes): [code: string, text: string][] => [
  ["PMT", notes.recovery_costs],
  ["PMD", notes.late_payment],
  ["AAB", [notes.early_payment, notes.discount_vat].filter(Boolean).join(". ")],
];

function date102(iso: string): string {
  return iso.slice(0, 10).replace(/-/g, "");
}

export class FacturxZugferdProfile implements XmlProfile {
  getProfileId(): string {
    return "facturx-zugferd";
  }
  getProfileName(): string {
    return "Factur-X / ZUGFeRD (EN 16931)";
  }
  getMimeType(): string {
    return "application/xml";
  }

  generateXml(data: XmlInvoiceData): string {
    const doc = prepareEn16931(data);
    const { sellerVatId, sellerTaxNumber, buyerVatId } = taxIds(data, doc);
    const s = data.supplier;
    const c = data.customer;
    const cur = esc(data.currency);
    const L: string[] = [];

    L.push(`<?xml version="1.0" encoding="UTF-8"?>`);
    L.push(`<rsm:CrossIndustryInvoice`);
    L.push(`  xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"`);
    L.push(
      `  xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"`,
    );
    L.push(`  xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100"`);
    L.push(`  xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100">`);

    L.push(`  <rsm:ExchangedDocumentContext>`);
    // BT-23, only from France: what the invoice bills.
    if (data.french?.operation) {
      L.push(`    <ram:BusinessProcessSpecifiedDocumentContextParameter>`);
      L.push(`      <ram:ID>${FRENCH_PROCESS[data.french.operation]}</ram:ID>`);
      L.push(`    </ram:BusinessProcessSpecifiedDocumentContextParameter>`);
    }
    L.push(`    <ram:GuidelineSpecifiedDocumentContextParameter>`);
    L.push(`      <ram:ID>${FACTURX_EN16931_ID}</ram:ID>`);
    L.push(`    </ram:GuidelineSpecifiedDocumentContextParameter>`);
    L.push(`  </rsm:ExchangedDocumentContext>`);

    L.push(`  <rsm:ExchangedDocument>`);
    L.push(`    <ram:ID>${esc(data.invoice_number)}</ram:ID>`);
    L.push(`    <ram:TypeCode>${doc.credit ? "381" : "380"}</ram:TypeCode>`);
    L.push(
      `    <ram:IssueDateTime><udt:DateTimeString format="102">${date102(data.issue_date)}</udt:DateTimeString></ram:IssueDateTime>`,
    );
    for (const note of doc.notes) {
      L.push(`    <ram:IncludedNote><ram:Content>${esc(note)}</ram:Content></ram:IncludedNote>`);
    }
    for (const [code, note] of data.french?.notes ? codedNotes(data.french.notes) : []) {
      if (!note) continue;
      L.push(
        `    <ram:IncludedNote><ram:Content>${esc(note)}</ram:Content><ram:SubjectCode>${code}</ram:SubjectCode></ram:IncludedNote>`,
      );
    }
    L.push(`  </rsm:ExchangedDocument>`);

    L.push(`  <rsm:SupplyChainTradeTransaction>`);

    // --- Lines (BG-25) ---
    for (const line of doc.lines) {
      L.push(`    <ram:IncludedSupplyChainTradeLineItem>`);
      L.push(
        `      <ram:AssociatedDocumentLineDocument><ram:LineID>${line.index}</ram:LineID>${line.note ? `<ram:IncludedNote><ram:Content>${esc(line.note)}</ram:Content></ram:IncludedNote>` : ""}</ram:AssociatedDocumentLineDocument>`,
      );
      L.push(
        `      <ram:SpecifiedTradeProduct><ram:Name>${esc(line.name)}</ram:Name></ram:SpecifiedTradeProduct>`,
      );
      L.push(`      <ram:SpecifiedLineTradeAgreement>`);
      L.push(
        `        <ram:NetPriceProductTradePrice><ram:ChargeAmount>${decimal(line.xmlPrice, 2)}</ram:ChargeAmount></ram:NetPriceProductTradePrice>`,
      );
      L.push(`      </ram:SpecifiedLineTradeAgreement>`);
      L.push(
        `      <ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="${mapUnitCode(line.unit)}">${decimal(line.quantity)}</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>`,
      );
      L.push(`      <ram:SpecifiedLineTradeSettlement>`);
      L.push(`        <ram:ApplicableTradeTax>`);
      L.push(`          <ram:TypeCode>VAT</ram:TypeCode>`);
      L.push(`          <ram:CategoryCode>${line.category}</ram:CategoryCode>`);
      if (line.category !== "O") {
        L.push(
          `          <ram:RateApplicablePercent>${percent(line.rate)}</ram:RateApplicablePercent>`,
        );
      }
      L.push(`        </ram:ApplicableTradeTax>`);
      L.push(`        <ram:SpecifiedTradeSettlementLineMonetarySummation>`);
      L.push(`          <ram:LineTotalAmount>${amt(line.net)}</ram:LineTotalAmount>`);
      L.push(`        </ram:SpecifiedTradeSettlementLineMonetarySummation>`);
      L.push(`      </ram:SpecifiedLineTradeSettlement>`);
      L.push(`    </ram:IncludedSupplyChainTradeLineItem>`);
    }

    // --- Seller and buyer (BG-4, BG-7) ---
    L.push(`    <ram:ApplicableHeaderTradeAgreement>`);
    if (c.leitweg_id) L.push(`      <ram:BuyerReference>${esc(c.leitweg_id)}</ram:BuyerReference>`);
    L.push(`      <ram:SellerTradeParty>`);
    // BR-CO-26: without a VAT ID the tax number identifies the seller (BT-29).
    if (!sellerVatId && sellerTaxNumber) {
      L.push(`        <ram:ID>${esc(sellerTaxNumber)}</ram:ID>`);
    }
    L.push(`        <ram:Name>${esc(s.name)}</ram:Name>`);
    // BT-30: French SIREN as the legal registration id, ICD 0002 (SIRENE).
    if (s.siren) {
      L.push(
        `        <ram:SpecifiedLegalOrganization><ram:ID schemeID="0002">${esc(s.siren)}</ram:ID></ram:SpecifiedLegalOrganization>`,
      );
    }
    if (s.phone || s.email) {
      L.push(`        <ram:DefinedTradeContact>`);
      L.push(`          <ram:PersonName>${esc(s.name)}</ram:PersonName>`);
      if (s.phone) {
        L.push(
          `          <ram:TelephoneUniversalCommunication><ram:CompleteNumber>${esc(s.phone)}</ram:CompleteNumber></ram:TelephoneUniversalCommunication>`,
        );
      }
      if (s.email) {
        L.push(
          `          <ram:EmailURIUniversalCommunication><ram:URIID>${esc(s.email)}</ram:URIID></ram:EmailURIUniversalCommunication>`,
        );
      }
      L.push(`        </ram:DefinedTradeContact>`);
    }
    L.push(`        <ram:PostalTradeAddress>`);
    if (s.postal_code)
      L.push(`          <ram:PostcodeCode>${esc(s.postal_code)}</ram:PostcodeCode>`);
    if (s.street || s.address)
      L.push(`          <ram:LineOne>${esc(s.street || s.address)}</ram:LineOne>`);
    if (s.city) L.push(`          <ram:CityName>${esc(s.city)}</ram:CityName>`);
    L.push(`          <ram:CountryID>${esc(s.country)}</ram:CountryID>`);
    L.push(`        </ram:PostalTradeAddress>`);
    if (s.peppol_endpoint_id && s.peppol_scheme_id) {
      L.push(
        `        <ram:URIUniversalCommunication><ram:URIID schemeID="${esc(s.peppol_scheme_id)}">${esc(s.peppol_endpoint_id)}</ram:URIID></ram:URIUniversalCommunication>`,
      );
    } else if (s.email) {
      L.push(
        `        <ram:URIUniversalCommunication><ram:URIID schemeID="EM">${esc(s.email)}</ram:URIID></ram:URIUniversalCommunication>`,
      );
    }
    if (sellerVatId) {
      L.push(
        `        <ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">${esc(sellerVatId)}</ram:ID></ram:SpecifiedTaxRegistration>`,
      );
    }
    if (sellerTaxNumber) {
      L.push(
        `        <ram:SpecifiedTaxRegistration><ram:ID schemeID="FC">${esc(sellerTaxNumber)}</ram:ID></ram:SpecifiedTaxRegistration>`,
      );
    }
    L.push(`      </ram:SellerTradeParty>`);

    L.push(`      <ram:BuyerTradeParty>`);
    // BT-46: the SIRET identifies the buyer's establishment, ICD 0009.
    if (c.siret) L.push(`        <ram:GlobalID schemeID="0009">${esc(c.siret)}</ram:GlobalID>`);
    L.push(`        <ram:Name>${esc(c.name)}</ram:Name>`);
    // BT-47: the SIREN is the buyer's legal registration id, ICD 0002 (SIRENE).
    if (c.siren) {
      L.push(
        `        <ram:SpecifiedLegalOrganization><ram:ID schemeID="0002">${esc(c.siren)}</ram:ID></ram:SpecifiedLegalOrganization>`,
      );
    }
    L.push(`        <ram:PostalTradeAddress>`);
    L.push(...customerAddress(c, "          "));
    L.push(`        </ram:PostalTradeAddress>`);
    if (c.leitweg_id) {
      L.push(
        `        <ram:URIUniversalCommunication><ram:URIID schemeID="0204">${esc(c.leitweg_id)}</ram:URIID></ram:URIUniversalCommunication>`,
      );
    } else if (c.einvoice_receiver_id && c.einvoice_receiver_scheme) {
      L.push(
        `        <ram:URIUniversalCommunication><ram:URIID schemeID="${esc(c.einvoice_receiver_scheme)}">${esc(c.einvoice_receiver_id)}</ram:URIID></ram:URIUniversalCommunication>`,
      );
    } else if (c.email) {
      L.push(
        `        <ram:URIUniversalCommunication><ram:URIID schemeID="EM">${esc(c.email)}</ram:URIID></ram:URIUniversalCommunication>`,
      );
    }
    if (buyerVatId) {
      L.push(
        `        <ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">${esc(buyerVatId)}</ram:ID></ram:SpecifiedTaxRegistration>`,
      );
    }
    L.push(`      </ram:BuyerTradeParty>`);
    L.push(`    </ram:ApplicableHeaderTradeAgreement>`);

    // --- Delivery: for an intra-community supply the customer's address as
    // the deliver-to address (BG-15, BR-IC-12), then the date of supply (BT-72) ---
    if (!data.service_date && !doc.intraCommunity) {
      L.push(`    <ram:ApplicableHeaderTradeDelivery />`);
    } else {
      L.push(`    <ram:ApplicableHeaderTradeDelivery>`);
      if (doc.intraCommunity) {
        L.push(`      <ram:ShipToTradeParty>`);
        L.push(`        <ram:Name>${esc(c.name)}</ram:Name>`);
        L.push(`        <ram:PostalTradeAddress>`);
        L.push(...customerAddress(c, "          "));
        L.push(`        </ram:PostalTradeAddress>`);
        L.push(`      </ram:ShipToTradeParty>`);
      }
      if (data.service_date) {
        L.push(`      <ram:ActualDeliverySupplyChainEvent>`);
        L.push(
          `        <ram:OccurrenceDateTime><udt:DateTimeString format="102">${date102(data.service_date)}</udt:DateTimeString></ram:OccurrenceDateTime>`,
        );
        L.push(`      </ram:ActualDeliverySupplyChainEvent>`);
      }
      L.push(`    </ram:ApplicableHeaderTradeDelivery>`);
    }

    // --- Settlement: payment, VAT breakdown, allowances, terms, totals ---
    L.push(`    <ram:ApplicableHeaderTradeSettlement>`);
    L.push(`      <ram:PaymentReference>${esc(data.invoice_number)}</ram:PaymentReference>`);
    // BT-6: France wants the VAT total in euro too (BR-FR-CO-12).
    if (data.euro_rate) L.push(`      <ram:TaxCurrencyCode>EUR</ram:TaxCurrencyCode>`);
    L.push(`      <ram:InvoiceCurrencyCode>${cur}</ram:InvoiceCurrencyCode>`);
    const iban = cleanIban(s.iban);
    if (iban) {
      L.push(`      <ram:SpecifiedTradeSettlementPaymentMeans>`);
      L.push(`        <ram:TypeCode>${transferCode(iban)}</ram:TypeCode>`);
      L.push(`        <ram:PayeePartyCreditorFinancialAccount>`);
      L.push(`          <ram:IBANID>${esc(iban)}</ram:IBANID>`);
      L.push(`          <ram:AccountName>${esc(s.account_holder || s.name)}</ram:AccountName>`);
      L.push(`        </ram:PayeePartyCreditorFinancialAccount>`);
      if (s.bic) {
        L.push(
          `        <ram:PayeeSpecifiedCreditorFinancialInstitution><ram:BICID>${esc(s.bic.replace(/\s+/g, ""))}</ram:BICID></ram:PayeeSpecifiedCreditorFinancialInstitution>`,
        );
      }
      L.push(`      </ram:SpecifiedTradeSettlementPaymentMeans>`);
    }
    for (const g of doc.groups) {
      L.push(`      <ram:ApplicableTradeTax>`);
      L.push(`        <ram:CalculatedAmount>${amt(g.tax)}</ram:CalculatedAmount>`);
      L.push(`        <ram:TypeCode>VAT</ram:TypeCode>`);
      if (g.exemptionReason) {
        L.push(`        <ram:ExemptionReason>${esc(g.exemptionReason)}</ram:ExemptionReason>`);
      }
      L.push(`        <ram:BasisAmount>${amt(g.taxable)}</ram:BasisAmount>`);
      L.push(`        <ram:CategoryCode>${g.category}</ram:CategoryCode>`);
      if (g.exemptionCode) {
        L.push(`        <ram:ExemptionReasonCode>${g.exemptionCode}</ram:ExemptionReasonCode>`);
      }
      if (g.category !== "O") {
        L.push(`        <ram:RateApplicablePercent>${percent(g.rate)}</ram:RateApplicablePercent>`);
      }
      L.push(`      </ram:ApplicableTradeTax>`);
    }
    // Service period (BG-14).
    if (data.service_period) {
      L.push(`      <ram:BillingSpecifiedPeriod>`);
      L.push(
        `        <ram:StartDateTime><udt:DateTimeString format="102">${date102(data.service_period.start)}</udt:DateTimeString></ram:StartDateTime>`,
      );
      L.push(
        `        <ram:EndDateTime><udt:DateTimeString format="102">${date102(data.service_period.end)}</udt:DateTimeString></ram:EndDateTime>`,
      );
      L.push(`      </ram:BillingSpecifiedPeriod>`);
    }
    const [discount, surcharge] = inFrench(data)
      ? ["Remise", "Majoration"]
      : ["Rabatt", "Zuschlag"];
    for (const g of doc.groups) {
      if (!g.allowance) continue;
      const charge = g.allowance < 0;
      L.push(`      <ram:SpecifiedTradeAllowanceCharge>`);
      L.push(
        `        <ram:ChargeIndicator><udt:Indicator>${charge ? "true" : "false"}</udt:Indicator></ram:ChargeIndicator>`,
      );
      L.push(`        <ram:ActualAmount>${amt(Math.abs(g.allowance))}</ram:ActualAmount>`);
      L.push(`        <ram:Reason>${charge ? surcharge : discount}</ram:Reason>`);
      L.push(`        <ram:CategoryTradeTax>`);
      L.push(`          <ram:TypeCode>VAT</ram:TypeCode>`);
      L.push(`          <ram:CategoryCode>${g.category}</ram:CategoryCode>`);
      if (g.category !== "O") {
        L.push(
          `          <ram:RateApplicablePercent>${percent(g.rate)}</ram:RateApplicablePercent>`,
        );
      }
      L.push(`        </ram:CategoryTradeTax>`);
      L.push(`      </ram:SpecifiedTradeAllowanceCharge>`);
    }
    const terms = paymentTerms(data);
    if (terms || data.due_date) {
      L.push(`      <ram:SpecifiedTradePaymentTerms>`);
      if (terms) {
        L.push(`        <ram:Description>${esc(terms)}</ram:Description>`);
      }
      if (data.due_date) {
        L.push(
          `        <ram:DueDateDateTime><udt:DateTimeString format="102">${date102(data.due_date)}</udt:DateTimeString></ram:DueDateDateTime>`,
        );
      }
      L.push(`      </ram:SpecifiedTradePaymentTerms>`);
    }
    L.push(`      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>`);
    L.push(`        <ram:LineTotalAmount>${amt(doc.lineTotal)}</ram:LineTotalAmount>`);
    if (doc.chargeTotal)
      L.push(`        <ram:ChargeTotalAmount>${amt(doc.chargeTotal)}</ram:ChargeTotalAmount>`);
    if (doc.allowanceTotal) {
      L.push(
        `        <ram:AllowanceTotalAmount>${amt(doc.allowanceTotal)}</ram:AllowanceTotalAmount>`,
      );
    }
    L.push(`        <ram:TaxBasisTotalAmount>${amt(doc.taxBasis)}</ram:TaxBasisTotalAmount>`);
    L.push(
      `        <ram:TaxTotalAmount currencyID="${cur}">${amt(doc.taxTotal)}</ram:TaxTotalAmount>`,
    );
    if (data.euro_rate) {
      const tax = amt(round2(doc.taxTotal * data.euro_rate));
      L.push(`        <ram:TaxTotalAmount currencyID="EUR">${tax}</ram:TaxTotalAmount>`);
    }
    L.push(`        <ram:GrandTotalAmount>${amt(doc.grandTotal)}</ram:GrandTotalAmount>`);
    if (doc.prepaid)
      L.push(`        <ram:TotalPrepaidAmount>${amt(doc.prepaid)}</ram:TotalPrepaidAmount>`);
    L.push(`        <ram:DuePayableAmount>${amt(doc.due)}</ram:DuePayableAmount>`);
    L.push(`      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>`);
    if (data.preceding_invoice) {
      L.push(`      <ram:InvoiceReferencedDocument>`);
      L.push(
        `        <ram:IssuerAssignedID>${esc(data.preceding_invoice.number)}</ram:IssuerAssignedID>`,
      );
      if (data.preceding_invoice.issue_date) {
        L.push(
          `        <ram:FormattedIssueDateTime><qdt:DateTimeString format="102">${date102(data.preceding_invoice.issue_date)}</qdt:DateTimeString></ram:FormattedIssueDateTime>`,
        );
      }
      L.push(`      </ram:InvoiceReferencedDocument>`);
    }
    L.push(`    </ram:ApplicableHeaderTradeSettlement>`);
    L.push(`  </rsm:SupplyChainTradeTransaction>`);
    L.push(`</rsm:CrossIndustryInvoice>`);

    return L.join("\n");
  }
}

/** The customer's address lines: the buyer address (BG-8) and the deliver-to address (BG-15). */
function customerAddress(c: XmlInvoiceData["customer"], indent: string): string[] {
  const out: string[] = [];
  if (c.postal_code)
    out.push(`${indent}<ram:PostcodeCode>${esc(c.postal_code)}</ram:PostcodeCode>`);
  if (c.address_line1) out.push(`${indent}<ram:LineOne>${esc(c.address_line1)}</ram:LineOne>`);
  if (c.address_line2) out.push(`${indent}<ram:LineTwo>${esc(c.address_line2)}</ram:LineTwo>`);
  if (c.city) out.push(`${indent}<ram:CityName>${esc(c.city)}</ram:CityName>`);
  out.push(`${indent}<ram:CountryID>${esc((c.country || "").toUpperCase())}</ram:CountryID>`);
  if (c.state) {
    out.push(`${indent}<ram:CountrySubDivisionName>${esc(c.state)}</ram:CountrySubDivisionName>`);
  }
  return out;
}

function mapUnitCode(unit: string): string {
  const map: Record<string, string> = {
    piece: "C62",
    hour: "HUR",
    day: "DAY",
    kg: "KGM",
    meter: "MTR",
    distance_km: "KMT",
    distance_mi: "SMI",
    lump_sum: "LS",
    month: "MON",
  };
  return map[unit] || "C62";
}
