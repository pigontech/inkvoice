import { describe, expect, test } from "bun:test";
import { PDFArray, PDFDict, PDFDocument, PDFName, type PDFRawStream } from "pdf-lib";
import { buildEinvoicePdf, discountText } from "../services/einvoice-pdf.service";
import { refusalIssue, validateEinvoice } from "../services/einvoice-validator.service";
import { round2 } from "../utils/currency";
import { en16931Category, esc, itemNote, lineTexts, prepareEn16931 } from "../xml/en16931";
import { FacturxZugferdProfile } from "../xml/profiles/facturx-zugferd";
import { FatturaPaProfile } from "../xml/profiles/fatturapa";
import { UblPeppolProfile } from "../xml/profiles/ubl-peppol";
import { XRechnungProfile } from "../xml/profiles/xrechnung";
import type { XmlEarlyPayment, XmlInvoiceData, XmlLineItem } from "../xml/types";
import { paymentTerms, ublNote, ublPaymentTerms } from "../xml/ubl-text";
import { pdfTextRuns } from "./fixtures/pdf-text";

// Unit tests for the EN 16931 layer behind XRechnung and ZUGFeRD. The full
// check against the official KoSIT validator runs in CI
// (.github/workflows/einvoice-conformance.yml).

function line(over: Partial<XmlLineItem>): XmlLineItem {
  return {
    id: "l",
    description: "Beratung",
    quantity: 1,
    unit_price: 100,
    unit: "hour",
    line_total: 100,
    tax_rate: 19,
    tax_amount: 19,
    tax_category_code: "S",
    ...over,
  };
}

function invoice(over: Partial<XmlInvoiceData> = {}): XmlInvoiceData {
  return {
    invoice_number: "RE-1",
    issue_date: "2026-11-02",
    due_date: "2026-11-16",
    currency: "EUR",
    language: "de",
    locale: "de",
    type: "invoice",
    notes: null,
    payment_terms: null,
    subtotal: 100,
    tax_total: 19,
    discount_amount: 0,
    total: 119,
    supplier: {
      name: "Anna Beispiel Design",
      email: "rechnung@example.com",
      phone: "+49 30 1234567",
      address: null,
      street: "Musterstraße 12",
      city: "Berlin",
      postal_code: "10115",
      country: "DE",
      tax_id: "DE123456789",
      tax_number: "12/345/67890",
      bank_details: null,
      iban: "DE02 1203 0000 0000 2020 51",
      bic: "BYLADEM1001",
      account_holder: "Anna Beispiel",
      peppol_endpoint_id: null,
      peppol_scheme_id: null,
    },
    customer: {
      name: "Kunde GmbH",
      email: "buchhaltung@example.org",
      phone: null,
      address_line1: "Marktplatz 2",
      address_line2: null,
      city: "Hamburg",
      state: null,
      postal_code: "20095",
      country: "DE",
      tax_id: "DE987654321",
      tax_number: null,
      einvoice_format: null,
      leitweg_id: null,
      einvoice_receiver_id: null,
      einvoice_receiver_scheme: null,
      siren: null,
      siret: null,
    },
    items: [line({})],
    tax_breakdown: [],
    ...over,
  };
}

describe("VAT categories", () => {
  test("7 % is standard rated, AA is not an EN 16931 code", () => {
    expect(en16931Category("AA", 7, {})).toBe("S");
    expect(en16931Category(null, 7, {})).toBe("S");
  });
  test("a 0 % standard-rated line becomes zero rated", () => {
    expect(en16931Category("S", 0, {})).toBe("Z");
  });
  describe("Kleinunternehmer", () => {
    const sentence = "Umsatzsteuerfrei nach § 19 UStG (Steuerbefreiung für Kleinunternehmer)";
    const small = (category: string, extra: Partial<XmlInvoiceData> = {}) =>
      prepareEn16931(
        invoice({
          kleinunternehmer: true,
          tax_total: 0,
          total: 100,
          items: [line({ tax_rate: 0, tax_amount: 0, tax_category_code: category })],
          ...extra,
        }),
      );

    test("lines are exempt with the § 19 reason, and a note says it once", () => {
      const doc = small("Z");
      expect(doc.groups[0].category).toBe("E");
      expect(doc.groups[0].exemptionReason).toBe(sentence);
      expect(doc.notes).toEqual([`${sentence}.`]);
      expect(small("Z", { notes: "Danke. §19 UStG." }).notes).toEqual(["Danke. §19 UStG."]);
    });

    test("a service under reverse charge doesn't fall under § 19", () => {
      expect(small("AE").notes).toEqual([
        "Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge).",
      ]);
    });

    test("an invoice from before 0.9.0 keeps the words it went out with", () => {
      const doc = small("Z", { before_0_9: true, notes: "§ 19 UStG" });
      expect(doc.groups[0].exemptionReason).toBe("Kleinunternehmer gemäß § 19 UStG");
      expect(doc.notes).toEqual([
        "§ 19 UStG",
        "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.",
      ]);
    });
  });
  test("reverse charge carries the VATEX code and the note", () => {
    const doc = prepareEn16931(
      invoice({
        tax_total: 0,
        total: 100,
        items: [line({ tax_rate: 0, tax_amount: 0, tax_category_code: "AE" })],
      }),
    );
    expect(doc.groups[0].exemptionCode).toBe("VATEX-EU-AE");
    expect(doc.notes.some((n) => n.includes("Steuerschuldnerschaft"))).toBe(true);
  });
});

describe("amounts", () => {
  test("credit notes carry positive amounts and prices", () => {
    const doc = prepareEn16931(
      invoice({
        type: "credit_note",
        subtotal: -100,
        tax_total: -19,
        total: -119,
        items: [line({ unit_price: -100, line_total: -100, tax_amount: -19 })],
      }),
    );
    expect(doc.lines[0].price).toBe(100);
    expect(doc.lines[0].quantity).toBe(1);
    expect(doc.grandTotal).toBe(119);
  });

  test("a negative line is a negative quantity at a positive price", () => {
    const doc = prepareEn16931(
      invoice({
        subtotal: 50,
        tax_total: 9.5,
        total: 59.5,
        items: [
          line({}),
          line({ quantity: 1, unit_price: -50, line_total: -50, tax_amount: -9.5 }),
        ],
      }),
    );
    expect(doc.lines[1]).toMatchObject({ quantity: -1, price: 50, net: -50 });
    expect(doc.lineTotal).toBe(50);
  });

  test("a document discount is split per VAT rate and lowers each base", () => {
    // 420 at 19 % and 300 at 7 %, 50 off (as calculateInvoiceTotals does it)
    const doc = prepareEn16931(
      invoice({
        subtotal: 720,
        discount_amount: 50,
        tax_total: 93.8,
        total: 763.8,
        items: [
          line({ quantity: 6, unit_price: 70, line_total: 420, tax_amount: 79.8 }),
          line({ unit_price: 300, line_total: 300, tax_rate: 7, tax_amount: 21 }),
        ],
      }),
    );
    expect(doc.groups.map((g) => g.allowance)).toEqual([29.17, 20.83]);
    expect(doc.groups.map((g) => g.taxable)).toEqual([390.83, 279.17]);
    expect(doc.groups.map((g) => g.tax)).toEqual([74.26, 19.54]);
    expect(doc.taxBasis).toBe(670);
    expect(doc.grandTotal).toBe(763.8);
  });
});

