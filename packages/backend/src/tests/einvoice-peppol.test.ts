import { describe, expect, test } from "bun:test";
import { validateEinvoice } from "../services/einvoice-validator.service";
import { UblPeppolProfile } from "../xml/profiles/ubl-peppol";
import type { XmlInvoiceData, XmlLineItem } from "../xml/types";

// The PEPPOL BIS Billing 3.0 file and what the check says before it is made.
// The official rules run in CI (.github/workflows/einvoice-conformance.yml).

type Party = "supplier" | "customer";

/** An invoice from one country to another that PEPPOL accepts, changed as given. */
function invoice(
  from: string,
  to: string,
  over: Partial<Omit<XmlInvoiceData, Party>> & {
    supplier?: Partial<XmlInvoiceData["supplier"]>;
    customer?: Partial<XmlInvoiceData["customer"]>;
    item?: Partial<XmlLineItem>;
  } = {},
): XmlInvoiceData {
  const { supplier, customer, item, ...rest } = over;
  const line = { tax_rate: 25, tax_amount: 25, tax_category_code: "S", ...item };
  return {
    invoice_number: "2026-7",
    issue_date: "2026-12-01",
    due_date: "2026-12-31",
    currency: "EUR",
    language: "en",
    locale: "en",
    type: "invoice",
    notes: null,
    payment_terms: null,
    subtotal: 100,
    tax_total: line.tax_amount,
    discount_amount: 0,
    total: 100 + line.tax_amount,
    supplier: {
      name: "Seller",
      email: "seller@example.com",
      phone: "+49 30 1234567",
      address: null,
      street: "High Street 1",
      city: "Town",
      postal_code: "1000",
      country: from,
      tax_id: BUSINESSES[from][0],
      tax_number: null,
      bank_details: null,
      iban: "DE02120300000000202051",
      peppol_scheme_id: BUSINESSES[from][1],
      peppol_endpoint_id: BUSINESSES[from][2],
      ...supplier,
    },
    customer: {
      name: "Buyer",
      email: "buyer@example.com",
      phone: null,
      address_line1: "Low Street 2",
      address_line2: null,
      city: "City",
      state: null,
      postal_code: "2000",
      country: to,
      tax_id: BUSINESSES[to][0],
      tax_number: null,
      einvoice_format: "peppol",
      leitweg_id: null,
      einvoice_receiver_scheme: BUSINESSES[to][1],
      einvoice_receiver_id: BUSINESSES[to][2],
      siren: null,
      siret: null,
      ...customer,
    },
    items: [
      {
        id: "1",
        description: "Work",
        quantity: 1,
        unit_price: 100,
        unit: "hour",
        line_total: 100,
        ...line,
      },
    ],
    tax_breakdown: [],
    ...rest,
  };
}

/** VAT ID, scheme and PEPPOL ID. */
const BUSINESSES: Record<string, [string, string, string]> = {
  DE: ["DE123456789", "9930", "DE123456789"],
  NL: ["NL123456789B01", "0106", "12345678"],
  BE: ["BE0123456749", "0208", "0123456749"],
  SE: ["SE123456789701", "0007", "1234567897"],
  DK: ["DK12345674", "0184", "12345674"],
  NO: ["NO123456785MVA", "0192", "123456785"],
  IS: ["IS12345", "0196", "1234567890"],
  IT: ["IT01234567897", "0211", "IT01234567897"],
  AT: ["ATU12345678", "9914", "ATU12345678"],
  GR: ["EL123456789", "9933", "EL123456789"],
  US: ["12-3456789", "0088", "1234567890128"],
};

const xmlOf = (data: XmlInvoiceData) => new UblPeppolProfile().generateXml(data);
const party = (xml: string, which: "Supplier" | "Customer") =>
  xml.split(`<cac:Accounting${which}Party>`)[1].split(`</cac:Accounting${which}Party>`)[0];
/** The codes of the PEPPOL checks, without those of the other formats. */
const codes = (data: XmlInvoiceData) =>
  validateEinvoice(data, "peppol")
    .filter((issue) => issue.code.startsWith("peppol_"))
    .map((issue) => `${issue.severity} ${issue.code}`);

