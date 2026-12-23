import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { createInvoice, getInvoice, markSent } from "../services/invoice.service";
import { createRecurring, generateInvoice } from "../services/recurring.service";
import { getAgingReport } from "../services/report.service";
import { updateSettings } from "../services/settings.service";
import { createTaxDefinition } from "../services/tax.service";
import { resetEnvCache } from "../utils/env";

// A recurring run makes the same invoice as its template: same amounts, same
// value in the base currency, same language.

const TEST_DB = "./data/test-recurring-copies-template.db";
let customerId: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  updateSettings({ currency: "EUR" });
  customerId = createCustomer({ name: "Retainer Co" }).id;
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

/** The invoice a monthly schedule makes from a template like this. */
async function runOf(template: Partial<Parameters<typeof createInvoice>[0]>) {
  const { id } = createInvoice({
    customer_id: customerId,
    issue_date: "2026-11-01",
    currency: "EUR",
    items: [{ description: "Retainer", quantity: 1, unit_price: 1000, tax_rate: 0 }],
    ...template,
  });
  const schedule = createRecurring({
    customer_id: customerId,
    template_invoice_id: id,
    frequency: "monthly",
    next_run_date: "2026-12-01",
  });
  const invoiceId = await generateInvoice(schedule.id);
  return getInvoice(invoiceId!)!;
}

describe("a recurring invoice", () => {
  test("in a second currency counts in the base currency: 1,000 USD at 0.9 is 900 EUR", async () => {
    const invoice = await runOf({ currency: "USD", exchange_rate: 0.9 });
    expect(invoice.exchange_rate).toBe(0.9);
    expect(invoice.total).toBe(1000);
    markSent(invoice.id);
    const open = getAgingReport().reduce((sum, bucket) => sum + bucket.total, 0);
    expect(open).toBeCloseTo(900, 10);
  });

  test("in the base currency has rate 1", async () => {
    expect((await runOf({ exchange_rate: 0.9 })).exchange_rate).toBe(1);
  });

  test("with prices that include tax keeps the total: 3 x 9.99 is 29.97", async () => {
    // 29.97 / 1.19 = 25.18 net, so 4.79 tax. From the net prices it was 29.96.
    const invoice = await runOf({
      prices_include_tax: true,
      items: [{ description: "Seat", quantity: 3, unit_price: 9.99, tax_rate: 19 }],
    });
    expect([invoice.subtotal, invoice.tax_total, invoice.total]).toEqual([25.18, 4.79, 29.97]);
    expect(invoice.prices_include_tax).toBe(1);
  });

  test("with net prices stays net", async () => {
    const invoice = await runOf({
      items: [{ description: "Seat", quantity: 3, unit_price: 9.99, tax_rate: 19 }],
    });
    // 29.97 net, 5.69 tax.
    expect([invoice.subtotal, invoice.tax_total, invoice.total]).toEqual([29.97, 5.69, 35.66]);
    expect(invoice.prices_include_tax).toBe(0);
  });

  test("with a combined tax keeps each of its taxes", async () => {
    const gst = createTaxDefinition({ name: "GST", rate: 5 }).id;
    const qst = createTaxDefinition({ name: "QST", rate: 9.975 }).id;
    const both = createTaxDefinition({ name: "GST + QST", component_ids: [gst, qst] }).id;
    const invoice = await runOf({
      items: [{ description: "Seat", quantity: 1, unit_price: 100, tax_id: both }],
    });
    expect(invoice.tax_summary?.map((tax) => [tax.name, tax.amount])).toEqual([
      ["GST", 5],
      ["QST", 9.98],
    ]);
  });

  test("keeps the template's language", async () => {
    expect((await runOf({ locale: "de" })).locale).toBe("de");
    expect((await runOf({})).locale).toBeNull();
  });
});
