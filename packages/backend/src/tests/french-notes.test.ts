/**
 * What an invoice of a business in France has to say: the notes on recovery
 * costs, late payment and the early-payment discount, and what it bills. The
 * business saves the texts, an invoice keeps the ones it was issued with, and
 * nobody else's invoice changes.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { validateEinvoice } from "../services/einvoice-validator.service";
import {
  createConsolidated,
  createCreditNote,
  createInvoice,
  duplicateInvoice,
  finaliseForSending,
  getInvoice,
  updateInvoice,
} from "../services/invoice.service";
import { renderInvoiceHtml } from "../services/pdf.service";
import { updateSettings } from "../services/settings.service";
import type { OperationKind } from "../types/invoice";
import { formatDateStr, todayIso } from "../utils/date";
import { resetEnvCache } from "../utils/env";
import { buildXmlInvoiceData } from "../xml/build-data";
import { FacturxZugferdProfile } from "../xml/profiles/facturx-zugferd";

const TEST_DB = "./data/test-french-notes.db";
const RECOVERY = "Indemnité forfaitaire pour frais de recouvrement : 40 €.";
const LATE = "Pénalités de retard : taux de la BCE & 10 points.";
const NO_DISCOUNT = "Escompte pour paiement anticipé : néant.";
const VAT = "Seule la TVA correspondant au prix payé ouvre droit à déduction.";
const SERVICES = "Nature des opérations : prestations de services";
const OFFER = { cash_discount_type: "percentage", cash_discount_value: 2, cash_discount_days: 10 };

const SAVED = {
  company_country: "FR",
  french_notes_enabled: "true",
  french_operation_kind: "services",
  french_note_recovery_costs: RECOVERY,
  french_note_late_payment: LATE,
  french_note_no_discount: NO_DISCOUNT,
  french_note_discount_vat: VAT,
};

let customer: string;

function removeDb() {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  removeDb();
  initDatabase();
  runMigrations();
  await seed();
  updateSettings({
    currency: "EUR",
    base_currency: "EUR",
    locale: "fr",
    company_email: "facture@example.fr",
    ...SAVED,
  });
  customer = createCustomer({
    name: "Client SAS",
    country: "FR",
    city: "Lyon",
    email: "compta@example.fr",
  }).id;
});

afterAll(() => {
  resetEnvCache();
  closeDatabase();
  removeDb();
});

const draft = (more: Partial<Parameters<typeof createInvoice>[0]> = {}) =>
  createInvoice({
    customer_id: customer,
    issue_date: todayIso(),
    items: [{ description: "Conseil", quantity: 1, unit_price: 1000, tax_rate: 20 }],
    ...more,
  }).id;
const issued = (more: Parameters<typeof draft>[0] = {}) => finaliseForSending(draft(more))!.id;

const xml = (id: string) => new FacturxZugferdProfile().generateXml(buildXmlInvoiceData(id));
/** The business process and the notes with a subject code, in the order of the file. */
const french = (id: string) => ({
  process: /BusinessProcessSpecified[^>]*>\s*<ram:ID>([^<]+)/.exec(xml(id))?.[1],
  notes: [...xml(id).matchAll(/<ram:Content>([^<]*)<\/ram:Content><ram:SubjectCode>(\w+)/g)].map(
    ([, text, code]) => [code, text],
  ),
});
const NOTES = [
  ["PMT", RECOVERY],
  ["PMD", LATE.replace("&", "&amp;")],
  ["AAB", NO_DISCOUNT],
];

