import { countryCode } from "../utils/tax-name";
import {
  amt,
  cleanIban,
  decimal,
  type En16931Doc,
  type En16931VatGroup,
  esc,
  percent,
  transferCode,
} from "./en16931";
import type { XmlInvoiceData } from "./types";
import { paymentTerms, ublNote, ublPaymentTerms } from "./ubl-text";

// EN 16931 as a UBL 2.1 Invoice or CreditNote, for XRechnung and PEPPOL BIS
// Billing 3.0. Element order follows the UBL 2.1 schema. The two formats differ
// in who is named how and in a few words, which each profile decides
// (UblDialect); everything else is the same. A value that isn't there leaves no
// empty element (PEPPOL-EN16931-R008).

const CAC = "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2";
const CBC = "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2";

export interface UblIdentifier {
  id: string;
  /** The scheme of the identifier: an EAS or ICD code, or EM for an email address. */
  scheme: string;
}

export interface UblParty {
  /** The electronic address (BT-34, BT-49). */
  address: UblIdentifier | null;
  /** The seller's identifier without a scheme (BT-29). */
  id?: string | null;
  vatId: string | null;
  /** The seller's tax registration that is no VAT ID (BT-32), and what it is. */
  taxRegistration?: UblIdentifier | null;
  /** The number in a company register (BT-30, BT-47). */
  legalId?: UblIdentifier | null;
}

/** What XRechnung and PEPPOL write differently. */
export interface UblDialect {
  /** CustomizationID (BT-24). */
  customizationId: string;
  /** The notes of the document (BT-22). */
  notes: string[];
  seller: UblParty;
  buyer: UblParty;
  /** The words for a discount and for the opposite of one (BT-97, BT-104). */
  allowanceReason: string;
  chargeReason: string;
}

