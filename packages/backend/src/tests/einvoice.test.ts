import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { resolveEinvoiceFormat } from "../services/einvoice.service";
import { parseEinvoiceXml } from "../services/einvoice-inbox.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-einvoice.db";
let app: Hono;
let token: string;

function authed(path: string, opts: RequestInit = {}) {
  const headers: Record<string, string> = {
    ...((opts.headers as Record<string, string>) || {}),
    Authorization: `Bearer ${token}`,
  };
  if (!(opts.body instanceof FormData) && opts.method && opts.method !== "GET") {
    headers["Content-Type"] = "application/json";
  }
  return app.request(new Request(`http://localhost${path}`, { ...opts, headers }));
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123456";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();

  initDatabase();
  runMigrations();
  await seed();
  app = createApp();

  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "testpass123456" }),
  });
  token = ((await res.json()) as any).data.token;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

describe("E-invoice emission", () => {
  let customerId: string;
  let invoiceId: string;
  let govCustomerId: string;
  let govInvoiceId: string;

  test("setup customers", async () => {
    const res = await authed("/api/v1/customers", {
      method: "POST",
      body: JSON.stringify({
        name: "Kunde GmbH",
        email: "kunde@example.com",
        country: "DE",
        tax_id: "DE987654321",
        address_line1: "Marktplatz 2",
        city: "Hamburg",
        postal_code: "20095",
        einvoice_format: "zugferd",
      }),
    });
    customerId = ((await res.json()) as any).data.id;

    const gov = await authed("/api/v1/customers", {
      method: "POST",
      body: JSON.stringify({
        name: "Stadtverwaltung",
        country: "DE",
        leitweg_id: "04011000-1234512345-06",
      }),
    });
    govCustomerId = ((await gov.json()) as any).data.id;
  });

  test("setup company settings + invoices", async () => {
    const putRes = await authed("/api/v1/settings", {
      method: "PUT",
      body: JSON.stringify({
        company_name: "Muster GmbH",
        company_tax_id: "DE123456789",
        company_tax_number: "12/345/67890",
        company_country: "DE",
        company_street: "Hauptstraße 1",
        company_city: "Berlin",
        company_postal_code: "10115",
        einvoice_enabled: "true",
      }),
    });
    expect(putRes.status).toBe(200);
    const settingsBody = (await putRes.json()) as any;
    expect(settingsBody.data.company_name).toBe("Muster GmbH");

    const inv = await authed("/api/v1/invoices", {
      method: "POST",
      body: JSON.stringify({
        customer_id: customerId,
        issue_date: "2026-08-01",
        currency: "EUR",
        items: [
          { description: "Beratung", quantity: 2, unit_price: 500 },
          { description: "Dokumentation", quantity: 1, unit_price: 200 },
        ],
      }),
    });
    invoiceId = ((await inv.json()) as any).data.id;
    await authed(`/api/v1/invoices/${invoiceId}/mark-sent`, { method: "POST" });

    const gov = await authed("/api/v1/invoices", {
      method: "POST",
      body: JSON.stringify({
        customer_id: govCustomerId,
        issue_date: "2026-08-01",
        currency: "EUR",
        items: [{ description: "Planung", quantity: 1, unit_price: 900 }],
      }),
    });
    govInvoiceId = ((await gov.json()) as any).data.id;
    await authed(`/api/v1/invoices/${govInvoiceId}/mark-sent`, { method: "POST" });
  });

  test("emit ZUGFeRD hybrid PDF", async () => {
    const res = await authed(`/api/v1/invoices/${invoiceId}/einvoice/emit`, { method: "POST" });
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as any;
    expect(data.format).toBe("zugferd");
    expect(data.xml).toContain("CrossIndustryInvoice");
    expect(data.xml).toContain("Muster GmbH");
    expect(data.xml).toContain("DE123456789");

    // The PDF's bytes are not in the JSON, they are downloaded from the record.
    expect(data).not.toHaveProperty("pdf");
    const pdf = await authed(`/api/v1/invoices/${invoiceId}/einvoices/${data.id}/pdf`);
    expect(pdf.status).toBe(200);
    expect((await pdf.text()).startsWith("%PDF-")).toBe(true);
    expect(data.issues.filter((i: any) => i.severity === "error")).toEqual([]);
    // EN 16931 profile, CII schema order: postcode first in addresses
    expect(data.xml).toContain("<ram:ID>urn:cen.eu:en16931:2017</ram:ID>");
    expect(data.xml.indexOf("<ram:PostcodeCode>10115")).toBeLessThan(
      data.xml.indexOf("<ram:LineOne>Hauptstraße 1"),
    );
    expect(data.xml).toContain(`<ram:ID schemeID="FC">12/345/67890</ram:ID>`);
  });

  test("emit XRechnung for Leitweg-ID customer", async () => {
    const res = await authed(`/api/v1/invoices/${govInvoiceId}/einvoice/emit`, { method: "POST" });
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as any;
    expect(data.format).toBe("xrechnung-ubl");
    expect(data.xml).toContain("Invoice");
    expect(data.xml).toContain("urn:oasis:names:specification:ubl");
    expect(data.xml).toContain("04011000-1234512345-06");
    // XRechnung is an XML document, its record has no PDF.
    const pdf = await authed(`/api/v1/invoices/${govInvoiceId}/einvoices/${data.id}/pdf`);
    expect(pdf.status).toBe(404);
    // The XRechnung 3.0 CustomizationID the KoSIT validator matches on
    expect(data.xml).toContain(
      "<cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</cbc:CustomizationID>",
    );
    expect(data.xml).toContain("<cbc:BuyerReference>04011000-1234512345-06</cbc:BuyerReference>");
    expect(data.xml).toContain("<cac:PaymentMeans>");
    // UBL schema order: PartyName before PostalAddress, CityName before PostalZone
    const seller = data.xml.slice(data.xml.indexOf("<cac:AccountingSupplierParty>"));
    expect(seller.indexOf("<cac:PartyName>")).toBeLessThan(seller.indexOf("<cac:PostalAddress>"));
    expect(seller.indexOf("<cbc:CityName>")).toBeLessThan(seller.indexOf("<cbc:PostalZone>"));
    // XRechnung needs a seller phone and email: missing here, so flagged as errors
    const codes = data.issues.map((i: any) => i.code);
    expect(codes).toContain("xr_seller_phone");
    expect(codes).toContain("xr_seller_email");
  });

  test("check lists what the e-invoice misses without creating one", async () => {
    const count = async () =>
      ((await (await authed(`/api/v1/invoices/${govInvoiceId}/einvoices`)).json()) as any).data
        .length;
    const before = await count();
    const res = await authed(`/api/v1/invoices/${govInvoiceId}/einvoice/check`);
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as any;
    expect(data.format).toBe("xrechnung-ubl");
    // No phone number in the settings: XRechnung needs one (BR-DE-6).
    expect(data.issues.map((i: any) => i.code)).toContain("xr_seller_phone");
    expect(await count()).toBe(before);
    expect((await authed("/api/v1/invoices/nope/einvoice/check")).status).toBe(404);
  });

  test("an XML download works for a number outside Latin-1", async () => {
    const pattern = (value: string) =>
      authed("/api/v1/settings", {
        method: "PUT",
        body: JSON.stringify({ invoice_number_pattern: value }),
      });
    await pattern("ŞA-{SEQ4}");
    const inv = await authed("/api/v1/invoices", {
      method: "POST",
      body: JSON.stringify({
        customer_id: customerId,
        issue_date: "2026-08-01",
        currency: "EUR",
        items: [{ description: "Beratung", quantity: 1, unit_price: 100 }],
      }),
    });
    const { id } = ((await inv.json()) as any).data;
    await authed(`/api/v1/invoices/${id}/mark-sent`, { method: "POST" });
    await pattern("");
    const res = await authed(`/api/v1/invoices/${id}/xml/xrechnung-ubl`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe(
      "attachment; filename=\"_A-0001-xrechnung-ubl.xml\"; filename*=UTF-8''%C5%9EA-0001-xrechnung-ubl.xml",
    );
  });

  // An invoice over 119.00, sent; `pay` records a payment and `amounts` makes
  // the e-invoice and reads its total, prepaid amount and amount due.
  async function sentInvoice(fields: Record<string, unknown> = {}) {
    const post = async (path: string, body: unknown = {}) => {
      const res = await authed(path, { method: "POST", body: JSON.stringify(body) });
      expect(res.status).toBeLessThan(300);
      return ((await res.json()) as any).data;
    };
    const { id } = await post("/api/v1/invoices", {
      customer_id: customerId,
      issue_date: "2026-12-18",
      due_date: "2027-01-01",
      currency: "EUR",
      items: [{ description: "Beratung", quantity: 1, unit_price: 100, tax_rate: 19 }],
      ...fields,
    });
    await post(`/api/v1/invoices/${id}/mark-sent`);
    return {
      pay: (amount: number, payment_date: string, extra = {}) =>
        post(`/api/v1/invoices/${id}/payments`, { amount, payment_date, ...extra }),
      amounts: async () => {
        const { xml } = await post(`/api/v1/invoices/${id}/einvoice/emit`);
        return xml.match(/(?<=<ram:(?:GrandTotal|TotalPrepaid|DuePayable)Amount>)[^<]+/g);
      },
    };
  }

  test("payments up to the invoice date come off the amount due, later ones don't", async () => {
    const { pay, amounts } = await sentInvoice();
    expect(await amounts()).toEqual(["119.00", "119.00"]);
    await pay(40, "2026-12-17");
    expect(await amounts()).toEqual(["119.00", "40.00", "79.00"]);
    await pay(9, "2026-12-18");
    expect(await amounts()).toEqual(["119.00", "49.00", "70.00"]);
    await pay(70, "2026-12-19");
    expect(await amounts()).toEqual(["119.00", "49.00", "70.00"]);
  });

  test("nothing is due once the invoice was paid in advance, also with a discount or too much", async () => {
    const overpaid = await sentInvoice();
    await overpaid.pay(120, "2026-12-17");
    expect(await overpaid.amounts()).toEqual(["119.00", "119.00", "0.00"]);

    const discounted = await sentInvoice({
      cash_discount_type: "percentage",
      cash_discount_value: 2,
      cash_discount_days: 7,
    });
    await discounted.pay(116.62, "2026-12-18", { apply_cash_discount: true });
    expect(await discounted.amounts()).toEqual(["119.00", "119.00", "0.00"]);
  });

  test("list + download records", async () => {
    const list = await authed(`/api/v1/invoices/${invoiceId}/einvoices`);
    expect(list.status).toBe(200);
    const items = ((await list.json()) as any).data;
    expect(items.length).toBe(1);
    expect(items[0].has_xml).toBe(1);
    expect(items[0].has_pdf).toBe(1);

    const xmlRes = await authed(`/api/v1/invoices/${invoiceId}/einvoices/${items[0].id}/xml`);
    expect(xmlRes.status).toBe(200);
    expect(await xmlRes.text()).toContain("CrossIndustryInvoice");

    const pdfRes = await authed(`/api/v1/invoices/${invoiceId}/einvoices/${items[0].id}/pdf`);
    expect(pdfRes.status).toBe(200);
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
    expect(new TextDecoder().decode(pdfBytes).includes("%PDF-")).toBe(true);
  });
});

describe("E-invoice inbox", () => {
  test("import + parse CII (ZUGFeRD) XML", async () => {
    const cii = `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"
  xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"
  xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
  <rsm:ExchangedDocument><ram:ID>RE-IN-4711</ram:ID><ram:IssueDateTime><udt:DateTimeString format="102">2026-07-15</udt:DateTimeString></ram:IssueDateTime></rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>
    <ram:ApplicableHeaderTradeAgreement>
      <ram:SellerTradeParty><ram:Name>Lieferant AG</ram:Name><ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">DE111222333</ram:ID></ram:SpecifiedTaxRegistration></ram:SellerTradeParty>
      <ram:BuyerTradeParty><ram:Name>Einkäufer GmbH</ram:Name></ram:BuyerTradeParty>
    </ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeSettlement>
      <ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation><ram:GrandTotalAmount>1234.56</ram:GrandTotalAmount></ram:SpecifiedTradeSettlementHeaderMonetarySummation>
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;
    const form = new FormData();
    form.append("file", new File([cii], "rechnung.xml", { type: "application/xml" }));

    const res = await authed("/api/v1/einvoices/inbox/import", { method: "POST", body: form });
    expect(res.status).toBe(201);
    const { data } = (await res.json()) as any;
    expect(data.duplicate).toBe(false);

    const itemRes = await authed(`/api/v1/einvoices/inbox/${data.id}`);
    const item = ((await itemRes.json()) as any).data;
    expect(item.parse_status).toBe("ok");
    expect(item.document_number).toBe("RE-IN-4711");
    expect(item.issue_date).toBe("2026-07-15");
    expect(item.supplier_name).toBe("Lieferant AG");
    expect(item.supplier_vat_id).toBe("DE111222333");
    expect(item.currency).toBe("EUR");
    expect(item.total).toBe(1234.56);

    // duplicate import is rejected
    const dup = await authed("/api/v1/einvoices/inbox/import", { method: "POST", body: form });
    expect(dup.status).toBe(200);
    expect(((await dup.json()) as any).data.duplicate).toBe(true);
  });

  test("parse UBL (XRechnung) XML", async () => {
    const parsed = parseEinvoiceXml(`<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2">
  <cbc:ID xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">XRE-99</cbc:ID>
  <cbc:IssueDate xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">2026-06-01</cbc:IssueDate>
  <cbc:DocumentCurrencyCode xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">EUR</cbc:DocumentCurrencyCode>
  <cac:AccountingSupplierParty xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2">
    <cac:Party><cac:PartyLegalEntity><cbc:RegistrationName>Lieferant AG</cbc:RegistrationName></cac:PartyLegalEntity>
    <cac:PartyTaxScheme><cbc:CompanyID>DE111222333</cbc:CompanyID></cac:PartyTaxScheme></cac:Party>
  </cac:AccountingSupplierParty>
  <cac:LegalMonetaryTotal><cbc:TaxInclusiveAmount currencyID="EUR">999.99</cbc:TaxInclusiveAmount></cac:LegalMonetaryTotal>
</Invoice>`);
    expect(parsed.document_number).toBe("XRE-99");
    expect(parsed.issue_date).toBe("2026-06-01");
    expect(parsed.supplier_name).toBe("Lieferant AG");
    expect(parsed.supplier_vat_id).toBe("DE111222333");
    expect(parsed.total).toBe(999.99);
    expect(parsed.currency).toBe("EUR");
  });

  test("CII dates (format 102) are kept as ISO dates", () => {
    const parsed = parseEinvoiceXml(`<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"
  xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"
  xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
  <rsm:ExchangedDocument><ram:ID>RE-102</ram:ID><ram:IssueDateTime><udt:DateTimeString format="102">20260715</udt:DateTimeString></ram:IssueDateTime></rsm:ExchangedDocument>
</rsm:CrossIndustryInvoice>`);
    expect(parsed.issue_date).toBe("2026-07-15");
  });

  test("status transitions + raw download", async () => {
    const list = await authed("/api/v1/einvoices/inbox");
    expect(list.status).toBe(200);
    const items = ((await list.json()) as any).data;
    const first = items[0];

    const raw = await authed(`/api/v1/einvoices/inbox/${first.id}/raw`);
    expect(raw.status).toBe(200);
    expect(await raw.text()).toContain("CrossIndustryInvoice");

    const status = await authed(`/api/v1/einvoices/inbox/${first.id}/status`, {
      method: "POST",
      body: JSON.stringify({ status: "processed" }),
    });
    expect(status.status).toBe(200);

    const del = await authed(`/api/v1/einvoices/inbox/${first.id}`, { method: "DELETE" });
    expect(del.status).toBe(200);
  });
});

describe("E-invoice format resolution", () => {
  test("customer override wins; Leitweg-ID forces XRechnung", () => {
    expect(resolveEinvoiceFormat({ customerFormat: "xrechnung", settingFormat: "zugferd" })).toBe(
      "xrechnung-ubl",
    );
    expect(resolveEinvoiceFormat({ customerFormat: null, settingFormat: null })).toBe("zugferd");
    expect(resolveEinvoiceFormat({ customerFormat: "zugferd", leitwegId: "0401-1-1" })).toBe(
      "xrechnung-ubl",
    );
  });
});
