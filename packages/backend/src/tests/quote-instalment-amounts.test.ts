import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { createCreditNote, getInvoice, markSent } from "../services/invoice.service";
import {
  convertQuoteToInvoices,
  convertToInvoice,
  createQuote,
  duplicateQuote,
} from "../services/quote.service";
import { updateSettings } from "../services/settings.service";
import { createTaxDefinition, updateTaxDefinition } from "../services/tax.service";
import type { InvoiceWithItems } from "../types/invoice";
import { resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";

// The invoices of a quote's instalments add up to the quote: net, discount,
// tax at each rate and total.

const TEST_DB = "./data/test-quote-instalment-amounts.db";
const THIRDS = [33.33, 33.33, 33.34];
let customerId: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  updateSettings({ currency: "EUR" });
  customerId = createCustomer({ name: "Stages Co" }).id;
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

type NewQuote = Parameters<typeof createQuote>[0];
type Line = [quantity: number, unitPrice: number, taxRate: number];

function makeQuote(lines: Line[], extra: Partial<NewQuote> = {}) {
  return createQuote({
    customer_id: customerId,
    issue_date: "2026-01-01",
    currency: "EUR",
    items: lines.map(([quantity, unit_price, tax_rate]) => ({
      description: "Work",
      quantity,
      unit_price,
      tax_rate,
    })),
    ...extra,
  });
}

function split(quoteId: string, percents: number[]): InvoiceWithItems[] {
  const res = convertQuoteToInvoices(
    quoteId,
    percents.map((value) => ({ value, unit: "percent", due_offset_days: 0 })),
  );
  if (!res.success) throw new Error(res.error);
  return res.data.invoices.map((inv) => getInvoice(inv.id)!);
}

const cents = (value: number) => Math.round(value * 100);
type Doc = Pick<
  InvoiceWithItems,
  "subtotal" | "discount_amount" | "tax_total" | "total" | "tax_summary"
>;
const sum = (docs: Doc[], of: (doc: Doc) => number) =>
  docs.reduce((total, doc) => total + cents(of(doc)), 0);
const taxAt = (doc: Doc, rate: number) =>
  (doc.tax_summary ?? []).filter((t) => t.rate === rate).reduce((s, t) => s + t.amount, 0);

function expectToAddUp(invoices: InvoiceWithItems[], whole: Doc) {
  for (const field of ["subtotal", "discount_amount", "tax_total", "total"] as const) {
    expect([field, sum(invoices, (doc) => doc[field])]).toEqual([field, cents(whole[field])]);
  }
  for (const { rate } of whole.tax_summary ?? []) {
    expect([rate, sum(invoices, (doc) => taxAt(doc, rate))]).toEqual([
      rate,
      cents(taxAt(whole, rate)),
    ]);
  }
  for (const doc of invoices) {
    // Each invoice also adds up on its own.
    expect(cents(doc.subtotal) - cents(doc.discount_amount) + cents(doc.tax_total)).toBe(
      cents(doc.total),
    );
    expect(sum([doc], (d) => (d.tax_summary ?? []).reduce((s, t) => s + t.amount, 0))).toBe(
      cents(doc.tax_total),
    );
    expect(doc.items.reduce((s, item) => s + cents(item.line_total), 0)).toBe(cents(doc.subtotal));
    expect(doc.items.every((item) => item.unit_price >= 0 && item.line_total >= 0)).toBe(true);
  }
}

const amounts = (invoices: InvoiceWithItems[]) =>
  invoices.map((inv) => [inv.subtotal, inv.discount_amount, inv.tax_total, inv.total]);

describe("instalment invoices add up to the quote", () => {
  test("1,000 flyers at 0.05: half of 60.00 is 30.00, not 36.00 and 24.00", () => {
    const quote = makeQuote([[1000, 0.05, 20]]);
    const invoices = split(quote.id, [50, 50]);
    expect(amounts(invoices)).toEqual([
      [25, 0, 5, 30],
      [25, 0, 5, 30],
    ]);
    expect(invoices.map((inv) => inv.items.map((it) => [it.quantity, it.unit_price]))).toEqual([
      [[1000, 0.025]],
      [[1000, 0.025]],
    ]);
    expectToAddUp(invoices, quote);
  });

  test("the last invoice takes the odd cent of the tax: 6.67 + 6.67 + 6.66 is 20.00", () => {
    const quote = makeQuote([[1, 100, 20]]);
    const invoices = split(quote.id, THIRDS);
    expect(amounts(invoices)).toEqual([
      [33.33, 0, 6.67, 40],
      [33.33, 0, 6.67, 40],
      [33.34, 0, 6.66, 40],
    ]);
    expect(invoices[2].items[0].tax_amount).toBe(6.66);
    expectToAddUp(invoices, quote);
  });

  test("two rates and a 10 % discount in thirds", () => {
    // 150.00 less 15.00; tax 20.00 - 2.00 and 5.00 - 0.50.
    const quote = makeQuote(
      [
        [1, 100, 20],
        [1, 50, 10],
      ],
      { discount_type: "percentage", discount_value: 10 },
    );
    expect([quote.tax_total, quote.total]).toEqual([22.5, 157.5]);
    const invoices = split(quote.id, THIRDS);
    expect(amounts(invoices)).toEqual([
      [50, 5, 7.5, 52.5],
      [49.99, 5, 7.5, 52.49],
      [50.01, 5, 7.5, 52.51],
    ]);
    expectToAddUp(invoices, quote);
  });

  test("prices that include tax: three times 9.99", () => {
    const quote = makeQuote([[3, 9.99, 19]], { prices_include_tax: true });
    expect([quote.subtotal, quote.tax_total, quote.total]).toEqual([25.18, 4.79, 29.97]);
    const invoices = split(quote.id, THIRDS);
    expect(amounts(invoices)).toEqual([
      [8.39, 0, 1.6, 9.99],
      [8.39, 0, 1.6, 9.99],
      [8.4, 0, 1.59, 9.99],
    ]);
    expect(invoices.every((inv) => inv.prices_include_tax === 1)).toBe(true);
    expectToAddUp(invoices, quote);
  });

  test("a combined tax: each of its taxes adds up", () => {
    const gst = createTaxDefinition({ name: "GST", rate: 5 }).id;
    const qst = createTaxDefinition({ name: "QST", rate: 9.975 }).id;
    const both = createTaxDefinition({ name: "GST + QST", component_ids: [gst, qst] }).id;
    const quote = makeQuote([], {
      items: [{ description: "Work", quantity: 1, unit_price: 100, tax_id: both }],
    });
    const invoices = split(quote.id, THIRDS);
    expect(invoices.map((inv) => [taxAt(inv, 5), taxAt(inv, 9.975)])).toEqual([
      [1.67, 3.32],
      [1.67, 3.32],
      [1.66, 3.34],
    ]);
    expectToAddUp(invoices, quote);
  });

  test("a second currency adds up in that currency", () => {
    const quote = makeQuote([[7, 85.55, 20]], { currency: "USD" });
    const invoices = split(quote.id, [17.5, 22.5, 25, 35]);
    expect(invoices.every((inv) => inv.currency === "USD")).toBe(true);
    // 17.5 % of 598.85 is 104.80; a seventh of it in as few decimals as it takes.
    expect(invoices[0].items[0].unit_price).toBe(14.9714);
    // 598.85 net and 119.77 tax.
    expect(sum(invoices, (inv) => inv.total)).toBe(71862);
    expectToAddUp(invoices, quote);
  });

  test("a flat deposit keeps its exact share: 500 of 7,777, not 500.06", () => {
    const quote = makeQuote([[1, 7777, 0]]);
    const res = convertQuoteToInvoices(quote.id, [
      { value: 500, unit: "amount", due_offset_days: 0 },
      { value: 7277, unit: "amount", due_offset_days: 30 },
    ]);
    if (!res.success) throw new Error(res.error);
    expect(res.data.invoices.map((inv) => inv.total)).toEqual([500, 7277]);
  });

  test("a full credit note takes back the odd cent too", () => {
    // 6.33 + 6.33 + 6.34; the last lines alone would credit 6.33.
    const last = split(makeQuote([[1, 100, 19]]).id, THIRDS)[2];
    expect([last.tax_total, last.total]).toEqual([6.34, 39.68]);
    markSent(last.id);
    const note = createCreditNote(last.id);
    if (!note.success) throw new Error(note.error);
    expect([note.data.tax_total, note.data.total]).toEqual([-6.34, -39.68]);
    markSent(note.data.id);
    expect(getInvoice(last.id)!.open_amount).toBe(0);
  });

  test("every mix of lines, discounts, pricing and shares", () => {
    const lines: Line[][] = [
      [[1, 0.01, 20]],
      [
        [3, 33.33, 19],
        [7, 12.49, 7],
        [1, 250, 0],
      ],
      [
        [2.5, 85.55, 20],
        [13, 9.99, 20],
        [1, 0.05, 5.5],
        [40, 1.15, 10],
      ],
    ];
    const discounts: Partial<NewQuote>[] = [
      {},
      { discount_type: "percentage", discount_value: 7.5 },
      { discount_type: "amount", discount_value: 10 },
    ];
    const shares = [THIRDS, [12.5, 37.5, 7.77, 42.23], Array(10).fill(10)];
    for (const quoteLines of lines) {
      for (const discount of discounts) {
        for (const prices_include_tax of [false, true]) {
          const first = makeQuote(quoteLines, { ...discount, prices_include_tax });
          shares.forEach((percents, i) => {
            const quote = i === 0 ? first : duplicateQuote(first.id)!;
            expectToAddUp(split(quote.id, percents), first);
          });
        }
      }
    }
  }, 60_000);
});

describe("what stays the same", () => {
  test("shares that come out in cents keep their unit prices", () => {
    const quote = makeQuote([
      [2, 100, 20],
      [1, 50, 10],
    ]);
    const invoices = split(quote.id, [40, 40, 20]);
    expect(invoices.map((inv) => inv.items.map((it) => [it.quantity, it.unit_price]))).toEqual([
      [
        [2, 40],
        [1, 20],
      ],
      [
        [2, 40],
        [1, 20],
      ],
      [
        [2, 20],
        [1, 10],
      ],
    ]);
    expect(amounts(invoices)).toEqual([
      [100, 0, 18, 118],
      [100, 0, 18, 118],
      [50, 0, 9, 59],
    ]);
  });

  test("a rate that changed since the quote is charged as on a single invoice", () => {
    const vat = createTaxDefinition({ name: "VAT", rate: 19 }).id;
    const quote = makeQuote([], {
      items: [{ description: "Work", quantity: 1, unit_price: 100, tax_id: vat }],
    });
    const copy = duplicateQuote(quote.id)!;
    updateTaxDefinition(vat, { name: "VAT", rate: 20 });
    const single = convertToInvoice(copy.id);
    if (!single.success) throw new Error(single.error);
    const whole = getInvoice(single.data.invoice_id)!;
    expect(whole.total).toBe(120);
    expectToAddUp(split(quote.id, THIRDS), whole);
  });

  test("the last draft can be saved: it has no line with a negative price", async () => {
    // 3 x 85.55 in halves came to 0.03 too much, taken off on a line of its own.
    const quote = makeQuote([[3, 85.55, 0]]);
    const last = split(quote.id, [50, 50])[1];
    const admin = getDb().query("SELECT id FROM users WHERE is_admin = 1").get() as { id: string };
    const token = await signToken({ sub: admin.id, username: "admin", is_admin: true });
    const res = await createApp().request(`/api/v1/invoices/${last.id}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: last.customer_id,
        issue_date: last.issue_date,
        currency: last.currency,
        items: last.items.map(({ description, quantity, unit_price, tax_rate }) => ({
          description,
          quantity,
          unit_price,
          tax_rate,
        })),
      }),
    });
    expect(res.status).toBe(200);
    expect(getInvoice(last.id)!.total).toBe(last.total);
  });
});