export function writeUbl(data: XmlInvoiceData, doc: En16931Doc, dialect: UblDialect): string {
  const { credit } = doc;
  const { seller, buyer } = dialect;
  const s = data.supplier;
  const c = data.customer;
  const root = credit ? "CreditNote" : "Invoice";
  const money = (tag: string, n: number) => el(tag, amt(n), { currencyID: data.currency });
  const L: string[] = [];

  L.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  L.push(`<${root} xmlns="urn:oasis:names:specification:ubl:schema:xsd:${root}-2"`);
  L.push(`  xmlns:cac="${CAC}"`);
  L.push(`  xmlns:cbc="${CBC}">`);
  L.push(`  ${el("CustomizationID", dialect.customizationId)}`);
  L.push(`  ${el("ProfileID", "urn:fdc:peppol.eu:2017:poacc:billing:01:1.0")}`);
  L.push(`  ${el("ID", data.invoice_number)}`);
  L.push(`  ${el("IssueDate", data.issue_date)}`);
  // UBL 2.1 CreditNote has no DueDate; its due date goes in PaymentMeans.
  if (!credit) L.push(`  ${el("DueDate", data.due_date)}`);
  L.push(`  ${el(credit ? "CreditNoteTypeCode" : "InvoiceTypeCode", credit ? "381" : "380")}`);
  for (const note of dialect.notes) L.push(`  ${el("Note", ublNote(note))}`);
  L.push(`  ${el("DocumentCurrencyCode", data.currency)}`);
  // BT-10 is mandatory in both (BR-DE-15, PEPPOL-EN16931-R003). Public buyers
  // give their Leitweg-ID; without one the invoice number is the reference.
  L.push(`  ${el("BuyerReference", c.leitweg_id || data.invoice_number)}`);
  // Service period (BG-14).
  if (data.service_period) {
    L.push(`  <cac:InvoicePeriod>`);
    L.push(`    ${el("StartDate", data.service_period.start)}`);
    L.push(`    ${el("EndDate", data.service_period.end)}`);
    L.push(`  </cac:InvoicePeriod>`);
  }
  if (data.preceding_invoice) {
    L.push(`  <cac:BillingReference>`);
    L.push(`    <cac:InvoiceDocumentReference>`);
    L.push(`      ${el("ID", data.preceding_invoice.number)}`);
    L.push(`      ${el("IssueDate", data.preceding_invoice.issue_date)}`);
    L.push(`    </cac:InvoiceDocumentReference>`);
    L.push(`  </cac:BillingReference>`);
  }

  // --- Seller (BG-4) ---
  L.push(`  <cac:AccountingSupplierParty>`);
  L.push(`    <cac:Party>`);
  L.push(`      ${identified("EndpointID", seller.address)}`);
  if (seller.id) {
    L.push(`      <cac:PartyIdentification>${el("ID", seller.id)}</cac:PartyIdentification>`);
  }
  L.push(`      <cac:PartyName>${el("Name", s.name)}</cac:PartyName>`);
  L.push(`      <cac:PostalAddress>`);
  L.push(`        ${el("StreetName", s.street || s.address)}`);
  L.push(`        ${el("CityName", s.city)}`);
  L.push(`        ${el("PostalZone", s.postal_code)}`);
  L.push(`        ${country(s.country)}`);
  L.push(`      </cac:PostalAddress>`);
  L.push(...taxScheme(seller.vatId, "VAT"));
  L.push(...taxScheme(seller.taxRegistration?.id, seller.taxRegistration?.scheme ?? ""));
  L.push(legalEntity(s.name, seller.legalId));
  L.push(`      <cac:Contact>`);
  L.push(`        ${el("Name", s.name)}`);
  L.push(`        ${el("Telephone", s.phone)}`);
  L.push(`        ${el("ElectronicMail", s.email)}`);
  L.push(`      </cac:Contact>`);
  L.push(`    </cac:Party>`);
  L.push(`  </cac:AccountingSupplierParty>`);

  // --- Buyer (BG-7) ---
  L.push(`  <cac:AccountingCustomerParty>`);
  L.push(`    <cac:Party>`);
  L.push(`      ${identified("EndpointID", buyer.address)}`);
  L.push(`      <cac:PartyName>${el("Name", c.name)}</cac:PartyName>`);
  L.push(`      <cac:PostalAddress>`);
  L.push(...customerAddress(c));
  L.push(`      </cac:PostalAddress>`);
  L.push(...taxScheme(buyer.vatId, "VAT"));
  L.push(legalEntity(c.name, buyer.legalId));
  if (c.email || c.phone) {
    L.push(`      <cac:Contact>`);
    L.push(`        ${el("Telephone", c.phone)}`);
    L.push(`        ${el("ElectronicMail", c.email)}`);
    L.push(`      </cac:Contact>`);
  }
  L.push(`    </cac:Party>`);
  L.push(`  </cac:AccountingCustomerParty>`);

  // --- Delivery (BG-13): the date of supply (BT-72) and, for an
  // intra-community supply, the customer's address as the deliver-to address
  // (BG-15, BR-IC-12; XRechnung wants its city and postcode, BR-DE-10/11) ---
  if (data.service_date || doc.intraCommunity) {
    L.push(`  <cac:Delivery>`);
    L.push(`    ${el("ActualDeliveryDate", data.service_date)}`);
    if (doc.intraCommunity) {
      L.push(`    <cac:DeliveryLocation>`);
      L.push(`      <cac:Address>`);
      L.push(...customerAddress(c));
      L.push(`      </cac:Address>`);
      L.push(`    </cac:DeliveryLocation>`);
      L.push(
        `    <cac:DeliveryParty><cac:PartyName>${el("Name", c.name)}</cac:PartyName></cac:DeliveryParty>`,
      );
    }
    L.push(`  </cac:Delivery>`);
  }

  // --- Payment instructions (BG-16, mandatory between two German parties:
  // BR-DE-1, PEPPOL DE-R-001) ---
  const iban = cleanIban(s.iban);
  L.push(`  <cac:PaymentMeans>`);
  // 58 = SEPA credit transfer, 30 = any other transfer, 1 = not defined: no IBAN
  // in the settings, or a seller in Denmark, whose rules take no 30 (DK-R-005).
  const code = iban ? transferCode(iban) : "1";
  const danish = countryCode(s.country) === "DK";
  L.push(`    ${el("PaymentMeansCode", danish && code === "30" ? "1" : code)}`);
  if (credit) L.push(`    ${el("PaymentDueDate", data.due_date)}`);
  L.push(`    ${el("PaymentID", data.invoice_number)}`);
  if (iban) {
    L.push(`    <cac:PayeeFinancialAccount>`);
    L.push(`      ${el("ID", iban)}`);
    L.push(`      ${el("Name", s.account_holder || s.name)}`);
    const bic = s.bic?.replace(/\s+/g, "");
    if (bic) {
      L.push(
        `      <cac:FinancialInstitutionBranch>${el("ID", bic)}</cac:FinancialInstitutionBranch>`,
      );
    }
    L.push(`    </cac:PayeeFinancialAccount>`);
  }
  L.push(`  </cac:PaymentMeans>`);
  const terms = paymentTerms(data);
  if (terms) {
    L.push(`  <cac:PaymentTerms>${el("Note", ublPaymentTerms(terms))}</cac:PaymentTerms>`);
  }

  // --- Document level allowances (BG-20), one per VAT group ---
  for (const g of doc.groups) {
    if (!g.allowance) continue;
    const charge = g.allowance < 0;
    L.push(`  <cac:AllowanceCharge>`);
    L.push(`    ${el("ChargeIndicator", charge ? "true" : "false")}`);
    L.push(
      `    ${el("AllowanceChargeReason", charge ? dialect.chargeReason : dialect.allowanceReason)}`,
    );
    L.push(`    ${money("Amount", Math.abs(g.allowance))}`);
    L.push(...taxCategory(g, "    ", false));
    L.push(`  </cac:AllowanceCharge>`);
  }

  // --- VAT breakdown (BG-23) ---
  L.push(`  <cac:TaxTotal>`);
  L.push(`    ${money("TaxAmount", doc.taxTotal)}`);
  for (const g of doc.groups) {
    L.push(`    <cac:TaxSubtotal>`);
    L.push(`      ${money("TaxableAmount", g.taxable)}`);
    L.push(`      ${money("TaxAmount", g.tax)}`);
    L.push(...taxCategory(g, "      ", true));
    L.push(`    </cac:TaxSubtotal>`);
  }
  L.push(`  </cac:TaxTotal>`);

  // --- Document totals (BG-22) ---
  L.push(`  <cac:LegalMonetaryTotal>`);
  L.push(`    ${money("LineExtensionAmount", doc.lineTotal)}`);
  L.push(`    ${money("TaxExclusiveAmount", doc.taxBasis)}`);
  L.push(`    ${money("TaxInclusiveAmount", doc.grandTotal)}`);
  if (doc.allowanceTotal) L.push(`    ${money("AllowanceTotalAmount", doc.allowanceTotal)}`);
  if (doc.chargeTotal) L.push(`    ${money("ChargeTotalAmount", doc.chargeTotal)}`);
  if (doc.prepaid) L.push(`    ${money("PrepaidAmount", doc.prepaid)}`);
  L.push(`    ${money("PayableAmount", doc.due)}`);
  L.push(`  </cac:LegalMonetaryTotal>`);

  // --- Lines (BG-25) ---
  const lineTag = credit ? "CreditNoteLine" : "InvoiceLine";
  const qtyTag = credit ? "CreditedQuantity" : "InvoicedQuantity";
  for (const line of doc.lines) {
    L.push(`  <cac:${lineTag}>`);
    L.push(`    ${el("ID", String(line.index))}`);
    if (line.note) L.push(`    ${el("Note", ublNote(line.note))}`);
    L.push(`    ${el(qtyTag, decimal(line.quantity), { unitCode: mapUnitCode(line.unit) })}`);
    L.push(`    ${money("LineExtensionAmount", line.net)}`);
    L.push(`    <cac:Item>`);
    L.push(`      ${el("Name", line.name)}`);
    L.push(`      <cac:ClassifiedTaxCategory>`);
    L.push(`        ${el("ID", line.category)}`);
    if (line.category !== "O") L.push(`        ${el("Percent", percent(line.rate))}`);
    L.push(`        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>`);
    L.push(`      </cac:ClassifiedTaxCategory>`);
    L.push(`    </cac:Item>`);
    L.push(`    <cac:Price>`);
    L.push(`      ${el("PriceAmount", decimal(line.xmlPrice, 2), { currencyID: data.currency })}`);
    L.push(`    </cac:Price>`);
    L.push(`  </cac:${lineTag}>`);
  }

  L.push(`</${root}>`);
  return L.filter((line) => line.trim()).join("\n");
}

