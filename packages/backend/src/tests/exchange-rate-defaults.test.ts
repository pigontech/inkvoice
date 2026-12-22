/**
 * The exchange rate of a document that comes without one (PIG-250). It used to
 * be 1, so the reports counted 1,000 USD as 1,000 EUR.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { runPluginMigrations } from "../plugins/runner";
import { __clearRateCache, loadRates } from "../services/exchange-rate.service";
import { runScheduledTasks } from "../services/scheduler";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-exchange-rate-defaults.db";
const DAY = "2026-10-01";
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

// biome-ignore lint/suspicious/noExplicitAny: test payloads
async function call(method: string, path: string, body?: unknown): Promise<any> {
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  // biome-ignore lint/suspicious/noExplicitAny: test payloads
  const json = (await res.json()) as any;
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(json)}`);
  return json.data;
}

const item = { description: "Work", quantity: 1, unit_price: 1000 };
const invoice = (fields: object = {}) =>
  call("POST", "/invoices", {
    customer_id: customer,
    issue_date: DAY,
    currency: "USD",
    items: [item],
    ...fields,
  });
const expense = (fields: object = {}) =>
  call("POST", "/expenses", { expense_date: DAY, amount: 50, currency: "USD", ...fields });
const rateOf = async (id: string) => (await call("GET", `/invoices/${id}`)).exchange_rate;

// The European Central Bank, 1 EUR = 1.25 USD, so 1 USD = 0.8 EUR.
const realFetch = globalThis.fetch;
let requests: string[];
let online: boolean;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "exchange-rate-pass";
  process.env.JWT_SECRET = "exchange-rate-secret-at-least-32-chars";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  removeDb();
  initDatabase();
  runMigrations();
  runPluginMigrations();
  await seed();
  app = createApp();
  const login = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "exchange-rate-pass" }),
  });
  token = ((await login.json()) as { data: { token: string } }).data.token;
});

afterAll(() => {
  closeDatabase();
  removeDb();
});

beforeEach(async () => {
  requests = [];
  online = true;
  globalThis.fetch = (async (url: string | URL | Request) => {
    requests.push(String(url instanceof Request ? url.url : url));
    if (!online) throw new Error("offline");
    return new Response("<Cube currency='USD' rate='1.25'/><Cube currency='GBP' rate='0.8'/>");
  }) as typeof fetch;
  __clearRateCache();
  const db = getDb();
  db.run("PRAGMA foreign_keys = OFF");
  for (const table of ["invoices", "quotes", "expenses", "recurring_invoices", "tt_time_entries"]) {
    db.run(`DELETE FROM ${table}`);
  }
  db.run("PRAGMA foreign_keys = ON");
  updateSettings({ currency: "EUR", base_currency: "EUR", exchange_rate_auto_fetch: "false" });
  customer = (
    await call("POST", "/customers", { name: `Harbor ${Math.random()}`, currency: "USD" })
  ).id;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Every way to a new document that gives no rate, and the rate it got. */
async function everyWay(source: string): Promise<Record<string, number>> {
  const rates: Record<string, number> = {};
  rates.api = (await invoice()).exchange_rate;
  rates.expense = (await expense()).exchange_rate;

  const recurring = await call("POST", "/recurring-invoices", {
    customer_id: customer,
    template_invoice_id: source,
    frequency: "monthly",
    next_run_date: DAY,
  });
  const generated = await call("POST", `/recurring-invoices/${recurring.id}/generate-now`);
  rates.recurring = await rateOf(generated.invoice_id);

  rates.duplicate = (await call("POST", `/invoices/${source}/duplicate`)).exchange_rate;

  const quote = () =>
    call("POST", "/quotes", {
      customer_id: customer,
      issue_date: DAY,
      currency: "USD",
      items: [{ ...item, unit_price: 100 }],
    });
  const converted = await call("POST", `/quotes/${(await quote()).id}/convert`);
  rates.quote = await rateOf(converted.invoice_id);
  // Three parts of 100 leave a cent, so the last one is saved a second time.
  const parts = await call(
    "POST",
    `/quotes/${(await quote()).id}/convert-invoices`,
    [33.33, 33.33, 33.34].map((value) => ({ value, unit: "percent", due_offset_days: 0 })),
  );
  for (const [i, part] of parts.invoices.entries()) {
    rates[`instalment ${i + 1}`] = await rateOf(part.id);
  }

  await call("PUT", "/plugins/time-tracker", { enabled: true });
  const project = await call("POST", "/plugins/time-tracker/projects", {
    name: "Survey",
    customer_id: customer,
    default_rate: 100,
  });
  await call("POST", "/plugins/time-tracker/entries", {
    project_id: project.id,
    started_at: `${DAY}T09:00:00Z`,
    duration_seconds: 3600,
  });
  const time = await call("POST", "/plugins/time-tracker/invoice", { customer_id: customer });
  rates.time = time.invoice.exchange_rate;

  const billable = await expense({ customer_id: customer, is_billable: 1 });
  rates.billed = await rateOf((await call("POST", `/expenses/${billable.id}/rebill`)).invoice_id);

  await call("POST", "/invoices/import", {
    csv: "Number,Customer,Date,Currency,Total\nOLD-1,Harbor,2026-09-01,USD,250\n",
    mapping: {
      "0": "invoice_number",
      "1": "customer_name",
      "2": "issue_date",
      "3": "currency",
      "4": "total",
    },
  });
  rates.csv = (
    getDb()
      .query("SELECT exchange_rate AS r FROM invoices WHERE invoice_number = 'OLD-1'")
      .get() as {
      r: number;
    }
  ).r;
  return rates;
}