describe("an invoice from France", () => {
  test("has the notes and what it bills in its e-invoice and on paper", () => {
    const id = issued();
    expect(french(id)).toEqual({ process: "S1", notes: NOTES });
    const html = renderInvoiceHtml(id)!;
    expect(html).toContain(
      [SERVICES, RECOVERY, LATE.replace("&", "&amp;"), NO_DISCOUNT].join("<br>"),
    );
  });

  test("keeps what it was issued with", () => {
    const id = issued();
    const before = xml(id);
    updateSettings({ french_note_late_payment: "Autre texte", french_operation_kind: "goods" });
    expect(xml(id)).toBe(before);
    updateSettings({ french_notes_enabled: "false" });
    expect(xml(id)).toBe(before);
    updateSettings(SAVED);
  });

  test("names the discount it offers instead of saying that there is none", () => {
    const id = issued({ ...OFFER, locale: "en" });
    const [, , [code, text]] = french(id).notes;
    expect(code).toBe("AAB");
    expect(text).toMatch(/^Escompte de 2\s%.*1\s176,00.*1\s200,00/);
    expect(text).toEndWith(`€. ${VAT}`);
    // The line under the total has the offer already, so only the sentence on the VAT is left.
    const html = renderInvoiceHtml(id)!;
    expect(html).toContain(`${LATE.replace("&", "&amp;")}<br>${VAT}`);
    expect(html).not.toContain(NO_DISCOUNT);
    expect(html).not.toContain("Escompte de 2");
  });

  test("names the month of the offer in French there, and in English beside English words", () => {
    updateSettings({ date_format: "D MMMM YYYY" });
    const id = issued({ ...OFFER, locale: "en" });
    const until = (language: "fr" | "en") =>
      formatDateStr(getInvoice(id)!.discount_offer!.until, "D MMMM YYYY", undefined, language);
    expect(french(id).notes[2][1]).toContain(until("fr"));
    expect(buildXmlInvoiceData(id).early_payment!.text).toContain(until("en"));
    updateSettings({ date_format: "YYYY-MM-DD" });
  });

  test("leaves out the sentence on the VAT where there is none, or none was saved", () => {
    const free = [{ description: "Conseil", quantity: 1, unit_price: 1000, tax_rate: 0 }];
    expect(french(issued({ ...OFFER, items: free })).notes[2][1]).not.toContain(VAT);
    updateSettings({ french_note_discount_vat: "" });
    expect(french(issued(OFFER)).notes[2][1]).toMatch(/^Escompte de 2\s%.*[^ ]$/);
    updateSettings(SAVED);
  });

  test("says what it bills without the notes too", () => {
    updateSettings({ french_notes_enabled: "false" });
    const id = issued({ operation_kind: "both" });
    updateSettings(SAVED);
    expect(french(id)).toEqual({ process: "M1", notes: [] });
    const html = renderInvoiceHtml(id)!;
    expect(html).toContain("livraisons de biens et prestations de services</");
    expect(html).not.toContain(RECOVERY);
  });

  test("a credit note has the notes in its e-invoice only, and says on paper what it bills", () => {
    const made = createCreditNote(issued({ operation_kind: "goods" }));
    if (!made.success) throw new Error(made.error);
    const { id } = finaliseForSending(made.data.id)!;
    expect(french(id)).toEqual({ process: "B1", notes: NOTES });
    expect(renderInvoiceHtml(id)).toContain("Nature des opérations : livraisons de biens</");
    expect(renderInvoiceHtml(id)).not.toContain(RECOVERY);
  });

  test("a draft shows what it would say", () => {
    const id = draft();
    expect(french(id).notes).toEqual(NOTES);
    expect(renderInvoiceHtml(id)).toContain(RECOVERY);
  });
});

describe("the check of an e-invoice from France", () => {
  const codes = (id: string, format = "zugferd", more: object = {}) =>
    validateEinvoice({ ...buildXmlInvoiceData(id), ...more }, format)
      .map((issue) => issue.code)
      .filter((code) => code.startsWith("fr_"));

  test("names what a platform there refuses", () => {
    updateSettings({ france_sender_siren: "552 100 554" });
    const id = issued();
    expect(codes(id)).toEqual([]);
    expect(xml(id)).toContain('schemeID="0002">552100554<');
    expect(
      codes(id, "zugferd", {
        french: null,
        supplier: { ...buildXmlInvoiceData(id).supplier, siren: "5521" },
        invoice_number: "F 1",
        due_date: "2020-01-01",
        tax_breakdown: [{ ...buildXmlInvoiceData(id).tax_breakdown[0], tax_rate: 19 }],
      }),
    ).toEqual([
      "fr_notes",
      "fr_operation",
      "fr_seller_siren",
      "fr_invoice_number",
      "fr_vat_rate",
      "fr_due_date",
    ]);
    updateSettings({ france_sender_siren: "" });
  });

  test("also at the customer, on a credit note and in another currency", () => {
    const id = issued();
    const { customer: buyer, supplier } = buildXmlInvoiceData(id);
    expect(
      codes(id, "zugferd", {
        type: "credit_note",
        currency: "USD",
        supplier: { ...supplier, siren: "552100554", email: null },
        customer: { ...buyer, email: null, siret: "40483304800022", siren: "123456789" },
      }),
    ).toEqual([
      "fr_buyer_siret",
      "fr_seller_address",
      "fr_buyer_address",
      "fr_credit_note",
      "fr_euro_vat",
    ]);
  });

  test("leaves other countries and formats alone", () => {
    const id = issued();
    expect(codes(id)).toEqual(["fr_seller_siren"]);
    expect(codes(id, "peppol")).toEqual([]);
    updateSettings({ company_country: "DE" });
    expect(codes(id)).toEqual([]);
    updateSettings(SAVED);
  });
});