/** An element with a value, or nothing when there is no value. */
function el(
  tag: string,
  value: string | null | undefined,
  attributes: Record<string, string> = {},
): string {
  const text = esc(value);
  if (!text.trim()) return "";
  const attrs = Object.entries(attributes).map(([name, v]) => ` ${name}="${esc(v)}"`);
  return `<cbc:${tag}${attrs.join("")}>${text}</cbc:${tag}>`;
}

const identified = (tag: string, it: UblIdentifier | null | undefined): string =>
  it ? el(tag, it.id, { schemeID: it.scheme }) : "";

const country = (code: string | null): string => {
  const element = el("IdentificationCode", code?.toUpperCase());
  return element && `<cac:Country>${element}</cac:Country>`;
};

function taxScheme(companyId: string | null | undefined, scheme: string): string[] {
  const id = el("CompanyID", companyId);
  if (!id) return [];
  return [
    `      <cac:PartyTaxScheme>`,
    `        ${id}`,
    `        <cac:TaxScheme><cbc:ID>${scheme}</cbc:ID></cac:TaxScheme>`,
    `      </cac:PartyTaxScheme>`,
  ];
}

const legalEntity = (name: string, id: UblIdentifier | null | undefined): string =>
  `      <cac:PartyLegalEntity>${el("RegistrationName", name)}${identified("CompanyID", id)}</cac:PartyLegalEntity>`;

