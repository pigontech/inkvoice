/**
 * The exchange rate of an invoice that is out already (PIG-250): it can change
 * in every status, only reports follow, and Reports finds the old invoices
 * that count 1:1.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";
import { listProfiles } from "../xml/profile-registry";

const TEST_DB = "./data/test-invoice-exchange-rate.db";
let app: Hono;
let token: string;
let viewer: string;
let customer: string;

function removeDb() {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
}

const request = (method: string, path: string, body?: unknown, as = token) =>
  app.request(`/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${as}` },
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

async function login(username: string, password: string): Promise<string> {
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  return ((await res.json()) as { data: { token: string } }).data.token;
}

/** A sent invoice over 1,000 with 20% tax. */
async function sent(fields: object = {}) {
  const { id } = await call("POST", "/invoices", {
    customer_id: customer,
    issue_date: "2026-10-01",
    due_date: "2099-01-01",
    currency: "USD",
    exchange_rate: 1,
    items: [{ description: "Work", quantity: 1, unit_price: 1000, tax_rate: 20 }],
    ...fields,
  });
  return call("POST", `/invoices/${id}/mark-sent`);
}
const get = (id: string) => call("GET", `/invoices/${id}`);
const rates = async (...ids: string[]) =>
  Promise.all(ids.map(async (id) => (await get(id)).exchange_rate));
const setRate = (id: string, exchange_rate: unknown, as = token) =>
  request("PUT", `/invoices/${id}/exchange-rate`, { exchange_rate }, as);
const logged = (action: string) =>
  getDb()
    .query(
      "SELECT user_name, resource_type, resource_id, metadata FROM activity_log WHERE action = ?",
    )
    .all(action)
    // biome-ignore lint/suspicious/noExplicitAny: rows of the log
    .map((row: any) => ({ ...row, metadata: JSON.parse(row.metadata) }));

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "invoice-rate-pass";
  process.env.JWT_SECRET = "invoice-rate-secret-at-least-32-characters";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  removeDb();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  token = await login("admin", "invoice-rate-pass");
  await call("POST", "/users", { username: "vera", password: "viewer-pass-1", role: "Viewer" });
  viewer = await login("vera", "viewer-pass-1");
});

afterAll(() => {
  closeDatabase();
  removeDb();
});

beforeEach(async () => {
  getDb().run("PRAGMA foreign_keys = OFF");
  for (const table of ["invoices", "payments", "activity_log"]) getDb().run(`DELETE FROM ${table}`);
  getDb().run("PRAGMA foreign_keys = ON");
  updateSettings({ currency: "EUR", base_currency: "EUR", exchange_rate_auto_fetch: "false" });
  customer = (await call("POST", "/customers", { name: "Harbor", currency: "USD" })).id;
});

test("a paid invoice gets another rate: the reports change, nothing else does", async () => {
  const { id, share_token } = await sent();
  await call("POST", `/invoices/${id}/mark-paid`);
  const seen = async () => {
    const texts = [`/invoices/${id}/preview`, `/public/invoices/${share_token}`].concat(
      listProfiles().map((profile) => `/invoices/${id}/xml/${profile.id}`),
    );
    return Promise.all(texts.map(async (path) => (await request("GET", path)).text()));
  };
  const counted = async () => [
    (await call("GET", "/dashboard/stats")).total_revenue,
    (await call("GET", "/reports/tax-summary")).totals.tax_collected,
    (await call("GET", "/reports/currency-breakdown")).base_total,
  ];
  // The first look at the public page is stored, so it comes before the comparison.
  await seen();
  const before = await seen();
  const { updated_at: _, exchange_rate, ...invoice } = await get(id);
  expect(exchange_rate).toBe(1);
  expect(await counted()).toEqual([1200, 200, 1200]);

  const res = await setRate(id, 0.9);
  expect(res.status).toBe(200);
  expect(((await res.json()) as { data: { exchange_rate: number } }).data.exchange_rate).toBe(0.9);
  expect(await counted()).toEqual([1080, 180, 1080]);
  expect(await get(id)).toEqual({
    ...invoice,
    exchange_rate: 0.9,
    updated_at: expect.any(String),
  });
  expect(await seen()).toEqual(before);
  expect(before[1]).not.toContain("exchange_rate");

  expect(logged("exchange_rate_changed")).toEqual([
    {
      user_name: "admin",
      resource_type: "invoice",
      resource_id: id,
      metadata: { invoice_number: invoice.invoice_number, currency: "USD", from: 1, to: 0.9 },
    },
  ]);
});

