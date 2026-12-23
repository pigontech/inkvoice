/**
 * The discount on a whole document in the tax summary, the QuickBooks and Xero
 * exports and revenue by product. They used to add up the lines as they were
 * before it, so they showed more VAT than was charged.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { updateSettings } from "../services/settings.service";
import { round2 } from "../utils/currency";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-document-discount-reports.db";
let app: Hono;
let token: string;
let customer: string;
const taxes: Record<string, string> = {};

function removeDb() {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
}

const request = (method: string, path: string, body?: unknown) =>
  app.request(`/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });

// biome-ignore lint/suspicious/noExplicitAny: test payloads
async function call(method: string, path: string, body?: unknown): Promise<any> {
  const res = await request(method, path, body);
  // biome-ignore lint/suspicious/noExplicitAny: test payloads
  const json = (await res.json()) as any;
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(json)}`);
  return json.data;
}

const line = (unit_price: number, tax: string | null, quantity = 1, description = "Work") => ({
  description,
  quantity,
  unit_price,
  tax_id: tax && taxes[tax],
});

/** An issued invoice, paid so that it counts in revenue too. */
async function paid(items: object[], fields: object = {}) {
  const { id } = await call("POST", "/invoices", {
    customer_id: customer,
    issue_date: "2026-10-01",
    currency: "EUR",
    items,
    ...fields,
  });
  await call("POST", `/invoices/${id}/mark-sent`);
  await call("POST", `/invoices/${id}/mark-paid`);
  return call("GET", `/invoices/${id}`);
}
const percent = (discount_value: number) => ({ discount_type: "percentage", discount_value });
const amount = (discount_value: number) => ({ discount_type: "amount", discount_value });

/** As 0.3.3 stored it: the discount came off the total, the VAT stayed. */
function asBefore034(id: string) {
  getDb().run(
    `UPDATE invoices SET tax_total = (SELECT SUM(tax_amount) FROM invoice_items WHERE invoice_id = ?1)
     WHERE id = ?1`,
    [id],
  );
  getDb().run(
    `UPDATE invoices SET total = ROUND(subtotal - discount_amount + tax_total, 2),
       amount_paid = ROUND(subtotal - discount_amount + tax_total, 2) WHERE id = ?`,
    [id],
  );
  return call("GET", `/invoices/${id}`);
}

const taxSummary = () => call("GET", "/reports/tax-summary");
const byProduct = async () =>
  Object.fromEntries(
    (await call("GET", "/reports/revenue-by-product")).rows.map(
      (row: { product_name: string; total_revenue: number }) => [
        row.product_name,
        round2(row.total_revenue),
      ],
    ),
  );
/** The rows of an export by their column names. */
async function exported(format: "xero" | "quickbooks"): Promise<Record<string, string>[]> {
  const res = await request(
    "GET",
    `/reports/accounting-export/csv?dataset=invoices&format=${format}`,
  );
  const [header, ...rows] = (await res.text())
    .replace(/^\uFEFF/, "")
    .trim()
    .split("\r\n")
    .map((row) => row.split(","));
  return rows.map((row) => Object.fromEntries(header.map((name, i) => [name, row[i]])));
}
const pick = (rows: Record<string, string>[], ...names: string[]) =>
  rows.map((row) => names.map((name) => row[name]));

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "document-discount-pass";
  process.env.JWT_SECRET = "document-discount-secret-at-least-32-chars";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  removeDb();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  const login = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "document-discount-pass" }),
  });
  token = ((await login.json()) as { data: { token: string } }).data.token;
  updateSettings({ currency: "EUR", base_currency: "EUR" });
  for (const [name, rate] of Object.entries({ V19: 19, V7: 7, GST: 5, QST: 9.975 })) {
    taxes[name] = (await call("POST", "/tax-definitions", { name, rate })).id;
  }
  taxes.Quebec = (
    await call("POST", "/tax-definitions", {
      name: "GST + QST",
      component_ids: [taxes.GST, taxes.QST],
    })
  ).id;
  customer = (await call("POST", "/customers", { name: "Harbor" })).id;
});

afterAll(() => {
  closeDatabase();
  removeDb();
});

beforeEach(() => {
  getDb().run("PRAGMA foreign_keys = OFF");
  for (const table of ["invoices", "invoice_items", "invoice_item_taxes", "payments"]) {
    getDb().run(`DELETE FROM ${table}`);
  }
  getDb().run("PRAGMA foreign_keys = ON");
});

