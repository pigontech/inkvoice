// The quote, expense, product and customer lists show how many records each tab
// holds and how big the whole list is. A tab's number must match the rows the
// tab shows, so the counts apply the list's other filters the same way.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { countCustomers, createCustomer } from "../services/customer.service";
import {
  countExpenses,
  createExpense,
  listExpenses,
  rebillExpense,
} from "../services/expense.service";
import { countProducts, createProduct, listProducts } from "../services/product.service";
import {
  acceptQuote,
  countQuotes,
  createQuote,
  deleteQuote,
  listQuotes,
  rejectQuote,
  sendQuote,
} from "../services/quote.service";
import type { QuoteStatus } from "../types/quote";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-list-counts.db";
let app: Hono;
let token: string;
let acme: string;
let beta: string;
let quotesBefore: ReturnType<typeof countQuotes>;
let expensesBefore: ReturnType<typeof countExpenses>;
let productsBefore: ReturnType<typeof countProducts>;
let customersBefore: number;

function makeQuote(customerId: string, issue: string, validUntil?: string) {
  return createQuote({
    customer_id: customerId,
    issue_date: issue,
    valid_until: validUntil,
    items: [{ description: "Work", quantity: 1, unit_price: 100 }],
  });
}

async function get(path: string) {
  const res = await app.request(`/api/v1${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return { status: res.status, body: (await res.json()) as any };
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "listcountspass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();

  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "listcountspass" }),
  });
  token = ((await res.json()) as any).data.token;

  quotesBefore = countQuotes({});
  expensesBefore = countExpenses({});
  productsBefore = countProducts({});
  customersBefore = countCustomers().total;

  acme = createCustomer({ name: "Acme Tally" }).id;
  beta = createCustomer({ name: "Beta Tally" }).id;

  // Acme: a draft, a sent quote past its date (so expired), an accepted one.
  makeQuote(acme, "2026-01-10");
  sendQuote(makeQuote(acme, "2026-02-10", "2020-03-10").id);
  acceptQuote(makeQuote(acme, "2026-03-10", "2099-04-10").id);
  // Beta: a sent one, a rejected one, one in the trash.
  sendQuote(makeQuote(beta, "2026-04-10", "2099-05-10").id);
  rejectQuote(makeQuote(beta, "2026-05-10", "2099-06-10").id);
  deleteQuote(makeQuote(beta, "2026-06-10").id);

  // Expenses: one own cost, two billable ones, of which one is already re-billed.
  createExpense({ vendor: "Tally Office", expense_date: "2026-01-05", amount: 10 });
  createExpense({
    vendor: "Tally Travel",
    expense_date: "2026-02-05",
    amount: 20,
    customer_id: acme,
    is_billable: 1,
  });
  const billed = createExpense({
    vendor: "Tally Hosting",
    expense_date: "2026-03-05",
    amount: 30,
    customer_id: acme,
    is_billable: 1,
  });
  expect(rebillExpense(billed.id).success).toBe(true);

  createProduct({ name: "Tally Consulting", unit_price: 100, category: "service" });
  createProduct({ name: "Tally Widget", unit_price: 5, category: "goods" });
  createProduct({ name: "Tally Router", unit_price: 80, category: "Hardware" });
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

const noQuotes = { draft: 0, sent: 0, accepted: 0, rejected: 0, expired: 0, converted: 0 };

describe("countQuotes", () => {
  test("counts each status for the filters, with past-date quotes already expired", () => {
    expect(countQuotes({ customer_id: acme }).by_status).toEqual({
      ...noQuotes,
      draft: 1,
      expired: 1,
      accepted: 1,
    });
    // The trash stays out.
    expect(countQuotes({ customer_id: beta }).by_status).toEqual({
      ...noQuotes,
      sent: 1,
      rejected: 1,
    });
  });

  test("each tab's number matches the rows the list shows for it", () => {
    for (const filters of [
      { search: "Acme Tally" },
      { from: "2026-02-01", to: "2026-04-30" },
      { customer_id: beta, from: "2026-05-01" },
    ]) {
      const counts = countQuotes(filters);
      for (const status of Object.keys(noQuotes) as QuoteStatus[]) {
        const listed = listQuotes({ ...filters, status, page: 1, limit: 1 });
        expect({ filters, status, count: counts.by_status[status] }).toEqual({
          filters,
          status,
          count: listed.total,
        });
      }
    }
  });

  test("the total ignores the filters and leaves out the trash", () => {
    expect(countQuotes({ search: "nothing matches this" }).total).toBe(quotesBefore.total + 5);
  });
});

describe("countExpenses", () => {
  test("splits the matching expenses by where they stand on re-billing", () => {
    expect(countExpenses({ search: "Tally" }).by_billing).toEqual({
      not_billable: 1,
      unbilled: 1,
      billed: 1,
    });
    expect(countExpenses({ search: "Tally", date_from: "2026-02-01" }).by_billing).toEqual({
      not_billable: 0,
      unbilled: 1,
      billed: 1,
    });
  });

  test("the Billable and Unbilled tabs list as many rows as their counts say", () => {
    const filters = { search: "Tally" };
    const { by_billing } = countExpenses(filters);
    const billable = listExpenses({ ...filters, billable: "true", page: 1, limit: 20 });
    expect(billable.total).toBe(by_billing.unbilled + by_billing.billed);
    const unbilled = listExpenses({
      ...filters,
      billable: "true",
      billed: "false",
      page: 1,
      limit: 20,
    });
    expect(unbilled.items.map((e) => e.vendor)).toEqual(["Tally Travel"]);
    const all = listExpenses({ ...filters, page: 1, limit: 20 });
    expect(all.total).toBe(by_billing.not_billable + by_billing.unbilled + by_billing.billed);
  });

  test("the total ignores the filters", () => {
    expect(countExpenses({ search: "nothing matches this" }).total).toBe(expensesBefore.total + 3);
  });
});

describe("countProducts", () => {
  test("counts each category for the search, custom categories included", () => {
    expect(countProducts({ search: "Tally" }).by_category).toEqual({
      service: 1,
      goods: 1,
      Hardware: 1,
    });
    const counts = countProducts({ search: "Router" });
    expect(counts.by_category).toEqual({ Hardware: 1 });
    expect(listProducts({ search: "Router", category: "Hardware", page: 1, limit: 1 }).total).toBe(
      1,
    );
  });

  test("the total ignores the search", () => {
    expect(countProducts({ search: "nothing matches this" }).total).toBe(productsBefore.total + 3);
  });
});

describe("count routes", () => {
  test("GET /quotes/counts applies the filters and ignores a status", async () => {
    const { status, body } = await get(`/quotes/counts?customer_id=${beta}&status=sent`);
    expect(status).toBe(200);
    expect(body.data.by_status).toEqual({ ...noQuotes, sent: 1, rejected: 1 });
    expect(body.data.total).toBe(quotesBefore.total + 5);
  });

  test("GET /expenses/counts applies the filters", async () => {
    const { status, body } = await get("/expenses/counts?search=Tally&date_to=2026-02-28");
    expect(status).toBe(200);
    expect(body.data.by_billing).toEqual({ not_billable: 1, unbilled: 1, billed: 0 });
    expect(body.data.total).toBe(expensesBefore.total + 3);
  });

  test("GET /expenses lists only the unbilled ones when asked", async () => {
    const { body } = await get("/expenses?search=Tally&billable=true&billed=false");
    expect(body.data.items.map((e: any) => e.vendor)).toEqual(["Tally Travel"]);
  });

  test("GET /products/counts applies the search", async () => {
    const { status, body } = await get("/products/counts?search=Widget");
    expect(status).toBe(200);
    expect(body.data.by_category).toEqual({ goods: 1 });
    expect(body.data.total).toBe(productsBefore.total + 3);
  });

  test("GET /customers/counts returns the size of the whole list", async () => {
    const { status, body } = await get("/customers/counts?search=nothing");
    expect(status).toBe(200);
    expect(body.data).toEqual({ total: customersBefore + 2 });
  });
});