test("it works in every status, also on a draft and a voided invoice", async () => {
  const draft = await call("POST", "/invoices", {
    customer_id: customer,
    issue_date: "2026-10-01",
    currency: "USD",
    items: [{ description: "Work", quantity: 1, unit_price: 10 }],
  });
  const voided = await sent();
  await call("POST", `/invoices/${voided.id}/void`);
  for (const id of [draft.id, voided.id]) expect((await setRate(id, 0.8)).status).toBe(200);
  expect(await rates(draft.id, voided.id)).toEqual([0.8, 0.8]);
});

test("its credit notes get the same rate and have none of their own", async () => {
  const invoice = await sent();
  const other = await sent();
  const note = await call("POST", `/invoices/${invoice.id}/credit-note`);
  await setRate(invoice.id, 0.9);
  expect(await rates(invoice.id, note.id, other.id)).toEqual([0.9, 0.9, 1]);
  expect((await setRate(note.id, 0.5)).status).toBe(400);
  expect(await rates(invoice.id, note.id)).toEqual([0.9, 0.9]);
});

test("it refuses what makes no sense", async () => {
  const own = await sent({ currency: "EUR" });
  expect((await setRate(own.id, 0.9)).status).toBe(400);
  const { id } = await sent();
  for (const rate of [0, -1, "0.9", null, undefined]) {
    expect((await setRate(id, rate)).status).toBe(400);
  }
  expect((await setRate("missing", 0.9)).status).toBe(404);
  expect((await setRate(id, 0.9, viewer)).status).toBe(403);
  await call("POST", `/invoices/${id}/void`);
  await call("DELETE", `/invoices/${id}`);
  expect((await setRate(id, 0.9)).status).toBe(404);
  // The same rate again is no change.
  const same = await sent({ exchange_rate: 0.7 });
  expect((await setRate(same.id, 0.7)).status).toBe(200);
  expect(logged("exchange_rate_changed")).toEqual([]);
});

test("Reports, By currency: how many count 1:1, and one rate for all of them", async () => {
  const old = [await sent({ issue_date: "2026-03-01" }), await sent({ issue_date: "2026-04-01" })];
  const note = await call("POST", `/invoices/${old[0].id}/credit-note`);
  const rated = await sent({ exchange_rate: 0.8 });
  const before = await sent({ issue_date: "2025-12-31" });
  const pounds = await sent({ currency: "GBP" });
  await sent({ currency: "EUR" });
  const draft = await call("POST", `/invoices/${old[0].id}/duplicate`);

  const range = { date_from: "2026-01-01", date_to: "2026-12-31" };
  const unrated = async () =>
    Object.fromEntries(
      (await call("GET", `/reports/currency-breakdown?${new URLSearchParams(range)}`)).rows.map(
        (row: { currency: string; unrated_count: number }) => [row.currency, row.unrated_count],
      ),
    );
  expect(await unrated()).toEqual({ USD: 2, GBP: 1, EUR: 0 });

  const body = { currency: "USD", exchange_rate: 0.9, ...range };
  expect((await request("PUT", "/invoices/exchange-rate", body, viewer)).status).toBe(403);
  expect(await call("PUT", "/invoices/exchange-rate", body)).toEqual({ updated: 2 });
  expect(await unrated()).toEqual({ USD: 0, GBP: 1, EUR: 0 });
  expect(await rates(old[0].id, old[1].id, note.id)).toEqual([0.9, 0.9, 0.9]);
  // Not those with a rate, outside the period or in another currency.
  expect(await rates(rated.id, before.id, pounds.id)).toEqual([0.8, 1, 1]);
  expect(await rates(draft.id)).toEqual([0.8]);

  expect(logged("exchange_rates_set")).toEqual([
    {
      user_name: "admin",
      resource_type: "invoice",
      resource_id: null,
      metadata: { currency: "USD", to: 0.9, count: 2 },
    },
  ]);

  // Without a period it is all of them.
  expect(
    await call("PUT", "/invoices/exchange-rate", { currency: "usd", exchange_rate: 0.95 }),
  ).toEqual({ updated: 1 });
  expect(await rates(before.id)).toEqual([0.95]);
  expect(
    await call("PUT", "/invoices/exchange-rate", { currency: "USD", exchange_rate: 0.95 }),
  ).toEqual({ updated: 0 });
  expect(logged("exchange_rates_set")).toHaveLength(2);

  for (const wrong of [
    { currency: "EUR", exchange_rate: 0.9 },
    { currency: "USD", exchange_rate: 0 },
    { exchange_rate: 0.9 },
  ]) {
    expect((await request("PUT", "/invoices/exchange-rate", wrong)).status).toBe(400);
  }
});