/** The customer's address lines: the buyer address (BG-8) and the deliver-to address (BG-15). */
const customerAddress = (c: XmlInvoiceData["customer"]): string[] =>
  [
    el("StreetName", c.address_line1),
    el("AdditionalStreetName", c.address_line2),
    el("CityName", c.city),
    el("PostalZone", c.postal_code),
    el("CountrySubentity", c.state),
    country(c.country),
  ].map((element) => `        ${element}`);

/** cac:TaxCategory for a VAT group; the breakdown also carries the exemption reason. */
function taxCategory(g: En16931VatGroup, indent: string, breakdown: boolean): string[] {
  return [
    `<cac:TaxCategory>`,
    `  ${el("ID", g.category)}`,
    // The breakdown has the rate even for category O (BR-DE-14, PEPPOL DE-R-014),
    // while O allowances and charges carry none (BR-O-06, BR-O-07).
    g.category !== "O" || breakdown ? `  ${el("Percent", percent(g.rate))}` : "",
    breakdown ? `  ${el("TaxExemptionReasonCode", g.exemptionCode)}` : "",
    breakdown ? `  ${el("TaxExemptionReason", g.exemptionReason)}` : "",
    `  <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>`,
    `</cac:TaxCategory>`,
  ].map((line) => indent + line);
}

function mapUnitCode(unit: string): string {
  const map: Record<string, string> = {
    piece: "H87",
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
