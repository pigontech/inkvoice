// Markdown in the texts of invoices and quotes: what it reads, what it leaves
// alone, and that a document keeps the setting it went out with.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { getInvoiceExportRows } from "../services/accounting-export.service";
import { BUILTIN_TEMPLATES } from "../services/builtin-templates";
import { createCustomer } from "../services/customer.service";
import { textHtml } from "../services/document-text";
import {
  createCreditNote,
  createInvoice,
  duplicateInvoice,
  getInvoice,
  markPaid,
  markSent,
} from "../services/invoice.service";
import {
  type INVOICE_IMPORT_FIELDS,
  planInvoiceImport,
  runInvoiceImport,
} from "../services/invoice-import.service";
import { renderInvoiceHtml, renderQuoteHtml } from "../services/pdf.service";
import {
  convertToInvoice,
  createQuote,
  getQuote,
  publishQuote,
  updateQuote,
} from "../services/quote.service";
import { getRevenueByProduct } from "../services/report.service";
import { updateSettings } from "../services/settings.service";
import { createTemplate } from "../services/template.service";
import { markdownText } from "../utils/document-markdown";
import { resetEnvCache } from "../utils/env";
import { buildXmlInvoiceData } from "../xml/build-data";
import { FacturxZugferdProfile } from "../xml/profiles/facturx-zugferd";
import { FatturaPaProfile } from "../xml/profiles/fatturapa";
import { UblPeppolProfile } from "../xml/profiles/ubl-peppol";
import { XRechnungProfile } from "../xml/profiles/xrechnung";

const TEST_DB = "./data/test-document-markdown.db";
const html = (text: string) => textHtml(text, true);

describe("reads", () => {
  for (const [text, expected] of [
    ["**bold** and __bold__", "<strong>bold</strong> and <strong>bold</strong>"],
    ["*italic* and _italic_", "<em>italic</em> and <em>italic</em>"],
    ["***both***", "<strong><em>both</em></strong>"],
    ["*a **b** c*", "<em>a <strong>b</strong> c</em>"],
    ["**over\ntwo lines**", "<strong>over<br>two lines</strong>"],
    ["[Site](https://a.example/x_(y))", '<a href="https://a.example/x_(y)">Site</a>'],
    ["[**Mail**](mailto:a@b.example)", '<a href="mailto:a@b.example"><strong>Mail</strong></a>'],
    ["- a\n- b", "<ul><li>a</li><li>b</li></ul>"],
    ["* a\n* b", "<ul><li>a</li><li>b</li></ul>"],
    ["1. a\n2. b", '<ol><li value="1">a</li><li value="2">b</li></ol>'],
    ["1. a\n1. b\n5. c", '<ol><li value="1">a</li><li value="2">b</li><li value="5">c</li></ol>'],
    ["- a\n  more\n  - b\n- c", "<ul><li>a<br>more<ul><li>b</li></ul></li><li>c</li></ul>"],
    ["Text:\n\n- a\n\n- b\n\nEnd\n\nand", "Text:<ul><li>a</li><li>b</li></ul>End<br><br>and"],
    ["- a\nEnd", "<ul><li>a</li></ul>End"],
  ])
    test(JSON.stringify(text), () => expect(html(text)).toBe(expected));
});

describe("leaves as typed", () => {
  for (const text of [
    "A_1_B, my_file_name and __init__py",
    "2*3*4 mm, 5 * 3 * 2, 10%*5*2 and (a)*(b)*(c)",
    "Price* and more*\n*plus VAT\n*from 1 May",
    "Name ___ Date: ___, (___) **** 1234 ****",
    "https://a.example/_x_/*y*/ and www.a.example/_x_",
    "**never closed, _nor this",
    "**not over\n\nan empty line**",
    "24. December 2026",
    "1. Instalment",
    "- - -\n***\n---",
    "+ 49 30 1234",
    "-5 % and *5",
    "# Title\n> quote\n`code`\n~~old~~\n![x](https://a.example/x.png",
    "[a](javascript:alert(1)) [b](/x) [c](data:text/html,x) [d] (https://a.example)",
    "\\\\server\\share C:\\x",
    "\n\n  indented\n\n\ntext  \n",
  ])
    test(JSON.stringify(text), () => {
      expect(markdownText(text)).toBe(text);
      expect(html(text)).toBe(textHtml(text, false).replace(/\n/g, "<br>"));
    });

  test("what a backslash stands before", () => {
    expect(html("\\*a\\* \\_b\\_ \\[c](https://d.example)")).toBe("*a* _b_ [c](https://d.example)");
    expect(html("\\- a\n1\\. b\n2\\. c")).toBe("- a<br>1. b<br>2. c");
  });

  test("HTML, in every place", () => {
    const evil = '<img src=x onerror="alert(1)">';
    const escaped = "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;";
    expect(html(`**${evil}**\n- ${evil}`)).toBe(
      `<strong>${escaped}</strong><ul><li>${escaped}</li></ul>`,
    );
    expect(html(`[${evil}](https://a.example/"onclick="x&'y)`)).toBe(
      `<a href="https://a.example/&quot;onclick=&quot;x&amp;&#39;y">${escaped}</a>`,
    );
    expect(textHtml(`**${evil}**`, false)).toBe(`**${escaped}**`);
  });
});