describe("the PEPPOL file", () => {
  test("has one note, whatever the texts are", () => {
    const between = [{ kind: "text" as const, text: "For order #1, #2", after: 0 }];
    const notes = (data: XmlInvoiceData) =>
      [...xmlOf(data).matchAll(/^ {2}<cbc:Note>([^<]*)</gm)].map((m) => m[1]);
    const texts = { between, notes: "Thank you" };
    expect(notes(invoice("AT", "BE", texts))).toEqual(["#AAI#For order #1, #2\nThank you"]);
    expect(notes(invoice("AT", "BE"))).toEqual([]);
  });

  test("says German sentences for a German seller only", () => {
    const reverse = { item: { tax_rate: 0, tax_amount: 0, tax_category_code: "AE" } };
    expect(xmlOf(invoice("DE", "AT", reverse))).toContain("<cbc:Note>Steuerschuldnerschaft");
    const austrian = xmlOf(invoice("AT", "DE", reverse));
    expect(austrian).not.toContain("Steuerschuldnerschaft");
    expect(austrian).toContain("<cbc:TaxExemptionReason>Reverse charge</cbc:TaxExemptionReason>");
    const discount = { discount_amount: 10, tax_total: 22.5, total: 112.5 };
    expect(xmlOf(invoice("DE", "AT", discount))).toContain(">Rabatt<");
    expect(xmlOf(invoice("AT", "DE", discount))).toContain(">Discount<");
  });

  test("never has an email address or an empty element", () => {
    const bare = invoice("BE", "AT", {
      notes: " ",
      supplier: { peppol_scheme_id: null, peppol_endpoint_id: null, city: " ", country: null },
      customer: { einvoice_receiver_id: null, state: "", country: "" },
    });
    const xml = xmlOf(bare);
    expect(xml).not.toContain("EndpointID");
    expect(xml).not.toContain('schemeID="EM"');
    expect(xml).not.toMatch(/<([\w:]+)[^>]*>\s*<\/\1>/);
  });

  test("writes VAT IDs without separators, and leaves out numbers without a country", () => {
    const xml = xmlOf(invoice("BE", "US", { supplier: { tax_id: "be 0123.456.749" } }));
    expect(party(xml, "Supplier")).toContain("<cbc:CompanyID>BE0123456749</cbc:CompanyID>");
    expect(party(xml, "Customer")).not.toContain("CompanyID");
  });

  test("names the company number where a country wants it", () => {
    const danish = `<cbc:CompanyID schemeID="0184">12345674</cbc:CompanyID></cac:PartyLegalEntity>`;
    expect(party(xmlOf(invoice("DK", "DE")), "Supplier")).toContain(danish);
    // From the VAT ID, when the PEPPOL ID is another number.
    const gln = { peppol_scheme_id: "0088", peppol_endpoint_id: "1234567890128" };
    expect(party(xmlOf(invoice("DK", "DK", { supplier: gln })), "Supplier")).toContain(danish);
    const icelandic = xmlOf(invoice("IS", "IS"));
    for (const who of ["Supplier", "Customer"] as const) {
      expect(party(icelandic, who)).toContain(`<cbc:CompanyID schemeID="0196">1234567890<`);
    }
    // Sweden and the Netherlands refuse some, so none is written.
    for (const country of ["SE", "NL", "DE"]) {
      expect(xmlOf(invoice(country, country))).not.toContain("<cbc:CompanyID schemeID");
    }
  });

  test("an IBAN from outside the SEPA area gets a code the seller's country takes", () => {
    const code = (from: string, iban: string) =>
      /<cbc:PaymentMeansCode>(\d+)</.exec(xmlOf(invoice(from, "DE", { supplier: { iban } })))?.[1];
    expect(code("NL", "TR330006100519786457841326")).toBe("30");
    // Denmark's rules take no 30 (DK-R-005).
    expect(code("DK", "TR330006100519786457841326")).toBe("1");
    expect(code("DK", "DK5000400440116243")).toBe("58");
  });

  test("tells a tax number from a statement", () => {
    const registration = (from: string, tax_number: string) =>
      /<cbc:CompanyID>([^<]*)<\/cbc:CompanyID>\s*<cac:TaxScheme><cbc:ID>(FC|TAX)</
        .exec(xmlOf(invoice(from, "DE", { supplier: { tax_number } })))
        ?.slice(1);
    expect(registration("NO", "Foretaksregisteret")).toEqual(["Foretaksregisteret", "TAX"]);
    expect(registration("DE", "12/345/67890")).toEqual(["12/345/67890", "FC"]);
    expect(registration("IT", "RSSMRA85T10A562S")).toEqual(["RSSMRA85T10A562S", "FC"]);
    expect(registration("IT", "12/345")).toBeUndefined();
  });

  test("a credit note is positive, names its invoice and has no due date of its own", () => {
    const xml = xmlOf(
      invoice("NL", "NL", {
        type: "credit_note",
        subtotal: -100,
        tax_total: -25,
        total: -125,
        item: { unit_price: -100, line_total: -100, tax_amount: -25 },
        preceding_invoice: { number: "2026-6", issue_date: "2026-11-01" },
      }),
    );
    expect(xml).not.toMatch(/>-\d/);
    expect(xml).not.toContain("<cbc:DueDate>");
    expect(xml).toContain("<cbc:PaymentDueDate>2026-12-31</cbc:PaymentDueDate>");
    expect(xml).toContain("<cbc:ID>2026-6</cbc:ID>");
    expect(xml).toContain("<cbc:BuyerReference>2026-7</cbc:BuyerReference>");
  });
});