const all = (rates: Record<string, number>, rate: number) =>
  Object.fromEntries(Object.keys(rates).map((way) => [way, rate]));

describe("without automatic rates", () => {
  test("every new document gets the rate that was used last, and nothing leaves", async () => {
    const source = await invoice({ exchange_rate: 0.9 });
    const rates = await everyWay(source.id);
    expect(rates).toEqual(all(rates, 0.9));
    expect(requests).toEqual([]);
  });

  test("the newest one counts, by its date, and 1 is no rate", async () => {
    await invoice({ exchange_rate: 0.7, issue_date: "2026-08-01" });
    await expense({ exchange_rate: 0.95, expense_date: "2026-09-15" });
    await invoice({ exchange_rate: 0.85, issue_date: "2026-09-01" });
    await invoice({ exchange_rate: 1, issue_date: "2026-09-30" });
    await invoice({ exchange_rate: 1.2, issue_date: "2026-09-30", currency: "GBP" });
    expect((await invoice()).exchange_rate).toBe(0.95);
    expect((await expense()).exchange_rate).toBe(0.95);
  });

  test("the rate of a trashed invoice is not taken", async () => {
    const wrong = await invoice({ exchange_rate: 90 });
    await call("DELETE", `/invoices/${wrong.id}`);
    expect((await invoice()).exchange_rate).toBe(1);
  });

  test("a currency nobody gave a rate for counts 1:1", async () => {
    expect((await invoice()).exchange_rate).toBe(1);
    expect(requests).toEqual([]);
  });

  test("the scheduler asks for no rates", async () => {
    await runScheduledTasks();
    expect(requests).toEqual([]);
  });

  test("dashboard and tax summary count the next recurring invoice at that rate", async () => {
    const template = await invoice({ exchange_rate: 0.9 });
    const recurring = await call("POST", "/recurring-invoices", {
      customer_id: customer,
      template_invoice_id: template.id,
      frequency: "monthly",
      next_run_date: DAY,
    });
    const { invoice_id } = await call("POST", `/recurring-invoices/${recurring.id}/generate-now`);
    await call("POST", `/invoices/${invoice_id}/mark-sent`);
    expect((await call("GET", "/reports/tax-summary")).totals.taxable_amount).toBe(900);
    await call("POST", `/invoices/${invoice_id}/mark-paid`);
    expect((await call("GET", "/dashboard/stats")).total_revenue).toBe(900);
  });
});

describe("with automatic rates", () => {
  beforeEach(() => updateSettings({ exchange_rate_auto_fetch: "true" }));

  test("every new document gets today's rate", async () => {
    await loadRates();
    const source = await invoice({ exchange_rate: 0.9 });
    const rates = await everyWay(source.id);
    expect(rates).toEqual(all(rates, 0.8));
    // Asked once, not once per document.
    expect(requests).toHaveLength(1);
  });

  test("offline, it is the last one known", async () => {
    online = false;
    await loadRates();
    const source = await invoice({ exchange_rate: 0.9 });
    const rates = await everyWay(source.id);
    expect(rates).toEqual(all(rates, 0.9));
  });

  test("the scheduler has the rates before it makes the recurring invoices", async () => {
    const template = await invoice({ exchange_rate: 0.9 });
    await call("POST", "/recurring-invoices", {
      customer_id: customer,
      template_invoice_id: template.id,
      frequency: "yearly",
      next_run_date: DAY,
    });
    await runScheduledTasks();
    const [made] = getDb()
      .query("SELECT exchange_rate FROM invoices WHERE id != ?")
      .all(template.id) as { exchange_rate: number }[];
    expect(made).toEqual({ exchange_rate: 0.8 });
  });

  test("a currency the bank does not publish falls back to the rate used last", async () => {
    await loadRates();
    await invoice({ exchange_rate: 0.03, currency: "UAH" });
    expect((await invoice({ currency: "UAH" })).exchange_rate).toBe(0.03);
  });
});

