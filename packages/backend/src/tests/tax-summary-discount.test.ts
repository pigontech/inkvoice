import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import {
  createConsolidated,
  createCreditNote,
  createInvoice,
  getInvoice,
  markSent,
} from "../services/invoice.service";
import { getTaxSummary } from "../services/report.service";
import { updateSettings } from "../services/settings.service";
import { createTaxDefinition } from "../services/tax.service";
import { resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";

// A document discount lowers the tax an invoice charges, so the tax summary,
// which people file their returns from, has to be after it too.

const TEST_DB = "./data/test-tax-summary-discount.db";
let customerId: string;
let vat20: string;
let vat10: string;
let exempt: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  updateSettings({ currency: "EUR" });
  customerId = createCustomer({ name: "Discounted Co" }).id;
  vat20 = createTaxDefinition({ name: "Standard", rate: 20 }).id;
  vat10 = createTaxDefinition({ name: "Reduced", rate: 10 }).id;
  exempt = createTaxDefinition({ name: "Exempt", rate: 0 }).id;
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

const line = (taxId: string | null, unitPrice: number, quantity = 1) => ({
  description: "Work",
  quantity,
  unit_price: unitPrice,
  tax_id: taxId,
});

type NewInvoice = Parameters<typeof createInvoice>[0];

/** A sent invoice; each test uses a day of its own to report on. */
function sent(day: string, items: NewInvoice["items"], extra: Partial<NewInvoice> = {}) {
  const invoice = createInvoice({
    customer_id: customerId,
    issue_date: day,
    currency: "EUR",
    items,
    ...extra,
  });
  return markSent(invoice.id)!;
}

const cents = (value: number) => Math.round(value * 100) / 100 + 0;

/** The report of one day: [tax, rate, taxable, collected] rows and the totals. */
function report(day: string) {
  const { rows, totals } = getTaxSummary({ date_from: day, date_to: day });
  return {
    rows: rows.map((r) => [
      r.tax_name,
      r.tax_rate,
      cents(r.taxable_amount),
      cents(r.tax_collected),
    ]),
    totals: [cents(totals.taxable_amount), cents(totals.tax_collected)],
  };
}

describe("the tax summary after a document discount", () => {
  test("reports the tax the invoice charged: 10 % off 1,000 at 20 % is 180 on 900", () => {
    const day = "2026-01-01";
    const invoice = sent(day, [line(vat20, 100, 10)], {
      discount_type: "percentage",
      discount_value: 10,
    });
    expect(invoice.tax_total).toBe(180);
    expect(report(day)).toEqual({ rows: [["Standard", 20, 900, 180]], totals: [900, 180] });
  });

  test("a fixed discount comes off each rate by its share, a zero rate included", () => {
    // 10 off three lines of 100: 3.34 + 3.33 + 3.33, the odd cent on the first.
    const day = "2026-01-02";
    const invoice = sent(day, [line(vat20, 100), line(vat10, 100), line(exempt, 100)], {
      discount_type: "amount",
      discount_value: 10,
    });
    expect(invoice.tax_total).toBe(29);
    expect(report(day)).toEqual({
      rows: [
        ["Exempt", 0, 96.67, 0],
        ["Reduced", 10, 96.67, 9.67],
        ["Standard", 20, 96.66, 19.33],
      ],
      totals: [290, 29],
    });
  });

  test("a combined tax: off each of its taxes, but off the taxable total once", () => {
    const gst = createTaxDefinition({ name: "GST", rate: 5 }).id;
    const qst = createTaxDefinition({ name: "QST", rate: 9.975 }).id;
    const both = createTaxDefinition({ name: "GST + QST", component_ids: [gst, qst] }).id;
    // 15 off 100 (GST + QST) and 50 (GST): 10 and 5.
    // GST 5.00 + 2.50 - 0.50 - 0.25 = 6.75; QST 9.98 - 1.00 = 8.98.
    const day = "2026-01-03";
    const invoice = sent(day, [line(both, 100), line(gst, 50)], {
      discount_type: "amount",
      discount_value: 15,
    });
    expect(invoice.tax_total).toBe(15.73);
    expect(report(day)).toEqual({
      rows: [
        ["GST", 5, 135, 6.75],
        ["QST", 9.975, 90, 8.98],
      ],
      totals: [135, 15.73],
    });
  });

  test("two taxes at one rate share its discount by their lines", () => {
    const city = createTaxDefinition({ name: "City", rate: 1 }).id;
    const county = createTaxDefinition({ name: "County", rate: 1 }).id;
    const day = "2026-01-04";
    sent(day, [line(city, 100), line(county, 300)], {
      discount_type: "amount",
      discount_value: 40,
    });
    const { rows, totals } = report(day);
    expect(rows.sort()).toEqual([
      ["City", 1, 90, 0.9],
      ["County", 1, 270, 2.7],
    ]);
    expect(totals).toEqual([360, 3.6]);
  });

  test("a second currency counts in the base currency", () => {
    const day = "2026-01-05";
    sent(day, [line(vat20, 1000)], {
      currency: "USD",
      exchange_rate: 0.9,
      discount_type: "percentage",
      discount_value: 10,
    });
    expect(report(day)).toEqual({ rows: [["Standard", 20, 810, 162]], totals: [810, 162] });
  });

  test("a credit note gives back the discounted amounts", () => {
    const invoice = sent("2026-01-06", [line(vat20, 100, 10)], {
      discount_type: "percentage",
      discount_value: 10,
    });
    const note = createCreditNote(invoice.id, {
      items: [{ item_id: invoice.items[0]!.id, quantity: 4 }],
    });
    if (!note.success) throw new Error(note.error);
    markSent(note.data.id);
    // Credit notes carry today's date. 4 of 10 back: 400 less 40, and 72 tax.
    expect(report(note.data.issue_date)).toEqual({
      rows: [["Standard", 20, -360, -72]],
      totals: [-360, -72],
    });
  });

  test("an invoice that charged tax on the full amount is reported as charged", () => {
    // Merging drafts takes a discount off the net amount only.
    const draft = () =>
      createInvoice({
        customer_id: customerId,
        issue_date: "2026-01-07",
        currency: "EUR",
        items: [line(vat10, 1000)],
      }).id;
    const merged = createConsolidated({
      customer_id: customerId,
      invoice_ids: [draft(), draft()],
      discount_type: "percentage",
      discount_value: 10,
    });
    markSent(merged.id);
    expect(getInvoice(merged.id)!.tax_total).toBe(200);
    // The credit note above is on today's date too, at another rate.
    expect(report(merged.issue_date).rows).toContainEqual(["Reduced", 10, 2000, 200]);
  });

  test("the CSV has the same amounts", async () => {
    const admin = getDb().query("SELECT id FROM users WHERE username = 'admin'").get() as {
      id: string;
    };
    const token = await signToken({ sub: admin.id, username: "admin", is_admin: true });
    const res = await createApp().request(
      "/api/v1/reports/tax-summary/csv?date_from=2026-01-02&date_to=2026-01-02",
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(
      "Exempt,0,96.67,0\r\nReduced,10,96.67,9.67\r\nStandard,20,96.66,19.33",
    );
  });
});
