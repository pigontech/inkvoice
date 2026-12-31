// The five built-in templates print invoices, credit notes and quotes. Each
// document has to say what it is, and only an invoice may ask for money.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import Mustache from "mustache";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { BUILTIN_TEMPLATES, readTemplateFile } from "../services/builtin-templates";
import { createCustomer } from "../services/customer.service";
import {
  createCreditNote,
  createInvoice,
  finaliseForSending,
  getInvoice,
} from "../services/invoice.service";
import {
  buildInvoiceContext,
  buildQuoteContext,
  renderInvoiceHtml,
  renderQuoteHtml,
} from "../services/pdf.service";
import { createQuote, getQuote, publishQuote } from "../services/quote.service";
import { updateSettings } from "../services/settings.service";
import { createTemplate } from "../services/template.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-template-documents.db";
const IBAN = "DE89 3704 0044 0532 0130 00";
const lines = [{ description: "Consulting", quantity: 1, unit_price: 500, tax_rate: 20 }];
let customerId = "";
/** The invoice that the credit note takes back in full. */
let invoiceId = "";
let creditId = "";
let quoteId = "";

function sentInvoice(): string {
  const { id } = createInvoice({
    customer_id: customerId,
    issue_date: "2026-12-01",
    due_date: "2026-12-31",
    payment_terms: "Net 30",
    currency: "EUR",
    items: lines,
  });
  finaliseForSending(id);
  return id;
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  updateSettings({
    company_name: "Acme",
    company_iban: IBAN,
    company_bic: "COBADEFFXXX",
    pdf_epc_qr_enabled: "true",
    pdf_qr_code_enabled: "true",
    public_url: "https://billing.example.com",
    date_format: "DD.MM.YYYY",
  });
  customerId = createCustomer({ name: "Beispiel AG" }).id;
  invoiceId = sentInvoice();
  const credit = createCreditNote(invoiceId);
  if (!credit.success) throw new Error(credit.error);
  creditId = credit.data.id;
  finaliseForSending(creditId);
  quoteId = createQuote({
    customer_id: customerId,
    issue_date: "2026-12-01",
    valid_until: "2027-01-15",
    currency: "EUR",
    items: lines,
  }).id;
  publishQuote(quoteId);
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

/** The words on the page, without the styles and the markup. */
function words(file: string, context: unknown): string {
  return Mustache.render(readTemplateFile(file), context)
    .replace(/<style[\s\S]*?<\/style>|<!--[\s\S]*?-->|<title>[\s\S]*?<\/title>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|\s+/g, " ");
}

describe("the context of a document", () => {
  test("an invoice has none of the credit note's fields", () => {
    const context = buildInvoiceContext(invoiceId)!;
    for (const field of ["is_credit_note", "document_title", "corrected_invoice", "is_quote"]) {
      expect(context).not.toHaveProperty(field);
    }
  });

  test("a credit note names itself and the invoice it corrects", () => {
    expect(buildInvoiceContext(creditId)).toMatchObject({
      is_credit_note: true,
      document_title: "Credit note",
      corrected_invoice: {
        number: getInvoice(invoiceId)!.invoice_number,
        date: "01.12.2026",
      },
    });
  });

  test("a credit note without an invoice names none", () => {
    const credit = createCreditNote(sentInvoice());
    if (!credit.success) throw new Error(credit.error);
    getDb().run("UPDATE invoices SET reference_invoice_id = NULL WHERE id = ?", [credit.data.id]);
    const context = buildInvoiceContext(credit.data.id)!;
    expect(context).toMatchObject({ is_credit_note: true });
    expect(context).not.toHaveProperty("corrected_invoice");
    for (const { file } of BUILTIN_TEMPLATES) {
      expect(words(file, { ...context, notes: null })).not.toMatch(/For invoice/i);
    }
  });
});

/** 1,000 requests at 0.025, before or with tax. */
const requests = (pricesIncludeTax: boolean) => ({
  customer_id: customerId,
  issue_date: "2026-12-01",
  currency: "EUR",
  prices_include_tax: pricesIncludeTax,
  items: [{ description: "Requests", quantity: 1000, unit_price: 0.025, tax_rate: 20 }],
});

test("a unit price has its own decimals on every document, amounts have cents", () => {
  const { id } = createInvoice(requests(false));
  finaliseForSending(id);
  const credit = createCreditNote(id);
  if (!credit.success) throw new Error(credit.error);
  const quote = createQuote({ ...requests(false), valid_until: "2027-01-15" });

  expect(buildInvoiceContext(id)!.items[0]).toMatchObject({
    formatted_unit_price: "€0.025",
    formatted_line_total: "€25.00",
  });
  expect(buildInvoiceContext(credit.data.id)!.items[0].formatted_unit_price).toBe("-€0.025");
  expect(buildQuoteContext(quote.id)!.items[0].formatted_unit_price).toBe("€0.025");
});

test("a net price worked out from one including tax keeps the usual decimals", () => {
  const { id } = createInvoice(requests(true));
  // 0.025 without 20 % is stored as 0.020833.
  expect(getInvoice(id)!.items[0].unit_price).toBe(0.020833);
  expect(buildInvoiceContext(id)!.items[0].formatted_unit_price).toBe("€0.02");
  const quote = createQuote({ ...requests(true), valid_until: "2027-01-15" });
  expect(buildQuoteContext(quote.id)!.items[0].formatted_unit_price).toBe("€0.02");
});

describe.each(BUILTIN_TEMPLATES)("$name", ({ file }) => {
  test("a credit note says that it is one and asks for no money", () => {
    const context = buildInvoiceContext(creditId)!;
    const page = words(file, { ...context, notes: null });
    const number = getInvoice(invoiceId)!.invoice_number;
    expect(page).toContain("Credit note");
    expect(page).toContain(`${number} dated 01.12.2026`);
    expect(page).not.toContain(IBAN);
    // The only invoice on the page is the one it corrects.
    expect(page.replace(/For invoice/i, "")).not.toMatch(/\binvoice\b|\bdue\b|\bpay/i);
    expect(page).toContain("-€600.00");
  });

  test("a due date and terms that came with an import are not printed on it", () => {
    const context = buildInvoiceContext(creditId)!;
    const page = words(file, { ...context, due_date: "01.02.2020", payment_terms: "Net 30" });
    expect(page).not.toContain("01.02.2020");
    expect(page).not.toContain("Net 30");
  });

  test("a quote says that it is one and is not due", () => {
    const page = words(file, buildQuoteContext(quoteId));
    expect(page).toContain("Quote");
    expect(page).toMatch(/Valid until:? 15\.01\.2027/i);
    expect(page).not.toMatch(/\binvoice\b|\bdue\b|\bpay/i);
  });

  test("an invoice still says so and asks for the money", () => {
    const page = words(file, buildInvoiceContext(sentInvoice()));
    expect(page).toContain("Invoice");
    expect(page).not.toMatch(/credit note|\bquote\b/i);
    expect(page).toContain("31.12.2026");
    expect(page).toContain("Scan to pay");
  });

  test("notes keep their lines, without empty ones around them", () => {
    const id = sentInvoice();
    const notes = "Thank you.\nPlease name the number.\n\nSee you soon";
    getDb().run("UPDATE invoices SET notes = ? WHERE id = ?", [`\n${notes}\n\n`, id]);
    const html = Mustache.render(readTemplateFile(file), buildInvoiceContext(id));
    const element = html.match(/<div([^>]*)>(Thank you\.[^<]*)</)!;
    expect(element[2]).toBe(notes);
    // Minimal says it in its styles, the others at the element.
    expect(`${element[1]}${html.match(/\.footer \.note-text \{[^}]*\}/)}`).toContain(
      "white-space: pre-line",
    );
  });
});

describe("document title in <head>", () => {
  const headTitles = (html: string): string[] => {
    const head = html.slice(0, html.search(/<\/head>/i));
    return [...head.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title>/gi)].map((match) => match[1]);
  };

  test("an invoice gets its title and number in <head>", () => {
    const number = getInvoice(invoiceId)!.invoice_number;
    const html = renderInvoiceHtml(invoiceId)!;
    expect(headTitles(html)).toEqual([`Invoice ${number}`]);
  });

  test("a quote in another language uses that language's document kind", () => {
    const germanQuote = createQuote({
      customer_id: customerId,
      issue_date: "2026-12-01",
      valid_until: "2027-01-15",
      currency: "EUR",
      locale: "de",
      items: lines,
    });
    const number = getQuote(germanQuote.id)!.quote_number;
    const html = renderQuoteHtml(germanQuote.id)!;
    expect(headTitles(html)).toEqual([`Angebot ${number}`]);
  });

  test("special characters in the document number are escaped", () => {
    const id = sentInvoice();
    const specialNumber = `INV-${id.slice(0, 6)}-<2026>&"1"`;
    getDb().run("UPDATE invoices SET invoice_number = ? WHERE id = ?", [specialNumber, id]);
    const html = renderInvoiceHtml(id)!;
    expect(headTitles(html)).toEqual([
      `Invoice INV-${id.slice(0, 6)}-&lt;2026&gt;&amp;&quot;1&quot;`,
    ]);
  });

  test("a template with its own <title> in <head> keeps it", () => {
    const custom = createTemplate({
      name: "Own Title",
      html_content:
        "<!DOCTYPE html><html><head><title>Custom {{invoice_number}}</title></head><body>{{invoice_number}}</body></html>",
    });
    const { id } = createInvoice({
      customer_id: customerId,
      issue_date: "2026-12-01",
      currency: "EUR",
      template_id: custom.id,
      items: lines,
    });
    const number = getInvoice(id)!.invoice_number;
    const html = renderInvoiceHtml(id)!;
    expect(headTitles(html)).toEqual([`Custom ${number}`]);
  });

  test("an SVG <title> in <body> does not stop <head> from getting the document title", () => {
    const withSvg = createTemplate({
      name: "Svg Title",
      html_content:
        '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><svg><title>Logo</title></svg>{{invoice_number}}</body></html>',
    });
    const { id } = createInvoice({
      customer_id: customerId,
      issue_date: "2026-12-01",
      currency: "EUR",
      template_id: withSvg.id,
      items: lines,
    });
    const number = getInvoice(id)!.invoice_number;
    const html = renderInvoiceHtml(id)!;
    expect(headTitles(html)).toEqual([`Invoice ${number}`]);
  });
});
