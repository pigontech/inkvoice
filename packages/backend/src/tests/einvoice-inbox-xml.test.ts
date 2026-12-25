import { describe, expect, test } from "bun:test";
import { parseEinvoiceXml } from "../services/einvoice-inbox.service";

// What other programs write: the fields in the list of received e-invoices.

const cii = (body: string, p = "ram") => `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100">
  <!-- <${p}:SellerTradeParty><${p}:Name>Old name</${p}:Name></${p}:SellerTradeParty> -->
  <rsm:ExchangedDocument><${p}:Name>Rechnungskorrektur</${p}:Name><${p}:ID>RK 7</${p}:ID>
    <${p}:IssueDateTime><udt:DateTimeString format="102">20261224</udt:DateTimeString></${p}:IssueDateTime></rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>${body}</rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;

describe("received CII files", () => {
  test("a correction has a minus, and the total can name its currency", () => {
    const read = parseEinvoiceXml(
      cii(`<ram:ApplicableHeaderTradeAgreement><ram:SellerTradeParty><ram:Name>M&#252;ller &amp; S&#xF6;hne</ram:Name>
        <ram:SpecifiedTaxRegistration><ram:ID schemeID="FC">12/345</ram:ID></ram:SpecifiedTaxRegistration>
        <ram:SpecifiedTaxRegistration><ram:ID schemeID="VA" schemeName="VAT">DE123456789</ram:ID></ram:SpecifiedTaxRegistration>
        </ram:SellerTradeParty></ram:ApplicableHeaderTradeAgreement>
        <ram:ApplicableHeaderTradeSettlement><ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
        <ram:SpecifiedTradeSettlementHeaderMonetarySummation><ram:GrandTotalAmount currencyID="EUR">-59.50</ram:GrandTotalAmount>
        </ram:SpecifiedTradeSettlementHeaderMonetarySummation></ram:ApplicableHeaderTradeSettlement>`),
    );
    expect(read).toEqual({
      document_number: "RK 7",
      issue_date: "2026-12-24",
      supplier_name: "Müller & Söhne",
      supplier_vat_id: "DE123456789",
      total: -59.5,
      currency: "EUR",
    });
  });

  test("the total is the one of the invoice, not of its first line", () => {
    const read = parseEinvoiceXml(
      cii(
        `<a:SpecifiedLineTradeSettlement><a:SpecifiedTradeSettlementLineMonetarySummation><a:GrandTotalAmount>1200.00</a:GrandTotalAmount>
        </a:SpecifiedTradeSettlementLineMonetarySummation></a:SpecifiedLineTradeSettlement>
        <a:SpecifiedTradeSettlementHeaderMonetarySummation><a:GrandTotalAmount>6150.00</a:GrandTotalAmount></a:SpecifiedTradeSettlementHeaderMonetarySummation>`,
        "a",
      ),
    );
    expect(read.total).toBe(6150);
    expect(read.document_number).toBe("RK 7");
    expect(read.supplier_name).toBeNull();
  });
});

describe("received UBL files", () => {
  const ubl = (root: string, taxes: string, before = "") => `<?xml version="1.0" encoding="UTF-8"?>
<${root} xmlns="urn:oasis:names:specification:ubl:schema:xsd:${root}-2" xmlns:cac="x" xmlns:cbc="y">${before}
  <cbc:ID>2018-112</cbc:ID><cbc:IssueDate>2018-07-31</cbc:IssueDate><cbc:DocumentCurrencyCode>SEK</cbc:DocumentCurrencyCode>
  <cac:AccountingSupplierParty><cac:Party><cac:PartyName><cbc:Name>Kort</cbc:Name></cac:PartyName>${taxes}
    <cac:PartyLegalEntity><cbc:RegistrationName><![CDATA[Säljbolaget & Co]]></cbc:RegistrationName><cbc:CompanyID>5566556655</cbc:CompanyID></cac:PartyLegalEntity>
  </cac:Party></cac:AccountingSupplierParty>
  <cac:LegalMonetaryTotal><cbc:TaxInclusiveAmount currencyID="SEK">500</cbc:TaxInclusiveAmount></cac:LegalMonetaryTotal>
</${root}>`;
  const tax = (number: string, kind: string) =>
    `<cac:PartyTaxScheme><cbc:CompanyID>${number}</cbc:CompanyID><cac:TaxScheme><cbc:ID>${kind}</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>`;

  test("a credit note is read, and the VAT ID is found behind another tax number", () => {
    const read = parseEinvoiceXml(
      ubl("CreditNote", tax("Godkänd för F-skatt", "TAX") + tax("SE123451234501", "VAT")),
    );
    expect(read).toEqual({
      document_number: "2018-112",
      issue_date: "2018-07-31",
      supplier_name: "Säljbolaget & Co",
      supplier_vat_id: "SE123451234501",
      total: 500,
      currency: "SEK",
    });
  });

  test("without a VAT ID the tax number stands there, or the number of the company", () => {
    expect(parseEinvoiceXml(ubl("Invoice", tax("12/345", "FC"))).supplier_vat_id).toBe("12/345");
    expect(parseEinvoiceXml(ubl("Invoice", "")).supplier_vat_id).toBe("5566556655");
  });

  test("a tax entry without a number is not filled from the company's", () => {
    const empty =
      "<cac:PartyTaxScheme><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>";
    const read = parseEinvoiceXml(ubl("Invoice", empty + tax("SE123451234501", "VAT")));
    expect(read.supplier_vat_id).toBe("SE123451234501");
  });

  test("the day is read without its time zone", () => {
    for (const zone of ["Z", "+02:00"]) {
      const xml = ubl("Invoice", "").replace("2018-07-31", `2018-07-31${zone}`);
      expect(parseEinvoiceXml(xml).issue_date).toBe("2018-07-31");
    }
  });

  test("a comment and a CDATA block can hold the signs of the other", () => {
    const xml = ubl("Invoice", "", "<!-- <![CDATA[ <cbc:ID>old</cbc:ID> ]]> -->").replace(
      "Säljbolaget & Co",
      "A <!-- B",
    );
    expect(parseEinvoiceXml(xml)).toMatchObject({
      document_number: "2018-112",
      supplier_name: "A <!-- B",
      total: 500,
    });
  });

  test("a line can name the other format", () => {
    const xml = ubl("Invoice", "").replace("Kort", "CrossIndustryInvoice");
    expect(parseEinvoiceXml(xml).document_number).toBe("2018-112");
  });

  test("an order is no invoice", () => {
    const fields = Object.values(parseEinvoiceXml(ubl("Order", tax("SE123451234501", "VAT"))));
    expect(fields).toEqual([null, null, null, null, null, null]);
  });

  test("a signature before the invoice has no say", () => {
    const signed = ubl(
      "Invoice",
      "",
      "<ext:UBLExtensions><cbc:ID>urn:signature</cbc:ID></ext:UBLExtensions>",
    );
    expect(parseEinvoiceXml(signed).document_number).toBe("2018-112");
  });
});