describe("1,000 at 19% with 10% off", () => {
  test("counts as 900 and 171, as on the invoice", async () => {
    const { invoice_number, total } = await paid([line(1000, "V19")], percent(10));
    expect(total).toBe(1071);
    const { rows, totals } = await taxSummary();
    expect(rows).toEqual([
      { tax_name: "V19", tax_rate: 19, taxable_amount: 900, tax_collected: 171 },
    ]);
    expect(totals).toEqual({ taxable_amount: 900, tax_collected: 171 });
    expect(await byProduct()).toEqual({ Work: 900 });
    expect(
      pick(await exported("xero"), "InvoiceNumber", "Quantity", "UnitAmount", "TaxAmount"),
    ).toEqual([[invoice_number, "1", "900.00", "171.00"]]);
    expect(
      pick(await exported("quickbooks"), "ItemQuantity", "ItemRate", "ItemAmount", "TaxRate"),
    ).toEqual([["1", "900.00", "900.00", "19"]]);
  });

  test("from before 0.3.4 it counts with the 190 that were charged", async () => {
    const { total } = await asBefore034((await paid([line(1000, "V19")], percent(10))).id);
    expect(total).toBe(1090);
    expect((await taxSummary()).totals).toEqual({ taxable_amount: 1000, tax_collected: 190 });
    // The books get what the customer owes: 900 and 190.
    expect(pick(await exported("xero"), "UnitAmount", "TaxAmount")).toEqual([["900.00", "190.00"]]);
    expect(await byProduct()).toEqual({ Work: 900 });
  });

  test("a credit note takes the same off again", async () => {
    const { id } = await paid([line(1000, "V19")], percent(10));
    const note = await call("POST", `/invoices/${id}/credit-note`);
    await call("POST", `/invoices/${note.id}/mark-sent`);
    await call("POST", `/invoices/${note.id}/mark-paid`);
    const { rows, totals } = await taxSummary();
    expect(rows).toEqual([{ tax_name: "V19", tax_rate: 19, taxable_amount: 0, tax_collected: 0 }]);
    expect(totals).toEqual({ taxable_amount: 0, tax_collected: 0 });
    expect(await byProduct()).toEqual({ Work: 0 });
  });
});

test("a mix of invoices adds up to what was charged, to the cent", async () => {
  const usd = { currency: "USD", exchange_rate: 0.9 };
  const all = [
    await paid([line(333.33, "V19", 3), line(12.49, "V7", 7), line(5.55, null)], percent(12.5)),
    await paid([line(100, "V19"), line(100, "V7", 1, "Books"), line(0.99, "V7", 3)], amount(50)),
    await paid([line(33.33, "V19", 3), line(19.99, "V7")]),
    await paid([line(26.99, "Quebec"), line(80, "GST"), line(10, "Quebec", 2)], percent(5)),
    await paid([line(119, "V19", 3), line(9.99, "V7", 11)], {
      ...percent(3),
      prices_include_tax: true,
    }),
    await paid([line(77.77, "V19", 1.5), line(18, "V7")], { ...usd, ...amount(20) }),
    await paid([line(250, "V19"), line(40, "V7")], percent(100)),
    await asBefore034((await paid([line(450, "V19", 2), line(60, "V7")], amount(75))).id),
  ];
  const quantities = { items: [{ item_id: all[0].items[0].id, quantity: 1 }] };
  for (const note of [
    await call("POST", `/invoices/${all[0].id}/credit-note`, quantities),
    await call("POST", `/invoices/${all[1].id}/credit-note`),
  ]) {
    await call("POST", `/invoices/${note.id}/mark-sent`);
    await call("POST", `/invoices/${note.id}/mark-paid`);
    all.push(await call("GET", `/invoices/${note.id}`));
  }
  expect(all.at(-1).discount_amount).toBe(-50);
  const sum = (value: (doc: (typeof all)[number]) => number) =>
    round2(all.reduce((total, doc) => total + value(doc) * doc.exchange_rate, 0));

  const { rows, totals } = await taxSummary();
  expect(round2(totals.tax_collected)).toBe(sum((doc) => doc.tax_total));
  expect(
    round2(
      rows.reduce((total: number, row: { tax_collected: number }) => total + row.tax_collected, 0),
    ),
  ).toBe(sum((doc) => doc.tax_total));
  // The one from before 0.3.4 was taxed on what it came to without the discount.
  expect(round2(totals.taxable_amount)).toBe(
    round2(sum((doc) => doc.subtotal - doc.discount_amount) + 75),
  );

  const revenue = Object.values(await byProduct()) as number[];
  expect(round2(revenue.reduce((a, b) => a + b, 0))).toBeCloseTo(
    sum((doc) => doc.subtotal - doc.discount_amount),
    1,
  );

  const xero = await exported("xero");
  const quickbooks = await exported("quickbooks");
  for (const doc of all.filter((d) => d.type !== "credit_note")) {
    const net = round2(doc.subtotal - doc.discount_amount);
    const own = xero.filter((row) => row.InvoiceNumber === doc.invoice_number);
    const total = own.reduce(
      (t, row) => t + round2(Number(row.Quantity) * Number(row.UnitAmount)) + Number(row.TaxAmount),
      0,
    );
    expect([doc.invoice_number, round2(total)]).toEqual([doc.invoice_number, doc.total]);
    const amounts = quickbooks
      .filter((row) => row.InvoiceNo === doc.invoice_number)
      .reduce((t, row) => t + Number(row.ItemAmount), 0);
    expect([doc.invoice_number, round2(amounts)]).toEqual([doc.invoice_number, net]);
  }
});

