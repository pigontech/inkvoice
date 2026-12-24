// A quantity on the paper has the decimal mark of the amounts next to it. It
// used to be 6.5 in every language, and what went out like that stays so.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { createInvoice, markSent } from "../services/invoice.service";
import { renderInvoiceHtml, renderQuoteHtml } from "../services/pdf.service";
import { createQuote } from "../services/quote.service";
import { createTemplate } from "../services/template.service";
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
    expect(buildXmlInvoiceData(id)?.raw_quantities).toBe(false);

    getDb().run("UPDATE invoices SET issued_locale = 'none' WHERE id = ?", [id]);
    expect(cells(renderInvoiceHtml(id)).some((cell) => cell.startsWith("6.5"))).toBe(true);
    expect(buildXmlInvoiceData(id)?.raw_quantities).toBe(true);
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