describe("XML", () => {
  test("XRechnung without Leitweg-ID: invoice number as buyer reference, email addresses", () => {
    const xml = new XRechnungProfile().generateXml(invoice());
    expect(xml).toContain("<cbc:BuyerReference>RE-1</cbc:BuyerReference>");
    expect(xml).toContain(`<cbc:EndpointID schemeID="EM">rechnung@example.com</cbc:EndpointID>`);
    expect(xml).toContain(`<cbc:EndpointID schemeID="EM">buchhaltung@example.org</cbc:EndpointID>`);
    expect(xml).toContain("<cbc:PaymentMeansCode>58</cbc:PaymentMeansCode>");
    expect(xml).toContain("<cbc:ID>DE02120300000000202051</cbc:ID>");
    expect(xml).toContain("<cbc:Telephone>+49 30 1234567</cbc:Telephone>");
  });

  test("ZUGFeRD: payment means, due date and terms after the VAT breakdown", () => {
    const xml = new FacturxZugferdProfile().generateXml(
      invoice({ payment_terms: "14 Tage netto" }),
    );
    expect(xml).toContain("<ram:TypeCode>58</ram:TypeCode>");
    expect(xml).toContain("<ram:IBANID>DE02120300000000202051</ram:IBANID>");
    expect(xml).toContain(`<udt:DateTimeString format="102">20261116</udt:DateTimeString>`);
    expect(xml.indexOf("<ram:ApplicableTradeTax>\n        <ram:CalculatedAmount>")).toBeLessThan(
      xml.indexOf("<ram:SpecifiedTradePaymentTerms>"),
    );
  });
  test("an IBAN from outside the SEPA area is an ordinary transfer (code 30)", () => {
    const data = invoice();
    data.supplier.iban = "TR33 0006 1005 1978 6457 8413 26";

    const ubl = new XRechnungProfile().generateXml(data);
    expect(ubl).toContain("<cbc:PaymentMeansCode>30</cbc:PaymentMeansCode>");
    expect(ubl).toContain("<cbc:ID>TR330006100519786457841326</cbc:ID>");

    const cii = new FacturxZugferdProfile().generateXml(data);
    expect(cii).toContain("<ram:TypeCode>30</ram:TypeCode>");
    expect(cii).toContain("<ram:IBANID>TR330006100519786457841326</ram:IBANID>");
  });

  test("not subject to VAT: no VAT IDs, the Steuernummer identifies the seller", () => {
    const data = invoice({
      tax_total: 0,
      total: 100,
      items: [line({ tax_rate: 0, tax_amount: 0, tax_category_code: "O" })],
    });
    data.customer.country = "CH";
    const ubl = new XRechnungProfile().generateXml(data);
    expect(ubl).not.toContain("DE123456789");
    expect(ubl).not.toContain("DE987654321");
    expect(ubl).toContain(
      "<cac:PartyIdentification><cbc:ID>12/345/67890</cbc:ID></cac:PartyIdentification>",
    );
    // XRechnung wants a 0 rate in the breakdown (BR-DE-14), the line has none (BR-O-05).
    expect(ubl).toMatch(
      /<cac:TaxSubtotal>[\s\S]*<cbc:ID>O<\/cbc:ID>\s*<cbc:Percent>0<\/cbc:Percent>/,
    );
    expect(ubl).not.toMatch(/<cac:ClassifiedTaxCategory>\s*<cbc:ID>O<\/cbc:ID>\s*<cbc:Percent>/);
    const cii = new FacturxZugferdProfile().generateXml(data);
    expect(cii).not.toContain('schemeID="VA"');
    expect(cii).toContain('<ram:ID schemeID="FC">12/345/67890</ram:ID>');
  });

  const period = { start: "2026-10-01", end: "2026-10-31" };

  test("XRechnung: service date as Delivery (BT-72), period as InvoicePeriod (BG-14)", () => {
    const xml = new XRechnungProfile().generateXml(
      invoice({ service_date: "2026-10-31", service_period: period }),
    );
    expect(xml).toContain(
      "<cac:Delivery>\n    <cbc:ActualDeliveryDate>2026-10-31</cbc:ActualDeliveryDate>\n  </cac:Delivery>",
    );
    expect(xml).toContain(
      "<cac:InvoicePeriod>\n    <cbc:StartDate>2026-10-01</cbc:StartDate>\n    <cbc:EndDate>2026-10-31</cbc:EndDate>\n  </cac:InvoicePeriod>",
    );
    // UBL 2.1 element order.
    const at = (tag: string) => xml.indexOf(tag);
    expect(at("<cbc:BuyerReference>")).toBeLessThan(at("<cac:InvoicePeriod>"));
    expect(at("<cac:InvoicePeriod>")).toBeLessThan(at("<cac:AccountingSupplierParty>"));
    expect(at("</cac:AccountingCustomerParty>")).toBeLessThan(at("<cac:Delivery>"));
    expect(at("<cac:Delivery>")).toBeLessThan(at("<cac:PaymentMeans>"));
  });

  test("XRechnung credit note: the period comes before the invoice reference", () => {
    const xml = new XRechnungProfile().generateXml(
      invoice({
        type: "credit_note",
        service_period: period,
        preceding_invoice: { number: "RE-0", issue_date: "2026-10-31" },
      }),
    );
    expect(xml.indexOf("<cac:InvoicePeriod>")).toBeLessThan(xml.indexOf("<cac:BillingReference>"));
    expect(xml).not.toContain("<cac:Delivery>");
  });

  test("ZUGFeRD: service date as delivery event, period after the VAT breakdown", () => {
    const xml = new FacturxZugferdProfile().generateXml(
      invoice({
        service_date: "2026-10-31",
        service_period: period,
        payment_terms: "14 Tage netto",
        discount_amount: 10,
        tax_total: 17.1,
        total: 107.1,
      }),
    );
    expect(xml).toContain(
      `<ram:ActualDeliverySupplyChainEvent>\n        <ram:OccurrenceDateTime><udt:DateTimeString format="102">20261031</udt:DateTimeString></ram:OccurrenceDateTime>`,
    );
    expect(xml).toContain(
      `<ram:StartDateTime><udt:DateTimeString format="102">20261001</udt:DateTimeString></ram:StartDateTime>`,
    );
    expect(xml).toContain(
      `<ram:EndDateTime><udt:DateTimeString format="102">20261031</udt:DateTimeString></ram:EndDateTime>`,
    );
    expect(xml).not.toContain("<ram:ApplicableHeaderTradeDelivery />");
    // CII D16B element order.
    const at = (tag: string) => xml.indexOf(tag);
    expect(at("</ram:ApplicableHeaderTradeAgreement>")).toBeLessThan(
      at("<ram:ApplicableHeaderTradeDelivery>"),
    );
    expect(at("</ram:ApplicableHeaderTradeDelivery>")).toBeLessThan(
      at("<ram:ApplicableHeaderTradeSettlement>"),
    );
    expect(xml.lastIndexOf("</ram:ApplicableTradeTax>")).toBeLessThan(
      at("<ram:BillingSpecifiedPeriod>"),
    );
    expect(at("<ram:BillingSpecifiedPeriod>")).toBeLessThan(
      at("<ram:SpecifiedTradeAllowanceCharge>"),
    );
    expect(at("<ram:SpecifiedTradeAllowanceCharge>")).toBeLessThan(
      at("<ram:SpecifiedTradePaymentTerms>"),
    );
  });

  test("ZUGFeRD without a service date keeps the empty delivery element", () => {
    const xml = new FacturxZugferdProfile().generateXml(invoice());
    expect(xml).toContain("<ram:ApplicableHeaderTradeDelivery />");
    expect(xml).not.toContain("<ram:BillingSpecifiedPeriod>");
  });

  describe("a # that no code is meant by", () => {
    // What the validators read: the rules of BR-CL-08 and BR-DE-18, word for word.
    const noteCode = (note: string) => note.split("#").length > 2 && note.split("#")[1];
    const refusedTerms = (terms: string) => {
      const skonto =
        /(^|\r?\n)#(SKONTO)#TAGE=([0-9]+#PROZENT=[0-9]+\.[0-9]{2})(#BASISBETRAG=-?[0-9]+\.[0-9]{2})?#$/;
      const codes = terms.split(/\r?\n/).filter((line) => line.trim().startsWith("#"));
      return codes.some(
        (line) => !skonto.test(line.trim()) || !/^\s*\n/.test(terms.split(/#.+#/).at(-1) ?? ""),
      );
    };

    test("a note keeps its words behind a real subject code", () => {
      for (const note of [
        "Bestellung #1, #2",
        "#1, #2",
        "#\u{1F4E6}12#",
        "#a\r\nb#",
        "#XYZ# Text",
      ]) {
        expect(ublNote(note)).toBe(`#AAI#${note}`);
        expect(noteCode(ublNote(note))).toBe("AAI");
      }
      // Nothing between the marks that could be a code, or a code that is meant.
      for (const note of ["Bestellung #1", "#1 und #2", "Danke!", "##", "#REG#HRB 12345"]) {
        expect(ublNote(note)).toBe(note);
      }
    });

    test("no line of the payment terms starts with it", () => {
      const terms = "#1: 50 % bei Auftrag\r\n  #2: Rest nach Abnahme\nZahlbar auf Konto #3";
      expect(refusedTerms(terms)).toBe(true);
      expect(ublPaymentTerms(terms)).toBe(
        "- #1: 50 % bei Auftrag\n- #2: Rest nach Abnahme\nZahlbar auf Konto #3",
      );
      expect(refusedTerms(ublPaymentTerms(terms))).toBe(false);
      expect(ublPaymentTerms("Zahlbar in 14 Tagen\r\nauf Konto #3")).toBe(
        "Zahlbar in 14 Tagen\r\nauf Konto #3",
      );
    });

    test("an early payment discount typed as XRechnung wants it stays one", () => {
      const discount = "#SKONTO#TAGE=14#PROZENT=2.00#";
      expect(ublPaymentTerms(`${discount}\nSonst 30 Tage`)).toBe(`${discount}\nSonst 30 Tage`);
      expect(ublPaymentTerms(`30 Tage\n${discount}`)).toBe(`30 Tage\n${discount}\n`);
      for (const terms of [
        `30 Tage\n${discount}`,
        `${discount}\n#5: Rest`,
        `${discount}\nKonto #1 oder #2`,
        `${discount} 14 Tage`,
        "#SKONTO#TAGE=14#PROZENT=2#",
      ]) {
        expect(refusedTerms(terms)).toBe(true);
        expect(refusedTerms(ublPaymentTerms(terms))).toBe(false);
      }
    });

    test("an offered early payment discount comes last, as XRechnung wants it", () => {
      const early: XmlEarlyPayment = {
        text: "2 % Skonto, wenn Sie bis zum 12.11.2026 zahlen: 116,62 € statt 119,00 €",
        days: 10,
        until: "2026-11-12",
        percentage: 2,
        full_amount: 119,
        reduced_amount: 116.62,
      };
      const offering = (over: Partial<XmlEarlyPayment> = {}, data: Partial<XmlInvoiceData> = {}) =>
        invoice({ payment_terms: early.text, early_payment: { ...early, ...over }, ...data });
      const skonto = "#SKONTO#TAGE=10#PROZENT=2.00#\n";
      expect(paymentTerms(offering())).toBe(`${early.text}\n${skonto}`);
      expect(paymentTerms(offering({ percentage: 2.25 }))).toContain("#PROZENT=2.25#\n");
      // The seller's own words before it lose their "#", ours keeps it.
      const typed = offering({}, { payment_terms: `#1: 30 Tage\n#2: netto\n${early.text}` });
      expect(ublPaymentTerms(paymentTerms(typed)!)).toBe(
        `- #1: 30 Tage\n- #2: netto\n${early.text}\n${skonto}`,
      );
      expect(refusedTerms(ublPaymentTerms(paymentTerms(typed)!))).toBe(false);
      // Named when it is not the amount due: paid on the invoice date, before it was issued.
      expect(paymentTerms(offering({}, { prepaid_amount: 19 }))).toContain(
        "#PROZENT=2.00#BASISBETRAG=119.00#\n",
      );

      // No line for a fixed amount, a third decimal, another country or next to a typed one.
      const swiss = { ...invoice().customer, country: "CH" };
      const own = `#SKONTO#TAGE=7#PROZENT=3.00#\n${early.text}`;
      for (const data of [
        offering({ percentage: null }),
        offering({ percentage: 2.125 }),
        offering({}, { customer: swiss }),
        offering({}, { payment_terms: own }),
      ]) {
        expect(paymentTerms(data)).toBe(data.payment_terms);
      }

      const { supplier, customer } = offering();
      const german = offering({}, { supplier, customer: { ...customer, country: "DE" } });
      const xr = new XRechnungProfile().generateXml(german);
      expect(xr).toContain(`<cac:PaymentTerms><cbc:Note>${early.text}\n${skonto}</cbc:Note>`);
      expect(xr).toContain(">119.00</cbc:PayableAmount>");
      expect(new UblPeppolProfile().generateXml(german)).toContain(
        `<cac:PaymentTerms><cbc:Note>${early.text}\n${skonto}</cbc:Note>`,
      );
      expect(new FacturxZugferdProfile().generateXml(german)).toContain(
        `<ram:Description>${early.text}\n${skonto}</ram:Description>`,
      );
      const it = new FatturaPaProfile().generateXml(offering({ percentage: null }));
      expect(it).toMatch(
        /<ImportoPagamento>119\.00<\/ImportoPagamento>\s*<ScontoPagamentoAnticipato>2\.38<\/ScontoPagamentoAnticipato>\s*<DataLimitePagamentoAnticipato>2026-11-12<\/DataLimitePagamentoAnticipato>\s*<\/DettaglioPagamento>/,
      );
    });

    test("XRechnung and PEPPOL use both, ZUGFeRD sends the texts as they are", () => {
      const data = invoice({
        notes: "Bestellung #1, #2",
        payment_terms: "#1: sofort",
        items: [line({ description: "#1, #2 geliefert" })],
      });
      for (const profile of [new XRechnungProfile(), new UblPeppolProfile()]) {
        const xml = profile.generateXml(data);
        expect(xml).toContain("<cbc:Note>#AAI#Bestellung #1, #2</cbc:Note>");
        expect(xml).toContain(
          "<cac:PaymentTerms><cbc:Note>- #1: sofort</cbc:Note></cac:PaymentTerms>",
        );
        expect(xml).toContain("<cbc:Name>#1, #2 geliefert</cbc:Name>");
      }
      const xml = new FacturxZugferdProfile().generateXml(data);
      expect(xml).toContain("<ram:Content>Bestellung #1, #2</ram:Content>");
      expect(xml).toContain("<ram:Description>#1: sofort</ram:Description>");
    });
  });

  test("PEPPOL BIS: the same UBL elements, in schema order", () => {
    const xml = new UblPeppolProfile().generateXml(
      invoice({ service_date: "2026-10-31", service_period: period }),
    );
    const at = (tag: string) => xml.indexOf(tag);
    expect(at("<cbc:DocumentCurrencyCode>")).toBeLessThan(at("<cac:InvoicePeriod>"));
    expect(at("<cac:InvoicePeriod>")).toBeLessThan(at("<cac:AccountingSupplierParty>"));
    expect(at("</cac:AccountingCustomerParty>")).toBeLessThan(at("<cac:Delivery>"));
    expect(at("<cac:Delivery>")).toBeLessThan(at("<cac:TaxTotal>"));
    expect(xml).toContain("<cbc:ActualDeliveryDate>2026-10-31</cbc:ActualDeliveryDate>");
  });

  // A credit note for 10 x 100 at 20 % with 10 % off: stored with negative
  // lines, discount and totals.
  const discountedCredit = () =>
    invoice({
      type: "credit_note",
      subtotal: -1000,
      discount_amount: -100,
      tax_total: -180,
      total: -1080,
      items: [
        line({
          quantity: 10,
          unit_price: -100,
          line_total: -1000,
          tax_rate: 20,
          tax_amount: -200,
        }),
      ],
      tax_breakdown: [
        {
          tax_name: "VAT",
          tax_rate: 20,
          category_code: "S",
          taxable_amount: -900,
          tax_amount: -180,
        },
      ],
    });

  test("PEPPOL BIS credit note keeps its discount, so the totals add up", () => {
    const xml = new UblPeppolProfile().generateXml(discountedCredit());
    expect(xml).toContain('<cbc:Amount currencyID="EUR">100.00</cbc:Amount>');
    expect(xml).toContain(
      '<cbc:LineExtensionAmount currencyID="EUR">1000.00</cbc:LineExtensionAmount>',
    );
    expect(xml).toContain(
      '<cbc:TaxExclusiveAmount currencyID="EUR">900.00</cbc:TaxExclusiveAmount>',
    );
    expect(xml).toContain(
      '<cbc:AllowanceTotalAmount currencyID="EUR">100.00</cbc:AllowanceTotalAmount>',
    );
  });

  test("FatturaPA credit note keeps its discount", () => {
    const xml = new FatturaPaProfile().generateXml(discountedCredit());
    expect(xml).toContain("<Importo>-100.00</Importo>");
    expect(xml).toContain("<ImportoTotaleDocumento>-1080.00</ImportoTotaleDocumento>");
  });

  test("what was paid in advance comes off the amount each format asks for", () => {
    const profiles = [
      new FacturxZugferdProfile(),
      new XRechnungProfile(),
      new UblPeppolProfile(),
      new FatturaPaProfile(),
    ];
    const asked = (prepaid_amount?: number) =>
      profiles.map((profile) =>
        Array.from(
          profile
            .generateXml(invoice({ prepaid_amount }))
            .matchAll(
              /<(?:\w+:)?(\w*Prepaid|DuePayable|Payable|ImportoPagamento)\w*[^>]*>([\d.]+)/g,
            ),
          (m) => m[2],
        ),
      );
    expect(asked()).toEqual([["119.00"], ["119.00"], ["119.00"], ["119.00"]]);
    const partly = ["40.00", "79.00"];
    expect(asked(40)).toEqual([partly, partly, partly, ["79.00"]]);
    const fully = ["119.00", "0.00"];
    expect(asked(119)).toEqual([fully, fully, fully, []]);
  });

  describe("quantity times unit price makes the line's amount", () => {
    // Every format's lines as [quantity, unit price, amount]. UBL has the price
    // after the amount, CII before the quantity.
    const written = (data: XmlInvoiceData): Record<string, [string, string, string][]> => {
      const read = (xml: string, quantity: string, price: string, amount: string) => {
        const all = (tag: string) =>
          [...xml.matchAll(new RegExp(`<${tag}(?: [^>]*)?>([^<]*)</`, "g"))].map((m) => m[1]);
        return data.items.map((_, i): [string, string, string] => [
          all(quantity)[i],
          all(price)[i],
          all(amount)[i],
        ]);
      };
      const ubl = ["cbc:(?:Invoiced|Credited)Quantity", "cbc:PriceAmount"] as const;
      const net = "cbc:LineExtensionAmount";
      return {
        // The document's own total has the same tag in UBL and comes first.
        xrechnung: read(
          new XRechnungProfile().generateXml(data).split("</cac:LegalMonetaryTotal>")[1],
          ...ubl,
          net,
        ),
        peppol: read(
          new UblPeppolProfile().generateXml(data).split("</cac:LegalMonetaryTotal>")[1],
          ...ubl,
          net,
        ),
        zugferd: read(
          new FacturxZugferdProfile().generateXml(data),
          "ram:BilledQuantity",
          "ram:ChargeAmount",
          "ram:LineTotalAmount",
        ),
        fatturapa: read(
          new FatturaPaProfile().generateXml(data),
          "Quantita",
          "PrezzoUnitario",
          "PrezzoTotale",
        ),
      };
    };
    const expectAmounts = (lines: [string, string, string][]) => {
      for (const [quantity, price, amount] of lines) {
        expect(round2(Number(quantity) * Number(price))).toBe(Number(amount));
      }
    };

    test("a small price keeps its decimals, a quantity too", () => {
      const lines = written(
        invoice({
          items: [
            line({ quantity: 1000, unit_price: 0.025, line_total: 25 }),
            line({ quantity: 10000, unit_price: 0.012345, line_total: 123.45, tax_rate: 7 }),
            line({ quantity: 1.125, unit_price: 95, line_total: 106.88 }),
            line({ quantity: 0.1 + 0.2, unit_price: 100, line_total: 30 }),
            line({ quantity: 0.0000005, unit_price: 20000, line_total: 0.01 }),
          ],
        }),
      );
      for (const format of ["xrechnung", "peppol", "zugferd"]) {
        expect(lines[format]).toEqual([
          ["1000", "0.025", "25.00"],
          ["10000", "0.012345", "123.45"],
          ["1.125", "95.00", "106.88"],
          ["0.3", "100.00", "30.00"],
          ["0.0000005", "20000.00", "0.01"],
        ]);
      }
      expect(lines.fatturapa).toEqual([
        ["1000.00", "0.025", "25.00"],
        ["10000.00", "0.012345", "123.45"],
        ["1.125", "95.00", "106.88"],
        ["0.30", "100.00", "30.00"],
        ["0.0000005", "20000.00", "0.01"],
      ]);
    });

    test("a net price of a gross one has four decimals, more where they are needed", () => {
      const items = [
        line({ quantity: 1, unit_price: 8.403361, line_total: 8.4 }),
        line({ quantity: 200, unit_price: 8.403361, line_total: 1680.67 }),
        line({ quantity: 1000, unit_price: 8.403361, line_total: 8403.36 }),
        line({ quantity: 1e6, unit_price: 8.403361, line_total: 8403361.34 }),
      ];
      const lines = written(invoice({ prices_include_tax: true, items }));
      for (const format of ["xrechnung", "peppol", "zugferd", "fatturapa"]) {
        const prices = lines[format].map(([, price]) => price);
        expect(prices).toEqual(["8.4034", "8.40335", "8.40336", "8.40336134"]);
        expectAmounts(lines[format]);
      }
    });

    test("lines that carry a cent of the net total say so in their price", () => {
      // 200 x 2.50 with 19 % tax: the net total is 420.17, not 200 x 2.10.
      const items = [2.11, 2.1].map((line_total) => line({ unit_price: 2.10084, line_total }));
      const lines = written(invoice({ prices_include_tax: true, items }));
      for (const format of ["xrechnung", "peppol", "zugferd", "fatturapa"]) {
        expect(lines[format].map(([, price]) => price)).toEqual(["2.11", "2.1008"]);
      }
    });

    test("a price that is a share of a quote comes from the amount, on its credit note too", () => {
      const items = [
        line({ quantity: 3333, unit_price: 0.06, line_total: 199.87, tax_rate: 7 }),
        line({ quantity: 7.25, unit_price: 31.12, line_total: 225.64 }),
      ];
      const lines = written(invoice({ items }));
      const credit = written(
        invoice({
          type: "credit_note",
          total: -119,
          items: items.map((item) => ({
            ...item,
            unit_price: -item.unit_price,
            line_total: -item.line_total,
          })),
        }),
      );
      const [first] = lines.xrechnung;
      expect(first).toEqual(["3333", "0.059967", "199.87"]);
      for (const format of ["xrechnung", "peppol", "zugferd", "fatturapa"]) {
        expectAmounts(lines[format]);
        expectAmounts(credit[format]);
      }
      expect(credit.xrechnung).toEqual(lines.xrechnung);
      expect(credit.zugferd).toEqual(lines.zugferd);
    });

    test("ten decimals at most, eight in FatturaPA, and in France four and six", () => {
      const items = [
        line({ quantity: 1 / 3, unit_price: 100, line_total: 33.33 }),
        line({ quantity: 50000, unit_price: 1.658333, line_total: 82916.67, tax_rate: 20 }),
      ];
      const data = invoice({ prices_include_tax: true, items });
      const lines = written(data);
      expect(lines.xrechnung.map((l) => l.slice(0, 2))).toEqual([
        ["0.3333333333", "100.00"],
        ["50000", "1.6583334"],
      ]);
      expect(lines.fatturapa[0][0]).toBe("0.33333333");

      const { supplier } = data;
      const france = written({ ...data, supplier: { ...supplier, country: "FR" } });
      for (const format of ["zugferd", "peppol"]) {
        for (const [quantity, price] of france[format]) {
          expect(quantity).toMatch(/^\d{1,19}(\.\d{1,4})?$/); // BR-FR-DEC-02
          expect(price).toMatch(/^\d{1,19}(\.\d{1,6})?$/); // BR-FR-DEC-03
        }
        expect(france[format][0][0]).toBe("0.3333");
      }
    });
  });

  test("PEPPOL BIS and FatturaPA without a discount have no discount element", () => {
    expect(new UblPeppolProfile().generateXml(invoice())).not.toContain("<cac:AllowanceCharge>");
    expect(new FatturaPaProfile().generateXml(invoice())).not.toContain("<ScontoMaggiorazione>");
  });
});

describe("validator", () => {
  test("XRechnung needs phone, email, postcode and city", () => {
    const data = invoice();
    data.supplier.phone = null;
    data.customer.postal_code = null;
    const codes = validateEinvoice(data, "xrechnung-ubl").map((i) => i.code);
    expect(codes).toContain("xr_seller_phone");
    expect(codes).toContain("xr_buyer_city_postcode");
    expect(validateEinvoice(data, "zugferd").map((i) => i.code)).not.toContain("xr_seller_phone");
  });

  test("totals stored before the discount fix are flagged", () => {
    const data = invoice({
      subtotal: 100,
      discount_amount: 10,
      tax_total: 19, // VAT on the undiscounted amount
      total: 109,
    });
    expect(validateEinvoice(data).map((i) => i.code)).toContain("en16931_totals");
  });

  test("VAT that is 1.00 off its rate gets no e-invoice; FatturaPA allows a cent", () => {
    const off = (tax: number, type: "invoice" | "credit_note" = "invoice") => {
      const sign = type === "invoice" ? 1 : -1;
      const items = [
        line({ unit_price: sign * 500, line_total: sign * 500, tax_amount: sign * tax }),
      ];
      return invoice({
        type,
        items,
        subtotal: sign * 500,
        tax_total: sign * tax,
        total: sign * (500 + tax),
      });
    };
    expect(refusalIssue(off(95.99))).toBeNull();
    expect(refusalIssue(off(96))?.code).toBe("vat_rounding");
    expect(refusalIssue(off(94))?.params).toEqual({
      rate: "19",
      stated: "94.00",
      expected: "95.00",
    });
    expect(refusalIssue(off(96, "credit_note"))?.code).toBe("vat_rounding_credit_note");
    expect(refusalIssue(off(95.01), "fatturapa")).toBeNull();
    expect(refusalIssue(off(95.02), "fatturapa")?.message).toContain("0.02 or more");
  });

  test("a cent of imported VAT never lands on a 0 % rate", () => {
    const zero = line({ tax_rate: 0, tax_amount: 0, tax_category_code: "Z" });
    const data = invoice({ items: [zero], tax_total: 0.01, total: 100.01 });
    expect(prepareEn16931(data).groups[0].tax).toBe(0);
  });

  test("a seller without USt-IdNr and Steuernummer is an error", () => {
    const data = invoice();
    data.supplier.tax_id = null;
    data.supplier.tax_number = null;
    expect(validateEinvoice(data).map((i) => i.code)).toContain("seller_tax_registration");
  });
  test("category O stands alone and needs a Steuernummer", () => {
    const data = invoice({
      subtotal: 200,
      tax_total: 19,
      total: 219,
      items: [line({}), line({ id: "o", tax_rate: 0, tax_amount: 0, tax_category_code: "O" })],
    });
    data.supplier.tax_number = null;
    const codes = validateEinvoice(data).map((i) => i.code);
    expect(codes).toContain("not_subject_mixed");
    expect(codes).toContain("not_subject_tax_number");
  });

  test("an intra-community supply needs a service date and both VAT IDs", () => {
    const supply = {
      tax_total: 0,
      total: 100,
      items: [line({ tax_rate: 0, tax_amount: 0, tax_category_code: "K" })],
    };
    expect(validateEinvoice(invoice(supply)).map((i) => i.code)).toContain(
      "intra_community_delivery",
    );
    const dated = invoice({ ...supply, service_date: "2026-10-30" });
    expect(validateEinvoice(dated).map((i) => i.code)).not.toContain("intra_community_delivery");
    expect(validateEinvoice(dated).map((i) => i.code)).not.toContain("intra_community_vat_ids");
    dated.customer.tax_id = null;
    expect(validateEinvoice(dated).map((i) => i.code)).toContain("intra_community_vat_ids");
  });

  test("an intra-community supply sends the customer's address as the deliver-to address", () => {
    const data = invoice({
      tax_total: 0,
      total: 100,
      service_date: "2026-10-30",
      items: [line({ tax_rate: 0, tax_amount: 0, tax_category_code: "K" })],
    });
    data.customer = { ...data.customer, country: "AT", city: "Wien", postal_code: "1010" };
    const ubl = new XRechnungProfile().generateXml(data);
    expect(ubl).toMatch(
      /<cac:Delivery>\s*<cbc:ActualDeliveryDate>2026-10-30<\/cbc:ActualDeliveryDate>\s*<cac:DeliveryLocation>\s*<cac:Address>[\s\S]*<cbc:CityName>Wien<\/cbc:CityName>\s*<cbc:PostalZone>1010<\/cbc:PostalZone>\s*<cac:Country><cbc:IdentificationCode>AT<\/cbc:IdentificationCode>/,
    );
    const cii = new FacturxZugferdProfile().generateXml(data);
    expect(cii).toMatch(
      /<ram:ShipToTradeParty>[\s\S]*<ram:CountryID>AT<\/ram:CountryID>[\s\S]*<\/ram:ShipToTradeParty>\s*<ram:ActualDeliverySupplyChainEvent>/,
    );
    // Without category K nothing but the date goes in the delivery group.
    const plain = invoice({ service_date: "2026-10-30" });
    expect(new XRechnungProfile().generateXml(plain)).not.toContain("<cac:DeliveryLocation>");
    expect(new FacturxZugferdProfile().generateXml(plain)).not.toContain("<ram:ShipToTradeParty>");
  });
});

describe("VAT IDs in XRechnung and ZUGFeRD", () => {
  type Party = { country: string; tax_id: string | null; tax_number?: string | null };
  const data = (seller: Partial<Party>, buyer: Partial<Party>, category = "S") => {
    const base = invoice(
      category === "S"
        ? {}
        : {
            tax_total: 0,
            total: 100,
            service_date: "2026-10-30",
            items: [line({ tax_rate: 0, tax_amount: 0, tax_category_code: category })],
          },
    );
    return {
      ...base,
      supplier: { ...base.supplier, ...seller },
      customer: { ...base.customer, ...buyer },
    };
  };
  /** The IDs with their schemes, those of the seller first. */
  const xrechnung = (d: XmlInvoiceData) =>
    [
      ...new XRechnungProfile()
        .generateXml(d)
        .matchAll(
          /<cbc:CompanyID>([^<]*)<\/cbc:CompanyID>\s*<cac:TaxScheme>\s*<cbc:ID>(\w+)|<cac:PartyIdentification>\s*<cbc:ID>([^<]*)/g,
        ),
    ].map((m) => (m[3] ? `ID ${m[3]}` : `${m[2]} ${m[1]}`));
  const zugferd = (d: XmlInvoiceData) =>
    [
      ...new FacturxZugferdProfile()
        .generateXml(d)
        .matchAll(
          /<ram:ID schemeID="(VA|FC)">([^<]*)|<ram:(?:Seller|Buyer)TradeParty>\s*<ram:ID>([^<]*)/g,
        ),
    ].map((m) => (m[3] ? `ID ${m[3]}` : `${m[1]} ${m[2]}`));
  const both = (d: XmlInvoiceData) => {
    const ids = zugferd(d);
    expect(xrechnung(d)).toEqual(ids.map((id) => id.replace(/^VA/, "VAT")));
    return ids;
  };
  const issues = (d: XmlInvoiceData, format = "xrechnung-ubl") =>
    validateEinvoice(d, format)
      .filter((i) => /vat_id|vat_format/.test(i.code))
      .map((i) => `${i.severity} ${i.code} ${i.params?.example ?? ""}`.trim());

  test("are written without spaces and signs, in capitals", () => {
    const typed = data(
      { tax_id: "de 123 456 789", tax_number: null },
      { country: "AT", tax_id: "atu 123.456-78" },
    );
    expect(both(typed)).toEqual(["VA DE123456789", "VA ATU12345678"]);
    expect(issues(typed)).toEqual([]);
    const swiss = data({}, { country: "CH", tax_id: "CHE-123.456.789 MWST" }, "G");
    expect(both(swiss).at(-1)).toBe("VA CHE123456789MWST");
    const greek = data({}, { country: "GR", tax_id: "el 123456789" }, "K");
    expect(both(greek).at(-1)).toBe("VA EL123456789");
    expect([...issues(swiss), ...issues(greek)]).toEqual([]);
    expect(issues(data({ tax_id: "123456789" }, {}))).toEqual(["error seller_vat_format"]);
  });

  test("a customer's number without a country stays out", () => {
    const german = (category?: string) => data({}, { tax_id: "136695976" }, category);
    expect(both(german())).toEqual(["VA DE123456789", "FC 12/345/67890"]);
    for (const format of ["xrechnung-ubl", "zugferd"]) {
      expect(issues(german(), format)).toEqual(["warning peppol_buyer_vat_id DE123456789"]);
      expect(issues(german("AE"), format)).toEqual(["error peppol_buyer_vat_id DE123456789"]);
      expect(issues(german("K"), format)).toEqual(["error peppol_buyer_vat_id DE123456789"]);
    }
    const american = (category?: string) =>
      data({}, { country: "US", tax_id: "12-3456789" }, category);
    expect(both(american())).toEqual(["VA DE123456789", "FC 12/345/67890"]);
    expect(issues(american())).toEqual([]);
    expect(issues(american("AE"))).toEqual(["error reverse_charge_vat_ids"]);
    const none = data({}, { tax_id: "none" }, "AE");
    expect(both(none)).toEqual(["VA DE123456789", "FC 12/345/67890"]);
    expect(issues(none)).toEqual(["error peppol_buyer_vat_id DE123456789"]);
    expect(issues(american("K"))).toEqual(["error intra_community_vat_ids"]);
  });

  test("a seller's number without a country is the tax number", () => {
    const seller = (country: string, tax_id: string, category?: string) =>
      data({ country, tax_id, tax_number: null }, {}, category);
    const turkish = seller("TR", "1234567890");
    expect(both(turkish)).toEqual(["ID 1234567890", "FC 1234567890", "VA DE987654321"]);
    expect(issues(turkish)).toEqual([]);
    expect(issues(seller("US", "12-3456789", "AE"))).toEqual([]);
    expect(issues(seller("US", "12-3456789", "G"))).toEqual(["error peppol_export_vat_id"]);
    expect(issues(seller("TR", "1234567890", "K"))).toEqual(["error intra_community_vat_ids"]);
    // A tax number of its own comes first.
    const named = data({ country: "TR", tax_id: "1234567890", tax_number: "42" }, {});
    expect(both(named)).toEqual(["ID 42", "FC 42", "VA DE987654321"]);
    expect(issues(seller("AT", "U12345678"))).toEqual(["error peppol_seller_vat_id ATU12345678"]);
    expect(issues(seller("AT", "atu12345678"))).toEqual([]);
  });

  test("PEPPOL names each number once, as before", () => {
    const peppol = data({ country: "NL", tax_id: "123456789B01" }, { tax_id: "136695976" }, "AE");
    expect(issues(peppol, "peppol")).toEqual([
      "error peppol_seller_vat_id NL123456789B01",
      "error peppol_buyer_vat_id DE123456789",
    ]);
  });
});

describe("hybrid PDF", () => {
  test("discount row: minus on an invoice, plus on a credit note, never two signs", () => {
    const invoiceRow = discountText(100, "EUR", "de-DE");
    const creditRow = discountText(-100, "EUR", "de-DE");
    expect(invoiceRow.startsWith("- ")).toBe(true);
    expect(creditRow.startsWith("+ ")).toBe(true);
    expect(creditRow.slice(2)).toBe(invoiceRow.slice(2));
    expect(creditRow).not.toMatch(/[-\u2212]/);
  });

  test("is PDF/A-3 with Factur-X metadata, an embedded font and the XML attached", async () => {
    const data = invoice();
    const xml = new FacturxZugferdProfile().generateXml(data);
    const { pdfBytes } = await buildEinvoicePdf({ data, facturXml: xml });
    const pdf = await PDFDocument.load(pdfBytes, { updateMetadata: false });
    const catalog = pdf.catalog;

    const metadata = catalog.lookup(PDFName.of("Metadata")) as PDFRawStream;
    const xmp = new TextDecoder().decode(metadata.contents);
    expect(xmp).toContain("<pdfaid:part>3</pdfaid:part>");
    expect(xmp).toContain("<fx:DocumentFileName>factur-x.xml</fx:DocumentFileName>");
    expect(xmp).toContain("<fx:ConformanceLevel>EN 16931</fx:ConformanceLevel>");

    const intents = catalog.lookup(PDFName.of("OutputIntents"), PDFArray);
    expect(intents.size()).toBe(1);
    const af = catalog.lookup(PDFName.of("AF"), PDFArray);
    const spec = af.lookup(0, PDFDict);
    expect(spec.get(PDFName.of("AFRelationship"))?.toString()).toBe("/Alternative");
    expect(pdf.context.trailerInfo.ID).toBeTruthy();

    // The font is embedded (no standard 14 font reference left).
    const raw = new TextDecoder("latin1").decode(pdfBytes);
    expect(raw).not.toContain("/Helvetica");
  });

  test("renders structured seller address once when free-text address is also set, and falls back otherwise", async () => {
    const both = invoice();
    both.supplier = {
      ...both.supplier,
      address: "Example Str. 1\n12345 Berlin",
      street: "Example Str. 1",
      postal_code: "12345",
      city: "Berlin",
      country: "DE",
    };
    const { pdfBytes: bothPdf } = await buildEinvoicePdf({
      data: both,
      facturXml: new FacturxZugferdProfile().generateXml(both),
    });
    const bothRuns = await pdfTextRuns(bothPdf);
    expect(bothRuns.filter((t) => t === "Example Str. 1")).toEqual(["Example Str. 1"]);
    expect(bothRuns.filter((t) => t === "12345 Berlin")).toEqual(["12345 Berlin"]);

    const fallback = invoice();
    fallback.supplier = {
      ...fallback.supplier,
      address: "Example Str. 1\r\n12345 Berlin",
      street: null,
      postal_code: null,
      city: null,
      country: "DE",
    };
    const { pdfBytes: fallbackPdf } = await buildEinvoicePdf({
      data: fallback,
      facturXml: new FacturxZugferdProfile().generateXml(fallback),
    });
    const fallbackRuns = await pdfTextRuns(fallbackPdf);
    expect(fallbackRuns).toContain("Example Str. 1");
    expect(fallbackRuns).toContain("12345 Berlin");
    expect(fallbackRuns).toContain("DE");
  });

  test("shows a unit price with its own decimals, as the XML has it", async () => {
    const [item] = invoice().items;
    const data = invoice({
      items: [{ ...item, quantity: 8000, unit_price: 0.0125, line_total: 100 }],
    });
    const facturXml = new FacturxZugferdProfile().generateXml(data);
    expect(facturXml).toContain("<ram:ChargeAmount>0.0125</ram:ChargeAmount>");
    const { pdfBytes } = await buildEinvoicePdf({ data, facturXml });
    const runs = (await pdfTextRuns(pdfBytes)).map((run) => run.replace(/\s/g, " "));
    const from = runs.indexOf("8.000");
    expect(runs.slice(from, from + 3)).toEqual(["8.000", "0,0125 €", "100,00 €"]);

    // One that went out before 0.9.0 keeps its cents.
    const old = await buildEinvoicePdf({ data: { ...data, before_0_9: true }, facturXml });
    const oldRuns = (await pdfTextRuns(old.pdfBytes)).map((run) => run.replace(/\s/g, " "));
    expect(oldRuns).toContain("0,01 €");
    expect(oldRuns).not.toContain("0,0125 €");

    const inclusive = invoice({
      prices_include_tax: true,
      items: [{ ...item, unit_price: 100.0084, line_total: 100.01 }],
    });
    const gross = await buildEinvoicePdf({ data: inclusive, facturXml });
    const grossRuns = (await pdfTextRuns(gross.pdfBytes)).map((run) => run.replace(/\s/g, " "));
    expect(grossRuns.filter((run) => run === "100,01 €")).toHaveLength(2);
  });

  test("shows what was paid in advance and what is still open", async () => {
    const data = invoice({ prepaid_amount: 40 });
    const { pdfBytes } = await buildEinvoicePdf({ data, facturXml: "<xml/>" });
    const runs = (await pdfTextRuns(pdfBytes)).map((run) => run.replace(/\s/g, " "));
    const from = runs.indexOf("Gesamtbetrag");
    expect(runs.slice(from, from + 6)).toEqual([
      "Gesamtbetrag",
      "119,00 €",
      "Bezahlter Betrag",
      "- 40,00 €",
      "Offener Betrag",
      "79,00 €",
    ]);
  });

  test("a long invoice goes on over the next pages, with the total on the last", async () => {
    const [item] = invoice().items;
    const data = {
      ...invoice(),
      items: Array.from({ length: 60 }, (_, i) => ({ ...item, description: `Entry ${i + 1}` })),
    };
    const { pdfBytes } = await buildEinvoicePdf({ data, facturXml: "<xml/>" });
    const count = (await PDFDocument.load(pdfBytes)).getPageCount();
    expect(count).toBe(3);
    const pages = [];
    for (let i = 0; i < count; i++) pages.push(await pdfTextRuns(pdfBytes, i));
    for (const it of data.items) {
      expect(pages.filter((runs) => runs.includes(it.description))).toHaveLength(1);
    }
    expect(pages.every((runs) => runs.includes("Beschreibung"))).toBe(true);
    expect(pages.map((runs) => runs.includes("Gesamtbetrag"))).toEqual([false, false, true]);
    expect(pages[1]).toContain("Seite 2 von 3");
  });
});

test("control characters XML does not allow are left out", () => {
  expect(esc("a\u000bb\u0000 & c\td\ne\uffff")).toBe("ab &amp; c\td\ne");
});

describe("the customer's receiver ID", () => {
  const to = (over: Partial<XmlInvoiceData["customer"]>) =>
    invoice({ customer: { ...invoice().customer, ...over } });
  const issues = (over: Partial<XmlInvoiceData["customer"]>, format: string) =>
    validateEinvoice(to(over), format)
      .filter((i) => /buyer_(scheme|receiver|address)/.test(i.code))
      .map((i) => `${i.severity} ${i.code}`);
  const vat = { einvoice_receiver_scheme: "9930", einvoice_receiver_id: "DE123456789" };

  test("goes into all three formats with its scheme", () => {
    const ubl = `<cbc:EndpointID schemeID="9930">DE123456789</cbc:EndpointID>`;
    expect(new XRechnungProfile().generateXml(to(vat))).toContain(ubl);
    expect(new UblPeppolProfile().generateXml(to(vat))).toContain(ubl);
    expect(new FacturxZugferdProfile().generateXml(to(vat))).toContain(
      `<ram:URIID schemeID="9930">DE123456789</ram:URIID>`,
    );
    for (const format of ["xrechnung-ubl", "zugferd", "peppol"]) {
      expect(issues(vat, format)).toEqual([]);
    }
  });

  test("without a scheme the email address takes its place, except on PEPPOL", () => {
    const bare = { einvoice_receiver_id: "12345" };
    const email = `schemeID="EM">buchhaltung@example.org<`;
    const xrechnung = new XRechnungProfile().generateXml(to(bare));
    expect(xrechnung).toContain(email);
    expect(xrechnung).not.toContain("12345<");
    expect(new FacturxZugferdProfile().generateXml(to(bare))).toContain(email);
    const buyer = new UblPeppolProfile()
      .generateXml(to(bare))
      .split("<cac:AccountingCustomerParty>")[1];
    expect(buyer).not.toContain("EndpointID");
    expect(issues(bare, "xrechnung-ubl")).toEqual(["warning buyer_scheme_missing"]);
    expect(issues(bare, "zugferd")).toEqual(["warning buyer_scheme_missing"]);
    expect(issues(bare, "peppol")).toEqual(["error peppol_buyer_address"]);
  });

  test("without an email either, XRechnung has no address and ZUGFeRD leaves it out", () => {
    const bare = { einvoice_receiver_id: "12345", email: null };
    expect(issues(bare, "xrechnung-ubl").sort()).toEqual([
      "error xr_buyer_address",
      "warning buyer_scheme_missing",
    ]);
    expect(issues(bare, "zugferd")).toEqual(["warning buyer_scheme_missing"]);
    const buyer = new FacturxZugferdProfile()
      .generateXml(to(bare))
      .split("<ram:BuyerTradeParty>")[1];
    expect(buyer.split("</ram:BuyerTradeParty>")[0]).not.toContain("URIID");
  });

  test("a scheme that isn't on the list is an error, one PEPPOL lacks only there", () => {
    const unknown = { ...vat, einvoice_receiver_scheme: "VAT" };
    for (const format of ["xrechnung-ubl", "zugferd", "peppol"]) {
      expect(issues(unknown, format)).toEqual(["error buyer_scheme_unknown"]);
    }
    const email = { einvoice_receiver_scheme: "EM", einvoice_receiver_id: "a@example.org" };
    expect(issues(email, "xrechnung-ubl")).toEqual([]);
    expect(issues(email, "peppol")).toEqual(["error peppol_buyer_scheme"]);
  });

  test("other characters are an error on PEPPOL and a warning elsewhere", () => {
    const slash = { ...vat, einvoice_receiver_id: "12/345" };
    expect(issues(slash, "peppol")).toEqual(["error buyer_receiver_id"]);
    expect(issues(slash, "zugferd")).toEqual(["warning buyer_receiver_id"]);
  });

  test("a Leitweg-ID comes first, but PEPPOL sends to the receiver ID", () => {
    const both = { ...vat, leitweg_id: "04011000-1234512345-06" };
    const leitweg = `<cbc:EndpointID schemeID="0204">04011000-1234512345-06</cbc:EndpointID>`;
    expect(new XRechnungProfile().generateXml(to(both))).toContain(leitweg);
    expect(new UblPeppolProfile().generateXml(to(both))).toContain(`schemeID="9930"`);
    const only = to({ leitweg_id: "04011000-1234512345-06" });
    expect(new UblPeppolProfile().generateXml(only)).toContain(leitweg);
    expect(issues({ leitweg_id: "04011000-1234512345-06" }, "peppol")).toEqual([]);
  });
});

describe("headings and texts between the lines", () => {
  const heading = (text: string, after: number) => ({ kind: "heading" as const, text, after });
  const words = (text: string, after: number) => ({ kind: "text" as const, text, after });
  const subtotal = (after: number, amount: number) => ({
    kind: "subtotal" as const,
    text: "Zwischensumme",
    after,
    amount,
  });
  const items = ["A", "B", "C"].map((description) => line({ description }));
  const placed = (...between: NonNullable<XmlInvoiceData["between"]>) => {
    const texts = lineTexts({ items, between });
    return [texts.items.map(itemNote), texts.document];
  };

  test("a text goes to the item above it, one above the first item to the document", () => {
    expect(placed()).toEqual([[null, null, null], []]);
    expect(placed(words("top", 0), words("a", 1), words("a2", 1), words("c", 3))).toEqual([
      ["a\na2", null, "c"],
      ["top"],
    ]);
  });

  test("a heading goes to each of its items, a text right below it to the first of them", () => {
    expect(placed(heading("H", 0), words("below", 0), words("b", 2), heading("I", 2))).toEqual([
      ["H\nbelow", "H\nb", "I"],
      [],
    ]);
  });

  test("a subtotal ends the section, and a heading without an item goes to the document", () => {
    expect(placed(heading("H", 0), subtotal(1, 100), words("a", 1))).toEqual([
      ["H\na", null, null],
      [],
    ]);
    expect(placed(heading("one", 1), heading("two", 1), heading("end", 3), words("x", 3))).toEqual([
      [null, "two", "two"],
      ["one", "end", "x"],
    ]);
  });

  test("a text that is empty in XML is left out", () => {
    expect(placed(words(" \u0001 ", 1), heading("\u0002", 1))).toEqual([[null, null, null], []]);
  });

  const data = invoice({
    subtotal: 300,
    tax_total: 57,
    total: 357,
    items,
    notes: "Danke #1, #2",
    between: [
      words("Umbau & <Bad>", 0),
      heading("Erdgeschoss", 0),
      subtotal(2, 200),
      words("Farbe #1, #2", 3),
    ],
  });
  const all = (xml: string, element: string) =>
    [...xml.matchAll(new RegExp(`<${element}>([^<]*)</${element}>`, "g"))].map(([, text]) => text);

  test("XRechnung and ZUGFeRD have a note for each, and no line without a price", () => {
    const xrechnung = new XRechnungProfile().generateXml(data);
    expect(all(xrechnung, "cbc:Note")).toEqual([
      "Umbau &amp; &lt;Bad&gt;",
      "#AAI#Danke #1, #2",
      "Erdgeschoss",
      "Erdgeschoss",
      "#AAI#Farbe #1, #2",
    ]);
    expect(xrechnung.match(/<cac:InvoiceLine>/g)).toHaveLength(3);
    const cii = new FacturxZugferdProfile().generateXml(data);
    expect(all(cii, "ram:Content")).toEqual([
      "Umbau &amp; &lt;Bad&gt;",
      "Danke #1, #2",
      "Erdgeschoss",
      "Erdgeschoss",
      "Farbe #1, #2",
    ]);
    for (const xml of [xrechnung, cii]) expect(xml).not.toContain("Zwischensumme");
  });

  test("PEPPOL has one note for the document", () => {
    const [document, ...lines] = all(new UblPeppolProfile().generateXml(data), "cbc:Note");
    expect(document).toBe("#AAI#Umbau &amp; &lt;Bad&gt;\nDanke #1, #2");
    expect(lines).toEqual(["Erdgeschoss", "Erdgeschoss", "#AAI#Farbe #1, #2"]);
  });

  test("FatturaPA has them in the description and in reasons of 200 characters", () => {
    const long = "Lavori di ristrutturazione – ".repeat(9);
    const xml = new FatturaPaProfile().generateXml({
      ...data,
      between: [words(long, 0), ...(data.between ?? [])],
    });
    const reasons = all(xml, "Causale");
    expect(reasons).toHaveLength(3);
    for (const reason of reasons) expect(reason.length).toBeLessThanOrEqual(200);
    expect(`${reasons[0]} ${reasons[1]}`).toBe(long.replaceAll("–", "-").trim());
    expect(all(xml, "Descrizione")).toEqual([
      "Erdgeschoss - A",
      "Erdgeschoss - B",
      "C - Farbe #1, #2",
    ]);
  });

  test("the built-in page shows them in their order, with the subtotal", async () => {
    const { pdfBytes } = await buildEinvoicePdf({ data, facturXml: "<x/>" });
    const runs = (await pdfTextRuns(pdfBytes)).map((run) => run.replace(/\s/g, " "));
    const order = ["Umbau & <Bad>", "Erdgeschoss", "A", "B", "200,00 €", "C", "Farbe #1, #2"];
    const at = order.map((text) => runs.indexOf(text));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });
});
