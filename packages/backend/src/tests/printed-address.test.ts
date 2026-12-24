// The place in a customer's address has the order of their country. Four of the
// five templates used to print "Bonn 53115", and what went out like that stays so.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { createInvoice, markSent } from "../services/invoice.service";
import { renderInvoiceHtml, renderQuoteHtml } from "../services/pdf.service";
import { createQuote } from "../services/quote.service";
import { updateSettings } from "../services/settings.service";
import { buildStatementData } from "../services/statement.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-printed-address.db";

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  updateSettings({ company_country: "DE" });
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

const customer = (city: string, postal_code: string, state?: string, country?: string) =>
  createCustomer({
    name: `In ${city}`,
    address_line1: "Street 1",
    city,
    postal_code,
    state,
    country,
  }).id;
const document = (customer_id: string, template_id?: string) => ({
  customer_id,
  template_id,
  issue_date: "2026-12-01",
  locale: "de",
  items: [{ description: "Work", quantity: 1, unit_price: 100 }],
});
/** The lines of the paper after the customer's street. */
const place = (html: string | null, lines: number) => {
  const text = (html ?? "").replace(/<style[\s\S]*?<\/style>/g, "").split(/<[^>]*>/);
  const all = text.map((part) => part.trim()).filter(Boolean);
  const street = all.indexOf("Street 1");
  return all.slice(street + 1, street + 1 + lines);
};
const templates = () =>
  getDb().query("SELECT id, name FROM templates WHERE type = 'builtin'").all() as {
    id: string;
    name: string;
  }[];

test("the town is written as in the customer's country, on every built-in template", () => {
  const customers: [string, string[]][] = [
    [customer("Bonn", "53115", undefined, "DE"), ["53115 Bonn", "Deutschland"]],
    [customer("Köln", "50667"), ["50667 Köln"]],
    [customer("New York", "10014", "NY", "US"), ["New York, NY 10014", "Vereinigte Staaten"]],
    [customer("London", "E1 6PJ", undefined, "GB"), ["London", "E1 6PJ", "Vereinigtes Königreich"]],
  ];
  expect(templates()).toHaveLength(5);
  for (const { id, name } of templates()) {
    for (const [customerId, lines] of customers) {
      const invoice = createInvoice(document(customerId, id));
      const quote = createQuote(document(customerId, id));
      for (const html of [renderInvoiceHtml(invoice.id), renderQuoteHtml(quote.id)]) {
        expect([name, ...place(html, lines.length)]).toEqual([name, ...lines]);
      }
    }
  }
});

test("an invoice from before 0.9.0 keeps the order it went out with", () => {
  const customerId = customer("Bonn", "53115", undefined, "DE");
  const printed = Object.fromEntries(
    templates().map(({ id, name }) => {
      const invoice = createInvoice(document(customerId, id));
      markSent(invoice.id);
      getDb().run("UPDATE invoices SET issued_locale = 'none' WHERE id = ?", [invoice.id]);
      return [name, place(renderInvoiceHtml(invoice.id), 1)[0]];
    }),
  );
  expect(new Set(Object.values(printed))).toEqual(new Set(["Bonn 53115", "53115 Bonn"]));
  expect(printed["DIN 5008"]).toBe("53115 Bonn");
});

test("a statement has the same order", () => {
  const id = customer("Seattle", "98101", "WA", "US");
  const { address } = buildStatementData(id, "2026-01-01", "2026-12-31")!.customer;
  expect(address).toContain("Seattle, WA 98101");
});
