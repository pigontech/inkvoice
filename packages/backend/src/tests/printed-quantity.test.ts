// A quantity on the paper has the decimal mark of the amounts next to it, and a
// unit price the decimals it has. They used to be 6.5 in every language and
// cents, and what went out like that stays so.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { createInvoice, markSent } from "../services/invoice.service";
import { renderInvoiceHtml, renderQuoteHtml } from "../services/pdf.service";
import { createQuote, publishQuote } from "../services/quote.service";
import { createTemplate, getTemplate } from "../services/template.service";
import { formatQuantity } from "../utils/currency";
import { resetEnvCache } from "../utils/env";
import { buildXmlInvoiceData } from "../xml/build-data";

const TEST_DB = "./data/test-printed-quantity.db";
let customerId: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  customerId = createCustomer({ name: "Halbe Stunden GmbH" }).id;
});

afterAll(() => {
  resetEnvCache();
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

const document = (locale: string) => ({
  customer_id: customerId,
  issue_date: "2026-12-01",
  locale,
  items: [{ description: "Work", quantity: 6.5, unit_price: 100, unit: "hour" }],
});

/** The text of the cells of the paper. */
const cells = (html: string | null) =>
  [...(html ?? "").matchAll(/<td\b[^>]*>([^<]*)<\/td>/g)].map((cell) => cell[1].trim());

const templates = () =>
  getDb().query("SELECT id, name FROM templates WHERE type = 'builtin'").all() as {
    id: string;
    name: string;
  }[];

describe("a quantity on the paper", () => {
  test("has the marks of the document's language on every built-in template", () => {
    expect(templates()).toHaveLength(5);
    for (const { id, name } of templates()) {
      const printed = (locale: string) => {
        const invoice = createInvoice({ ...document(locale), template_id: id });
        const quote = createQuote({ ...document(locale), template_id: id });
        return [renderInvoiceHtml(invoice.id), renderQuoteHtml(quote.id)].map((html) =>
          cells(html)
            .find((cell) => /^6.5/.test(cell))
            ?.slice(0, 3),
        );
      };
      expect([name, ...printed("de")]).toEqual([name, "6,5", "6,5"]);
      expect([name, ...printed("en-US")]).toEqual([name, "6.5", "6.5"]);
    }
  });

  test("stays as it was on an invoice from before documents had a language", () => {
    const { id } = createInvoice(document("de"));
    markSent(id);
    expect(cells(renderInvoiceHtml(id)).some((cell) => cell.startsWith("6,5"))).toBe(true);
    expect(buildXmlInvoiceData(id)?.before_0_8).toBe(false);

    getDb().run("UPDATE invoices SET issued_locale = 'none' WHERE id = ?", [id]);
    expect(cells(renderInvoiceHtml(id)).some((cell) => cell.startsWith("6.5"))).toBe(true);
    expect(buildXmlInvoiceData(id)?.before_0_8).toBe(true);
  });

  test("is the raw number where a template of one's own prints {{quantity}}", () => {
    const template = createTemplate({
      name: "Own",
      html_content: "<table>{{#items}}<tr><td>{{quantity}}</td></tr>{{/items}}</table>",
    });
    const { id } = createInvoice({ ...document("de"), template_id: template.id });
    expect(cells(renderInvoiceHtml(id))).toEqual(["6.5"]);
  });

  test("keeps all of its decimals", () => {
    expect(formatQuantity(0.33333, "1.000,00")).toBe("0,33333");
    expect(formatQuantity(-1500, "1.000,00")).toBe("-1.500");
    expect(formatQuantity(3, "1,000.00")).toBe("3");
  });
});

describe("a unit price on the paper", () => {
  const priced = () => ({
    ...document("de"),
    currency: "EUR",
    items: [
      { description: "Requests", quantity: 1000, unit_price: 0.025 },
      { description: "A third", quantity: 1, unit_price: 33.333333 },
    ],
  });
  const prices = (html: string | null) =>
    cells(html).filter((cell) => /^(0,0|33,33333)/.test(cell) || cell === "33,33\u00a0€");

  test("has its own decimals, and cents on what went out before 0.8.0", () => {
    // An own copy of a template prints the same prices as the built-in one.
    const [{ id }] = templates();
    const { html_content, css_content } = getTemplate(id)!;
    const copy = createTemplate({ name: "My copy", html_content, css_content });
    for (const { id: template_id, name } of [...templates(), copy]) {
      const invoice = createInvoice({ ...priced(), template_id }).id;
      const quote = createQuote({ ...priced(), template_id }).id;
      const printed = () => [
        name,
        prices(renderInvoiceHtml(invoice)).slice(0, 2),
        prices(renderQuoteHtml(quote)).slice(0, 2),
      ];
      const own = ["0,025\u00a0€", "33,333333\u00a0€"];
      expect(printed()).toEqual([name, own, own]);
      markSent(invoice);
      publishQuote(quote);
      expect(printed()).toEqual([name, own, own]);

      getDb().run("UPDATE invoices SET issued_locale = 'none' WHERE id = ?", [invoice]);
      getDb().run("UPDATE quotes SET issued_locale = 'none' WHERE id = ?", [quote]);
      // 0.025 rounds up, as it did in 0.7.1.
      const cents = ["0,03\u00a0€", "33,33\u00a0€"];
      expect(printed()).toEqual([name, cents, cents]);
    }
  });
});