test("long texts of nothing but signs take no time", () => {
  const start = performance.now();
  for (const text of ["*a ", "_a* ", "***a* ", "[", "[a](", "[a](http://a(b)", "- ", "1. a\nb\n"])
    html(text.repeat(Math.ceil(10_000 / text.length)));
  const nested = Array.from({ length: 100 }, (_, i) => `${"  ".repeat(i)}1. a`);
  html(nested.join("\n"));
  expect(performance.now() - start).toBeLessThan(2000);
});

test("the words without the signs", () => {
  expect(markdownText("**A** [site](https://a.example), [b@c.example](mailto:b@c.example)")).toBe(
    "A site (https://a.example), b@c.example",
  );
  expect(markdownText("To do:\n\n* *a*\n  b\n* c\n\n1. d\n1. e")).toBe(
    "To do:\n- a\n  b\n- c\n1. d\n2. e",
  );
});

describe("on a document", () => {
  const TEXT = "**Design** of A_1_B";
  const NOTES = "Thanks, see [our terms](https://a.example/terms):\n\n- one\n- two";
  let customerId: string;

  beforeAll(async () => {
    process.env.DATABASE_PATH = TEST_DB;
    process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
    resetEnvCache();
    initDatabase();
    runMigrations();
    await seed();
    customerId = createCustomer({ name: "Zz", email: "zz@example.com", country: "DE" }).id;
  });

  afterAll(() => {
    closeDatabase();
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        unlinkSync(`${TEST_DB}${suffix}`);
      } catch {}
    }
  });

  const setMarkdown = (on: boolean) => updateSettings({ markdown_enabled: String(on) });
  const data = (extra = {}) => ({
    customer_id: customerId,
    issue_date: "2026-12-01",
    due_date: "2026-12-15",
    notes: NOTES,
    items: [
      { kind: "heading" as const, description: "_Phase_ 1", quantity: 0, unit_price: 0 },
      { description: TEXT, quantity: 1, unit_price: 100, tax_rate: 19 },
      { kind: "text" as const, description: "Until **Friday**", quantity: 0, unit_price: 0 },
      { kind: "subtotal" as const, description: "*So far*", quantity: 0, unit_price: 0 },
    ],
    ...extra,
  });
  const invoice = (extra = {}) => createInvoice(data({ payment_terms: "**14** days", ...extra }));
  const isFormatted = (page: string | null) => page!.includes("<strong>Design</strong> of A_1_B");

  test("is off until it is turned on, and a draft follows the setting", () => {
    const { id } = invoice();
    expect(isFormatted(renderInvoiceHtml(id))).toBe(false);
    expect(renderInvoiceHtml(id)).toContain("**Design** of A_1_B");
    setMarkdown(true);
    expect(getInvoice(id)!.markdown).toBe(1);
    expect(isFormatted(renderInvoiceHtml(id))).toBe(true);
    setMarkdown(false);
    expect(getInvoice(id)!.markdown).toBe(0);
    expect(isFormatted(renderInvoiceHtml(id))).toBe(false);
  });

  test("an issued invoice keeps what it went out with, its copies don't", () => {
    setMarkdown(false);
    const before = invoice().id;
    markSent(before);
    const page = renderInvoiceHtml(before);
    setMarkdown(true);
    expect(renderInvoiceHtml(before)).toBe(page!);
    expect(isFormatted(page)).toBe(false);

    const after = duplicateInvoice(before)!.id;
    markSent(after);
    const creditNote = createCreditNote(after, {});
    setMarkdown(false);
    expect(isFormatted(renderInvoiceHtml(after))).toBe(true);
    if (!creditNote.success) throw new Error(creditNote.error);
    expect(isFormatted(renderInvoiceHtml(creditNote.data.id))).toBe(false);
  });

  test("a quote keeps it until it is edited, and its invoice takes the setting", () => {
    setMarkdown(true);
    const { id } = createQuote(data());
    publishQuote(id);
    setMarkdown(false);
    expect(isFormatted(renderQuoteHtml(id))).toBe(true);
    const converted = convertToInvoice(id);
    if (!converted.success) throw new Error(converted.error);
    expect(getInvoice(converted.data.invoice_id)!.markdown).toBe(0);

    const other = createQuote(data()).id;
    setMarkdown(true);
    publishQuote(other);
    setMarkdown(false);
    updateQuote(other, data());
    expect(getQuote(other)!.markdown).toBe(0);
    expect(getDb().query("SELECT markdown FROM quotes WHERE id = ?").get(other)).toEqual({
      markdown: 0,
    });
  });

  test("an imported invoice prints as it did in the other app", () => {
    setMarkdown(true);
    const row = {
      invoice_number: "OLD-1",
      customer_name: "Zz",
      issue_date: "2026-01-05",
      status: "sent",
      description: TEXT,
      quantity: "1",
      unit_price: "10",
    };
    const fields = Object.keys(row) as (typeof INVOICE_IMPORT_FIELDS)[number][];
    const plan = planInvoiceImport(
      fields,
      [Object.values(row)],
      Object.fromEntries(fields.entries()),
    );
    const result = runInvoiceImport(plan);
    setMarkdown(false);
    expect(result).toMatchObject({ created: 1, errors: [] });
    expect(
      getDb().query("SELECT markdown FROM invoices WHERE invoice_number = 'OLD-1'").get(),
    ).toEqual({ markdown: 0 });
  });

  for (const { name } of BUILTIN_TEMPLATES)
    test(`${name} prints it in every text`, () => {
      setMarkdown(true);
      const template = getDb().query("SELECT id FROM templates WHERE name = ?").get(name);
      const { id } = invoice({ template_id: (template as { id: string }).id });
      const page = renderInvoiceHtml(id)!;
      setMarkdown(false);
      for (const part of [
        "<em>Phase</em> 1",
        "<strong>Design</strong> of A_1_B",
        "Until <strong>Friday</strong>",
        "<em>So far</em>",
        "<strong>14</strong> days",
        '<a href="https://a.example/terms">our terms</a>:<ul><li>one</li><li>two</li></ul>',
      ])
        expect(page).toContain(part);
      expect(page).not.toMatch(/\*\*|_Phase|\]\(/);
    });

  test("a template with the old tokens prints the texts as they are typed", () => {
    setMarkdown(true);
    const { id: template_id } = createTemplate({
      name: "Own",
      html_content: "{{#items}}<i>{{description}}</i>{{/items}}<p>{{payment_terms}}</p>",
    });
    const page = renderInvoiceHtml(invoice({ template_id }).id);
    setMarkdown(false);
    expect(page).toContain("<i>**Design** of A_1_B</i>");
    expect(page).toContain("<p>**14** days</p>");
  });

  test("e-invoices, accounting files and the report have the words only", () => {
    setMarkdown(true);
    updateSettings({
      company_name: "Seller",
      company_country: "DE",
      company_tax_id: "DE123456789",
    });
    const { id } = invoice();
    markSent(id);
    markPaid(id);
    setMarkdown(false);
    const xml = buildXmlInvoiceData(id);
    expect(xml.items[0].description).toBe("Design of A_1_B");
    expect(xml.between?.map((line) => line.text)).toEqual(["Phase 1", "Until Friday", "So far"]);
    expect(xml.notes).toBe("Thanks, see our terms (https://a.example/terms):\n- one\n- two");
    expect(xml.payment_terms).toBe("14 days");
    for (const profile of [
      new XRechnungProfile(),
      new FacturxZugferdProfile(),
      new UblPeppolProfile(),
      new FatturaPaProfile(),
    ]) {
      const file = profile.generateXml(xml);
      expect(file).toContain("Design of A_1_B");
      expect(file).not.toContain("**");
    }

    const number = getInvoice(id)!.invoice_number;
    const row = getInvoiceExportRows({}).find((r) => r.invoice_number === number)!;
    expect(row.item_description).toBe("Design of A_1_B");
    expect(row.notes).toBe(xml.notes);
    expect(row).not.toHaveProperty("markdown");

    // The same words from before Markdown, on another invoice.
    const plain = invoice({
      items: [{ description: "Design of A_1_B", quantity: 3, unit_price: 20 }],
    }).id;
    markSent(plain);
    markPaid(plain);
    const { rows } = getRevenueByProduct({});
    const same = rows.filter((r) => r.product_name === "Design of A_1_B");
    expect(same).toHaveLength(1);
    expect(same[0]).toMatchObject({ quantity_sold: 4, total_revenue: 160, average_price: 40 });
    expect(same[0].monthly_quantities.reduce((sum, n) => sum + n, 0)).toBe(4);
  });
});