describe("an e-invoice from France", () => {
  test("in another currency has its VAT in euro too, at the rate of the invoice", () => {
    const file = xml(issued({ currency: "USD", exchange_rate: 0.85317 }));
    expect(file).toMatch(
      /<ram:TaxCurrencyCode>EUR<\/ram:TaxCurrencyCode>\s*<ram:InvoiceCurrencyCode>USD</,
    );
    expect(file).toMatch(
      /currencyID="USD">200\.00<\/ram:TaxTotalAmount>\s*<ram:TaxTotalAmount currencyID="EUR">170\.63</,
    );
    for (const rate of [{ currency: "USD", exchange_rate: 1 }, {}]) {
      expect(xml(issued(rate))).not.toContain("TaxCurrencyCode");
    }
  });

  test("has its fixed words in French, unless it is from before", () => {
    const id = issued({
      discount_type: "percentage",
      discount_value: 10,
      items: [{ description: "Conseil", quantity: 1, unit_price: 100, tax_rate: 0 }],
    });
    const data = buildXmlInvoiceData(id);
    for (const line of [...data.items, ...data.tax_breakdown]) {
      Object.assign(line, { tax_category_code: "AE", category_code: "AE" });
    }
    const words = (before_0_9: boolean) =>
      new FacturxZugferdProfile().generateXml({ ...data, before_0_9 });
    expect(words(false)).toContain("<ram:Content>Autoliquidation.<");
    expect(words(false)).toContain("<ram:Reason>Remise<");
    expect(words(true)).toContain("Steuerschuldnerschaft");
    expect(words(true)).toContain("<ram:Reason>Rabatt<");
  });
});

describe("what an invoice bills", () => {
  const body = (operation_kind?: OperationKind | null) => ({
    customer_id: customer,
    issue_date: todayIso(),
    items: [{ description: "Livres", quantity: 1, unit_price: 10 }],
    ...(operation_kind !== undefined && { operation_kind }),
  });

  test("goes by the invoice, else by the settings", () => {
    updateSettings({ french_operation_kind: "both" });
    expect(french(issued()).process).toBe("M1");
    expect(french(issued({ operation_kind: "goods" })).process).toBe("B1");
    updateSettings({ french_operation_kind: "" });
    expect(french(issued()).process).toBeUndefined();
    updateSettings(SAVED);
  });

  test("an update that does not name it keeps it, null gives it back to the settings", () => {
    const id = draft({ operation_kind: "goods" });
    expect(updateInvoice(id, body())!.operation_kind).toBe("goods");
    expect(updateInvoice(id, body("both"))!.operation_kind).toBe("both");
    expect(updateInvoice(id, body(null))!.operation_kind).toBeNull();
  });

  test("goes along to a copy and to a merged draft, if the drafts agree", () => {
    const goods = draft({ operation_kind: "goods" });
    expect(duplicateInvoice(goods)!.operation_kind).toBe("goods");
    const merge = (invoice_ids: string[]) =>
      createConsolidated({ customer_id: customer, invoice_ids }).operation_kind;
    expect(merge([goods, draft({ operation_kind: "goods" })])).toBe("goods");
    expect(merge([draft({ operation_kind: "goods" }), draft()])).toBeNull();
  });
});

describe("nothing changes", () => {
  const plain = (id: string) => {
    expect(french(id)).toEqual({ process: undefined, notes: [] });
    expect(renderInvoiceHtml(id)).not.toContain(RECOVERY);
  };

  test("for an invoice from before, and until the texts are saved", () => {
    const old = issued();
    getDb().run("UPDATE invoices SET french_notes = NULL, operation_kind = NULL WHERE id = ?", [
      old,
    ]);
    plain(old);
    updateSettings({ french_notes_enabled: "", french_operation_kind: "" });
    plain(issued());
    updateSettings(SAVED);
  });

  test("outside France", () => {
    updateSettings({ company_country: "BE" });
    plain(issued({ operation_kind: "goods" }));
    updateSettings(SAVED);
  });

  test("the API does not return the stored notes", () => {
    expect(getInvoice(issued())).not.toHaveProperty("french_notes");
  });
});