describe("what the check says for PEPPOL", () => {
  test("nothing about an invoice in each country", () => {
    for (const country of ["DE", "NL", "BE", "SE", "DK", "IS", "IT", "AT"]) {
      expect({ country, codes: codes(invoice(country, country)) }).toEqual({ country, codes: [] });
    }
    // Only the company knows whether it is in the register.
    expect(codes(invoice("NO", "NO"))).toEqual(["warning peppol_foretaksregisteret"]);
    const registered = { supplier: { tax_number: "Foretaksregisteret" } };
    expect(codes(invoice("NO", "NO", registered))).toEqual([]);
  });

  test("the seller's own PEPPOL ID", () => {
    const seller = (peppol_scheme_id: string | null, peppol_endpoint_id: string | null) =>
      codes(invoice("BE", "BE", { supplier: { peppol_scheme_id, peppol_endpoint_id } }));
    expect(seller(null, null)).toEqual(["error peppol_seller_id"]);
    expect(seller(null, "0123456749")).toEqual(["error peppol_seller_id"]);
    expect(seller("EM", "seller@example.com")).toEqual(["error peppol_seller_scheme"]);
    expect(seller("0037", "12345")).toEqual(["error peppol_seller_scheme"]);
    expect(seller("0208", "0123456789")).toEqual(["error peppol_seller_id_format"]);
  });

  test("the numbers of the schemes with their check digits", () => {
    const buyer = (einvoice_receiver_scheme: string, einvoice_receiver_id: string) =>
      codes(invoice("AT", "AT", { customer: { einvoice_receiver_scheme, einvoice_receiver_id } }));
    const valid = {
      "0007": "1234567897",
      "0088": "4006381333931",
      "0106": "12345678",
      "0151": "51824753556",
      "0184": "12345674",
      "0190": "00000001234567890000",
      "0192": "974760673",
      "0208": "0202239951",
      "9930": "DE123456789",
      "9944": "NL123456789B01",
    };
    for (const [scheme, id] of Object.entries(valid)) {
      expect({ scheme, codes: buyer(scheme, id) }).toEqual({ scheme, codes: [] });
    }
    const wrong = {
      "0007": "1234567890",
      "0088": "4006381333932",
      "0106": "1234567",
      "0151": "51824753557",
      "0184": "1234567",
      "0190": "1234567890",
      "0192": "974760674",
      "0208": "2202239951",
      "9944": "NL123456789",
    };
    for (const [scheme, id] of Object.entries(wrong)) {
      expect({ scheme, codes: buyer(scheme, id) }).toEqual({
        scheme,
        codes: ["error peppol_buyer_id_format"],
      });
    }
  });

  test("VAT IDs", () => {
    const seller = (country: string, tax_id: string) =>
      codes(invoice(country, "AT", { supplier: { tax_id, tax_number: "Foretaksregisteret" } }));
    expect(seller("NL", "123456789B01")).toContain("error peppol_seller_vat_id");
    expect(seller("NL", "NL 1234.56.789.B01")).toEqual([]);
    expect(seller("NO", "NO 123 456 785")).toEqual(["error peppol_seller_vat_id"]);
    expect(seller("NO", "NO 123 456 785 MVA")).toEqual([]);
    expect(seller("SE", "SE1234567897")).toEqual(["error peppol_seller_vat_id"]);

    const buyer = (tax_id: string, code: string) =>
      codes(
        invoice("AT", "NL", {
          service_date: "2026-11-30",
          customer: { tax_id },
          item: { tax_rate: 0, tax_amount: 0, tax_category_code: code },
        }),
      );
    expect(buyer("NL123", "Z")).toEqual(["error peppol_buyer_vat_id"]);
    // A number without a country stays out of the file, which reverse charge can't do without.
    expect(buyer("123456789B01", "Z")).toEqual([]);
    expect(buyer("123456789B01", "AE")).toEqual(["error peppol_buyer_vat_id"]);
    expect(buyer("NL123456789B01", "K")).toEqual([]);
  });

  test("an export without the seller's VAT ID", () => {
    const item = { tax_rate: 0, tax_amount: 0, tax_category_code: "G" };
    expect(codes(invoice("DE", "US", { item }))).toEqual([]);
    const supplier = { tax_id: null, tax_number: "12/345/67890" };
    expect(codes(invoice("DE", "US", { item, supplier }))).toEqual(["error peppol_export_vat_id"]);
  });

  test("addresses, contact and bank account, as far as a country wants them", () => {
    const nowhere = { street: null, city: null, postal_code: null };
    for (const [from, to, wanted] of [
      ["DE", "DE", true],
      ["DE", "AT", false],
      ["NL", "BE", true],
      ["IT", "DE", true],
      ["BE", "BE", false],
    ] as const) {
      expect({ from, codes: codes(invoice(from, to, { supplier: nowhere })) }).toEqual({
        from,
        codes: wanted ? ["error peppol_seller_postal_address"] : [],
      });
    }
    const buyer = { address_line1: null, city: null, postal_code: null };
    expect(codes(invoice("NL", "NL", { customer: buyer }))).toEqual([
      "error peppol_buyer_postal_address",
    ]);
    expect(codes(invoice("NL", "BE", { customer: buyer }))).toEqual([]);

    expect(codes(invoice("DE", "DE", { supplier: { phone: null } }))).toEqual([
      "error peppol_seller_contact",
    ]);
    const odd = { phone: "0-1", iban: "DE03120300000000202051" };
    expect(codes(invoice("DE", "DE", { supplier: odd }))).toEqual([
      "warning peppol_seller_phone",
      "warning peppol_seller_iban",
    ]);
    expect(codes(invoice("DE", "AT", { supplier: { ...odd, phone: null } }))).toEqual([]);
    expect(codes(invoice("NL", "NL", { supplier: { iban: null } }))).toEqual([
      "error peppol_seller_iban_nl",
    ]);
  });

  test("a Dutch credit note without its invoice", () => {
    const credit = { type: "credit_note" as const, subtotal: -100, tax_total: -25, total: -125 };
    const item = { quantity: -1, line_total: -100, tax_amount: -25 };
    expect(codes(invoice("NL", "BE", { ...credit, item }))).toEqual([
      "error peppol_credit_reference",
    ]);
    expect(codes(invoice("BE", "NL", { ...credit, item }))).toEqual([]);
  });

  test("company numbers in Denmark and Iceland", () => {
    const other = { peppol_scheme_id: "0088", peppol_endpoint_id: "1234567890128" };
    expect(codes(invoice("DK", "DE", { supplier: { ...other, tax_id: null } }))).toEqual([
      "error peppol_seller_cvr",
    ]);
    expect(codes(invoice("IS", "DE", { supplier: other }))).toEqual([
      "error peppol_seller_kennitala",
    ]);
    const receiver = { einvoice_receiver_scheme: "0088", einvoice_receiver_id: "1234567890128" };
    expect(codes(invoice("IS", "IS", { customer: receiver }))).toEqual([
      "error peppol_buyer_kennitala",
    ]);
  });

  test("Swedish rates, and Greek sellers", () => {
    const item = { tax_rate: 19, tax_amount: 19 };
    expect(codes(invoice("SE", "DE", { item }))).toEqual(["error peppol_rate_se"]);
    expect(codes(invoice("SE", "DE", { item: { ...item, tax_rate: 0, tax_amount: 0 } }))).toEqual(
      [],
    );
    expect(codes(invoice("GR", "DE"))).toEqual(["error peppol_seller_greece"]);
    expect(codes(invoice("DE", "GR"))).toEqual([]);
  });

  test("other formats have none of it", () => {
    const data = invoice("DE", "DE", { supplier: { phone: null, peppol_scheme_id: null } });
    for (const format of ["zugferd", "xrechnung-ubl"]) {
      const found = validateEinvoice(data, format).filter((i) => i.code.startsWith("peppol_"));
      expect(found).toEqual([]);
    }
  });
});
