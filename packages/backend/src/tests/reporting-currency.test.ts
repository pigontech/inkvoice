/**
 * Changing the reporting currency (PIG-252): every stored rate is one to it, so
 * all of them change with it, and the figures of a document stay as they are.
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

const TEST_DB = "./data/test-reporting-currency.db";
let app: Hono;
let token: string;
let customer: string;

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

/** A sent invoice over 1,000. */
async function sent(currency: string, exchange_rate: number, fields: object = {}) {
  const { id } = await call("POST", "/invoices", {
    customer_id: customer,
    issue_date: "2026-10-01",
    due_date: "2026-11-01",
    currency,
    exchange_rate,
    items: [{ description: "Work", quantity: 1, unit_price: 1000, tax_rate: 0 }],
    ...fields,
  });
  await call("POST", `/invoices/${id}/mark-sent`);
  return id as string;
}
const spent = async (currency: string, exchange_rate: number) =>
  (
    await call("POST", "/expenses", {
      description: "Train",
      amount: 100,
      expense_date: "2026-10-05",
      currency,
      exchange_rate,
    })
  ).id as string;
const rate = async (path: string) => (await call("GET", path)).exchange_rate as number;
const settings = () => call("GET", "/settings");
const outstanding = async () => (await call("GET", "/dashboard/stats")).total_outstanding as number;
const logged = () =>
  getDb()
    .query(
      "SELECT action, user_name, metadata FROM activity_log WHERE resource_type = 'settings' ORDER BY rowid",
    )
    .all()
    .map((row) => {
      const { action, user_name, metadata } = row as Record<string, string>;
      return { action, user_name, ...JSON.parse(metadata) };
    });

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_PASS = "admin123";
  resetEnvCache();
  removeDb();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "admin123" }),
  });
  token = ((await res.json()) as { data: { token: string } }).data.token;
  customer = (await call("POST", "/customers", { name: "Acme" })).id;
});

beforeEach(() => {
  for (const table of ["invoices", "expenses", "activity_log"]) getDb().run(`DELETE FROM ${table}`);
  updateSettings({ currency: "USD", base_currency: "USD", onboarding_completed: "true" });
});

afterAll(() => {
  closeDatabase();
  removeDb();
});

test("every rate is converted, and what is in the new currency counts as it is", async () => {
  const eur = await sent("EUR", 1.08);
  const usd = await sent("USD", 1);
  const gbp = await sent("GBP", 1.25);
  const jpy = await sent("JPY", 1);
  const train = await spent("GBP", 1.25);
  const taxi = await spent("USD", 1);
  const before = await call("GET", `/invoices/${gbp}`);

  await call("PUT", "/settings", { base_currency: "EUR", base_currency_rate: "0.926" });

  expect(await rate(`/invoices/${eur}`)).toBe(1);
  expect(await rate(`/invoices/${usd}`)).toBe(0.926);
  expect(await rate(`/invoices/${gbp}`)).toBe(1.1575);
  // Nobody gave this one a rate, and Reports goes on asking for it.
  expect(await rate(`/invoices/${jpy}`)).toBe(1);
  expect(await rate(`/expenses/${train}`)).toBe(1.1575);
  expect(await rate(`/expenses/${taxi}`)).toBe(0.926);
  expect(await outstanding()).toBeCloseTo(1000 + 926 + 1157.5 + 1000, 2);

  const after = await call("GET", `/invoices/${gbp}`);
  expect({ ...after, exchange_rate: 0, updated_at: "" }).toEqual({
    ...before,
    exchange_rate: 0,
    updated_at: "",
  });
  expect(logged()).toEqual([
    {
      action: "base_currency_changed",
      user_name: "admin",
      from: "USD",
      to: "EUR",
      rate: 0.926,
      invoices: 3,
      expenses: 2,
    },
  ]);
});

