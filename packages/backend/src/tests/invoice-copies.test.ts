// A recurring invoice and a duplicate are copies of an invoice: they keep what
// was agreed with the customer. Only the service date stays behind, because a
// copy bills a new supply.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { createInvoice, duplicateInvoice, getInvoice } from "../services/invoice.service";
import {
  createRecurring,
  generateInvoice,
  pauseRecurring,
  resumeRecurring,
  updateRecurring,
} from "../services/recurring.service";
import { todayIso } from "../utils/date";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-invoice-copies.db";

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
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

/** An invoice that uses everything a copy has to keep. */
function original(extra: Partial<Parameters<typeof createInvoice>[0]> = {}) {
  return createInvoice({
    customer_id: createCustomer({ name: "Copied Customer" }).id,
    issue_date: "2026-11-01",
    due_date: "2026-12-01",
    service_date: "2026-10-31",
    prices_include_tax: true,
    discount_type: "percentage",
    discount_value: 5,
    cash_discount_type: "percentage",
    cash_discount_value: 2,
    cash_discount_days: 10,
    locale: "de",
    tags: ["Retainer", "Design"],
    items: [
      { description: "Shirt", quantity: 3, unit_price: 10, tax_rate: 19 },
      // Taken as net prices, these come out a cent short.
      { description: "Socks", quantity: 3, unit_price: 9.99, tax_rate: 19 },
    ],
    ...extra,
  });
}

async function recurring(templateId: string) {
  const template = getInvoice(templateId)!;
  const schedule = createRecurring({
    customer_id: template.customer_id,
    template_invoice_id: template.id,
    frequency: "monthly",
    next_run_date: todayIso(),
  });
  return getInvoice((await generateInvoice(schedule.id))!)!;
}

const COPIES = [
  ["a recurring invoice", recurring],
  ["a duplicate", async (id: string) => duplicateInvoice(id)!],
] as const;

for (const [name, copyOf] of COPIES) {
  describe(name, () => {
    test("keeps prices that include tax, and the total to the cent", async () => {
      const source = original();
      const copy = await copyOf(source.id);
      const amounts = ({ subtotal, discount_amount, tax_total, total }: typeof copy) => ({
        subtotal,
        discount_amount,
        tax_total,
        total,
      });
      expect(amounts(copy)).toEqual(amounts(source));
      expect(copy.prices_include_tax).toBe(1);
      expect(copy.items.map((i) => i.unit_price)).toEqual(source.items.map((i) => i.unit_price));
    });

    test("keeps the language, the early-payment discount and the tags", async () => {
      const copy = await copyOf(original().id);
      expect(copy).toMatchObject({
        locale: "de",
        cash_discount_type: "percentage",
        cash_discount_value: 2,
        cash_discount_days: 10,
        tags: ["Design", "Retainer"],
      });
    });

    test("has no service date, and nothing the original does not have", async () => {
      const copy = await copyOf(
        original({
          prices_include_tax: false,
          cash_discount_type: null,
          cash_discount_value: null,
          cash_discount_days: null,
          locale: null,
          tags: [],
        }).id,
      );
      expect(copy).toMatchObject({
        service_date: null,
        prices_include_tax: 0,
        cash_discount_type: null,
        cash_discount_value: 0,
        cash_discount_days: 0,
        locale: null,
        tags: [],
      });
    });
  });
}

test("a schedule from before the update takes the early-payment discount along once it is saved", async () => {
  const template = original();
  const schedule = createRecurring({
    customer_id: template.customer_id,
    template_invoice_id: template.id,
    frequency: "monthly",
    next_run_date: "2026-01-01",
  });
  getDb().run("UPDATE recurring_invoices SET copies_cash_discount = 0 WHERE id = ?", [schedule.id]);
  const next = async () => getInvoice((await generateInvoice(schedule.id))!)!;
  const none = { cash_discount_type: null, cash_discount_value: 0, cash_discount_days: 0 };
  expect(await next()).toMatchObject({ ...none, discount_value: 5, locale: "de" });
  // Pausing it is not saving it.
  pauseRecurring(schedule.id);
  resumeRecurring(schedule.id);
  expect(await next()).toMatchObject(none);

  updateRecurring(schedule.id, { auto_send: false });
  expect(await next()).toMatchObject({ cash_discount_value: 2, cash_discount_days: 10 });
});
