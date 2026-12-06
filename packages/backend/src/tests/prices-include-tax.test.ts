import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import {
  createCreditNote,
  createInvoice,
  duplicateInvoice,
  getInvoice,
  listInvoices,
  markSent,
  updateInvoice,
} from "../services/invoice.service";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";
import { grossUnitPrice } from "../utils/tax-calculator";

// With "Prices include tax" the unit prices sent are gross: the invoice total
// is what was entered, and the lines are stored with net unit prices.

const TEST_DB = "./data/test-prices-include-tax.db";
let customerId = "";

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  customerId = createCustomer({ name: "Gross Customer" }).id;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

function grossInvoice(unitPrice: number, extra: Partial<Parameters<typeof createInvoice>[0]> = {}) {
  return createInvoice({
    customer_id: customerId,
    issue_date: "2026-11-01",
    prices_include_tax: true,
    items: [{ description: "Shirt", quantity: 1, unit_price: unitPrice, tax_rate: 19 }],
    ...extra,
  });
}

describe("prices include tax", () => {
  test("takes the tax out of gross prices and keeps the flag", () => {
    const inv = grossInvoice(119);
    expect(inv.prices_include_tax).toBe(1);
    expect(inv.subtotal).toBe(100);
    expect(inv.tax_total).toBe(19);
    expect(inv.total).toBe(119);
    expect(inv.items[0].unit_price).toBe(100);
    expect(inv.items[0].line_total).toBe(100);
    expect(inv.items[0].tax_amount).toBe(19);
  });

  test("the total is the gross amount entered, to the cent", () => {
    const inv = grossInvoice(9.99);
    expect(inv.total).toBe(9.99);
    expect(inv.subtotal).toBe(8.39);
    expect(inv.tax_total).toBe(1.6);
    expect(grossUnitPrice(inv.items[0].unit_price, 19)).toBe(9.99);
  });

  test("net prices stay as they are without the flag", () => {
    const inv = createInvoice({
      customer_id: customerId,
      issue_date: "2026-11-01",
      items: [{ description: "Shirt", quantity: 1, unit_price: 119, tax_rate: 19 }],
    });
    expect(inv.prices_include_tax).toBe(0);
    expect(inv.total).toBe(141.61);
  });

  test("an update with gross prices keeps the total; one without the flag is net", () => {
    const inv = grossInvoice(9.99);
    const item = { description: "Shirt", quantity: 3, unit_price: 9.99, tax_rate: 19 };
    const gross = updateInvoice(inv.id, {
      customer_id: customerId,
      issue_date: "2026-11-01",
      prices_include_tax: true,
      items: [item],
    })!;
    expect(gross.total).toBe(29.97);
    expect(gross.prices_include_tax).toBe(1);

    const net = updateInvoice(inv.id, {
      customer_id: customerId,
      issue_date: "2026-11-01",
      items: [{ ...item, unit_price: 100 }],
    })!;
    expect(net.prices_include_tax).toBe(0);
    expect(net.total).toBe(357);
  });

  test("a duplicate keeps the flag and the total", () => {
    const inv = grossInvoice(9.99, { discount_type: "percentage", discount_value: 10 });
    const copy = duplicateInvoice(inv.id)!;
    expect(copy.prices_include_tax).toBe(1);
    expect(copy.total).toBe(inv.total);
    expect(copy.tax_total).toBe(inv.tax_total);
  });

  test("a credit note mirrors the invoice to the cent", () => {
    const inv = grossInvoice(9.99);
    markSent(inv.id);
    const credit = createCreditNote(inv.id);
    if (!credit.success) throw new Error(credit.error);
    expect(credit.data.prices_include_tax).toBe(1);
    expect(credit.data.total).toBe(-9.99);
    expect(credit.data.tax_total).toBe(-1.6);
  });

  test("a late fee leaves the tax of gross lines as it was", () => {
    updateSettings({
      late_fee_enabled: "true",
      late_fee_type: "fixed",
      late_fee_value: "5",
      late_fee_grace_days: "0",
      late_fee_frequency: "once",
    });
    const inv = grossInvoice(9.99, { due_date: "2026-01-01" });
    markSent(inv.id);
    listInvoices({ page: 1, limit: 100 });
    const after = getInvoice(inv.id)!;
    expect(after.items).toHaveLength(2);
    expect(after.tax_total).toBe(1.6);
    expect(after.total).toBe(14.99);
  });
});