test("credit notes, drafts and what is in the trash are converted too", async () => {
  const invoice = await sent("GBP", 1.25);
  const note = await call("POST", `/invoices/${invoice}/credit-note`, {});
  const draft = await call("POST", "/invoices", {
    customer_id: customer,
    issue_date: "2026-10-01",
    items: [{ description: "Work", quantity: 1, unit_price: 10, tax_rate: 0 }],
  });
  await call("DELETE", `/invoices/${draft.id}`);

  await call("PUT", "/settings", { base_currency: "EUR", base_currency_rate: "0.9" });

  const rates = getDb().query("SELECT id, exchange_rate FROM invoices").values();
  expect(Object.fromEntries(rates)).toEqual({
    [invoice]: 1.125,
    [note.id]: 1.125,
    [draft.id]: 0.9,
  });
});

test("without the rate the change is refused and nothing is saved", async () => {
  const id = await sent("EUR", 1.08);
  await sent("USD", 1);

  const res = await request("PUT", "/settings", { base_currency: "EUR", company_name: "New" });
  expect(res.status).toBe(400);
  const { code, error } = (await res.json()) as { code: string; error: string };
  expect(code).toBe("BASE_CURRENCY_RATE_MISSING");
  expect(error).toContain("what 1 USD is in EUR");
  for (const base_currency_rate of ["", "0", "-1", "abc", 0.92]) {
    const bad = await request("PUT", "/settings", { base_currency: "EUR", base_currency_rate });
    expect([base_currency_rate, bad.status]).toEqual([base_currency_rate, 400]);
  }

  expect((await settings()).base_currency).toBe("USD");
  expect((await settings()).company_name).not.toBe("New");
  expect(await rate(`/invoices/${id}`)).toBe(1.08);
  expect(logged()).toEqual([]);
});

test("while reports follow the default currency, that one asks for the rate as well", async () => {
  updateSettings({ base_currency: "" });
  const id = await sent("USD", 1);

  const res = await request("PUT", "/settings", { currency: "EUR" });
  expect(res.status).toBe(400);
  expect(((await res.json()) as { error: string }).error).toContain('send "base_currency": "USD"');

  await call("PUT", "/settings", { currency: "EUR", base_currency: "USD" });
  expect(await rate(`/invoices/${id}`)).toBe(1);

  updateSettings({ currency: "USD", base_currency: "" });
  await call("PUT", "/settings", { currency: "EUR", base_currency_rate: "0.926" });
  expect(await rate(`/invoices/${id}`)).toBe(0.926);
});

test("nothing is asked before there is something to convert", async () => {
  await call("PUT", "/settings", { base_currency: "TRY" });
  expect(logged()).toEqual([{ action: "changed", user_name: "admin", changed: ["base_currency"] }]);

  // All in the new currency: what they count in is clear.
  const id = await sent("EUR", 48);
  await call("PUT", "/settings", { base_currency: "EUR" });
  expect(await rate(`/invoices/${id}`)).toBe(1);
});

test("saving the same settings again converts nothing a second time", async () => {
  const id = await sent("USD", 1);
  const change = { base_currency: "EUR", base_currency_rate: "0.926" };
  await call("PUT", "/settings", change);
  await call("PUT", "/settings", change);
  expect(await rate(`/invoices/${id}`)).toBe(0.926);
  expect(logged()).toHaveLength(1);
});

test("the first-run setup finishes, also when there is an invoice already", async () => {
  const id = await sent("USD", 1);
  updateSettings({ onboarding_completed: "false", base_currency: "" });
  await call("PUT", "/settings", {
    onboarding_completed: "true",
    currency: "EUR",
    base_currency: "EUR",
  });
  expect(await settings()).toMatchObject({ currency: "EUR", base_currency: "USD" });
  expect(await rate(`/invoices/${id}`)).toBe(1);
});

test("a document in the old reporting currency counts from now on as that currency does", async () => {
  // A change before this version left the rates as they were: reports are in
  // EUR, and the invoice in EUR still has the rate it had to USD.
  const eur = await sent("EUR", 1);
  getDb().run("UPDATE invoices SET exchange_rate = 1.08 WHERE id = ?", [eur]);
  updateSettings({ base_currency: "EUR" });
  await call("PUT", "/settings", { base_currency: "USD", base_currency_rate: "1.1" });
  expect(await rate(`/invoices/${eur}`)).toBe(1.1);
});