test("switching automatic rates on loads them, saving other settings does not", async () => {
  await call("PUT", "/settings", { exchange_rate_auto_fetch: "false", company_name: "Northlight" });
  expect(requests).toEqual([]);
  await call("PUT", "/settings", { exchange_rate_auto_fetch: "true" });
  expect(requests).toHaveLength(1);
  while ((await invoice()).exchange_rate !== 0.8) await Bun.sleep(5);
  __clearRateCache();
  await call("PUT", "/settings", { exchange_rate_auto_fetch: "true", company_name: "Northlight" });
  expect(requests).toHaveLength(1);
});

describe("a rate that is given", () => {
  test("is used as it is, also when it is 1", async () => {
    await invoice({ exchange_rate: 0.9 });
    expect((await invoice({ exchange_rate: 0.5 })).exchange_rate).toBe(0.5);
    expect((await invoice({ exchange_rate: 1 })).exchange_rate).toBe(1);
    expect((await expense({ exchange_rate: 1 })).exchange_rate).toBe(1);
  });

  test("is always 1 in the reporting currency", async () => {
    const own = await invoice({ exchange_rate: 0.9, currency: "EUR" });
    expect(own.exchange_rate).toBe(1);
    expect((await expense({ exchange_rate: 0.9, currency: "EUR" })).exchange_rate).toBe(1);
    const saved = await call("PUT", `/invoices/${own.id}`, {
      customer_id: customer,
      issue_date: DAY,
      currency: "EUR",
      exchange_rate: 0.9,
      items: [item],
    });
    expect(saved.exchange_rate).toBe(1);
  });
});

describe("saving without a rate", () => {
  const save = (id: string, fields: object) =>
    call("PUT", `/invoices/${id}`, {
      customer_id: customer,
      issue_date: DAY,
      items: [item],
      ...fields,
    });

  test("keeps the invoice's own while the currency stays", async () => {
    const draft = await invoice({ exchange_rate: 0.9 });
    await invoice({ exchange_rate: 0.7, issue_date: "2026-10-02" });
    expect((await save(draft.id, { currency: "USD" })).exchange_rate).toBe(0.9);
    expect((await save(draft.id, { currency: "USD", exchange_rate: 0.6 })).exchange_rate).toBe(0.6);
  });

  test("takes the new currency's when it changes", async () => {
    await invoice({ exchange_rate: 1.2, currency: "GBP" });
    const draft = await invoice({ exchange_rate: 0.9 });
    expect((await save(draft.id, { currency: "GBP" })).exchange_rate).toBe(1.2);
    expect((await save(draft.id, { currency: "EUR" })).exchange_rate).toBe(1);
    // Back in dollars: this draft held the only rate for them.
    expect((await save(draft.id, { currency: "USD" })).exchange_rate).toBe(1);
  });

  test("does the same for an expense", async () => {
    const { id } = await expense({ exchange_rate: 0.9 });
    await expense({ exchange_rate: 1.2, currency: "GBP" });
    const put = (fields: object) =>
      call("PUT", `/expenses/${id}`, { expense_date: DAY, amount: 60, ...fields });
    expect((await put({ currency: "USD" })).exchange_rate).toBe(0.9);
    expect((await put({ currency: "GBP" })).exchange_rate).toBe(1.2);
  });
});

describe("GET /exchange-rate/suggested, for the forms", () => {
  const suggested = (from: string) => call("GET", `/exchange-rate/suggested?from=${from}`);

  test("is the rate used last, null when there is none, 1 in the reporting currency", async () => {
    await invoice({ exchange_rate: 0.9 });
    expect(await suggested("USD")).toEqual({ from: "USD", to: "EUR", rate: 0.9 });
    expect(await suggested("GBP")).toEqual({ from: "GBP", to: "EUR", rate: null });
    expect(await suggested("eur")).toEqual({ from: "EUR", to: "EUR", rate: 1 });
    expect(requests).toEqual([]);
  });

  test("is today's rate with automatic rates, and the last one offline", async () => {
    updateSettings({ exchange_rate_auto_fetch: "true" });
    await invoice({ exchange_rate: 0.9 });
    expect((await suggested("USD")).rate).toBe(0.8);
    __clearRateCache();
    online = false;
    expect((await suggested("USD")).rate).toBe(0.9);
  });
});