test("each rate has what the invoice says for it", async () => {
  const { tax_summary } = await paid(
    [line(26.99, "Quebec"), line(80, "GST"), line(100, "V19"), line(100, "V7", 3)],
    amount(33.33),
  );
  const { rows, totals } = await taxSummary();
  expect(
    rows.map((r: { tax_rate: number; tax_collected: number }) => [
      r.tax_rate,
      round2(r.tax_collected),
    ]),
  ).toEqual(
    tax_summary
      .map((r: { rate: number; amount: number }) => [r.rate, r.amount])
      .sort((a: number[], b: number[]) => a[0] - b[0]),
  );
  // A line with two taxes is taxable once in the total.
  expect(round2(totals.taxable_amount)).toBe(round2(506.99 - 33.33));
});

test("without a discount every row stays as it was", async () => {
  await paid([line(33.33, "V19", 3), line(19.99, "V7"), line(5, null)]);
  await paid([line(26.99, "Quebec")]);
  const { rows, totals } = await taxSummary();
  expect(rows).toEqual([
    { tax_name: "No Tax", tax_rate: 0, taxable_amount: 5, tax_collected: 0 },
    { tax_name: "GST", tax_rate: 5, taxable_amount: 26.99, tax_collected: 1.35 },
    { tax_name: "V7", tax_rate: 7, taxable_amount: 19.99, tax_collected: 1.4 },
    { tax_name: "QST", tax_rate: 9.975, taxable_amount: 26.99, tax_collected: 2.69 },
    { tax_name: "V19", tax_rate: 19, taxable_amount: 99.99, tax_collected: 19 },
  ]);
  expect(round2(totals.taxable_amount)).toBe(151.97);
  expect(pick(await exported("xero"), "Quantity", "UnitAmount", "TaxAmount")).toEqual([
    ["3", "33.33", "19.00"],
    ["1", "19.99", "1.40"],
    ["1", "5.00", "0.00"],
    ["1", "26.99", "4.04"],
  ]);
  expect(pick(await exported("quickbooks"), "ItemRate", "ItemAmount")).toEqual([
    ["33.33", "99.99"],
    ["19.99", "19.99"],
    ["5.00", "5.00"],
    ["26.99", "26.99"],
  ]);
});

test("Xero and QuickBooks get a unit price that makes the line's amount", async () => {
  // 11 x 9.99 with 7% inside: 102.70 net, 9.34 each would make 102.74.
  await paid([line(9.99, "V7", 11)], { prices_include_tax: true });
  // An hour at a rate with three decimals.
  await paid([line(0.125, null, 1000)]);
  // 3,230.10 net: four decimals are not enough for this many pieces.
  await paid([line(0.0333, null, 100000)], percent(3));
  const rows = pick(await exported("xero"), "Quantity", "UnitAmount");
  expect(rows).toEqual([
    ["11", "9.3364"],
    ["1000", "0.1250"],
    ["1", "3230.10"],
  ]);
  expect(
    pick(await exported("quickbooks"), "ItemQuantity", "ItemRate", "ItemAmount", "TaxRate"),
  ).toEqual([
    ["11", "9.3364", "102.70", "7"],
    ["1000", "0.1250", "125.00", "0"],
    ["1", "3230.10", "3230.10", "0"],
  ]);
});
