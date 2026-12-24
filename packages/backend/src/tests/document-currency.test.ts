/**
 * The currency of a document that comes without one. It used to be USD,
 * whatever the workspace bills in.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { runPluginMigrations } from "../plugins/runner";
import { createToken } from "../services/api-token.service";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-document-currency.db";
const DAY = "2026-10-01";
let app: Hono;
let token: string;
/** Pays in pounds. */
let british: string;
/** Has no currency of their own. */
let plain: string;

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

const document = (customer_id: string, fields: object = {}) => ({
  customer_id,
  issue_date: DAY,
  items: [{ description: "Work", quantity: 1, unit_price: 1000 }],
  ...fields,
});
const expense = (fields: object = {}) => ({ expense_date: DAY, amount: 50, ...fields });
const stored = (table: string, column: string) =>
  Object.fromEntries(getDb().query(`SELECT ${column}, currency FROM ${table}`).values());

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "document-currency-pass";
  process.env.JWT_SECRET = "document-currency-secret-at-least-32-chars";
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
    body: JSON.stringify({ username: "admin", password: "document-currency-pass" }),
  });
  token = ((await login.json()) as { data: { token: string } }).data.token;
});

afterAll(() => {
  closeDatabase();
  removeDb();
});

beforeEach(async () => {
  const db = getDb();
  db.run("PRAGMA foreign_keys = OFF");
  for (const table of ["invoices", "quotes", "expenses", "tt_time_entries", "customers"]) {
    db.run(`DELETE FROM ${table}`);
  }
  db.run("PRAGMA foreign_keys = ON");
  updateSettings({ currency: "EUR", base_currency: "EUR" });
  british = (await call("POST", "/customers", { name: "Harbor & Pine", currency: "GBP" })).id;
  plain = (await call("POST", "/customers", { name: "Atelier Nord" })).id;
});

describe("a new document without a currency", () => {
  test.each(["/invoices", "/quotes"])("%s: the customer's, else the workspace's", async (path) => {
    expect((await call("POST", path, document(british))).currency).toBe("GBP");
    expect((await call("POST", path, document(plain))).currency).toBe("EUR");
    expect((await call("POST", path, document(british, { currency: "CHF" }))).currency).toBe("CHF");
  });

  test("an expense: the workspace's, also when it is for a customer", async () => {
    expect((await call("POST", "/expenses", expense())).currency).toBe("EUR");
    expect((await call("POST", "/expenses", expense({ customer_id: british }))).currency).toBe(
      "EUR",
    );
    expect((await call("POST", "/expenses", expense({ currency: "CHF" }))).currency).toBe("CHF");
  });

  test("is USD only when the workspace has none either", async () => {
    getDb().run("DELETE FROM settings WHERE key IN ('currency', 'base_currency')");
    expect((await call("POST", "/invoices", document(plain))).currency).toBe("USD");
    expect((await call("POST", "/quotes", document(plain))).currency).toBe("USD");
    expect((await call("POST", "/expenses", expense())).currency).toBe("USD");
  });

  test("counts at the rate of the currency it got", async () => {
    await call("POST", "/invoices", document(british, { currency: "GBP", exchange_rate: 1.2 }));
    await call("POST", "/invoices", document(british, { currency: "USD", exchange_rate: 0.9 }));
    expect((await call("POST", "/invoices", document(british))).exchange_rate).toBe(1.2);
    expect((await call("POST", "/invoices", document(plain))).exchange_rate).toBe(1);
    expect((await call("POST", "/expenses", expense())).exchange_rate).toBe(1);
  });

  test("from an AI assistant, through MCP", async () => {
    const admin = getDb().query("SELECT id FROM users").get() as { id: string };
    const res = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${createToken(admin.id, "mcp", []).token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "create_invoice", arguments: document(plain) },
      }),
    });
    expect(res.status).toBe(200);
    expect(Object.values(stored("invoices", "id"))).toEqual(["EUR"]);
  });

  test("from tracked time", async () => {
    await call("PUT", "/plugins/time-tracker", { enabled: true });
    for (const customer_id of [british, plain]) {
      const project = await call("POST", "/plugins/time-tracker/projects", {
        name: "Site",
        customer_id,
        default_rate: 100,
      });
      await call("POST", "/plugins/time-tracker/entries", {
        project_id: project.id,
        started_at: `${DAY}T09:00:00Z`,
        duration_seconds: 3600,
      });
      await call("POST", "/plugins/time-tracker/invoice", { customer_id });
    }
    expect(stored("invoices", "customer_id")).toEqual({ [british]: "GBP", [plain]: "EUR" });
  });
});

describe("a CSV file without currencies", () => {
  const mapping = (fields: string[]) => Object.fromEntries(fields.map((f, i) => [String(i), f]));

  test("invoices: the customer's, else the workspace's", async () => {
    const fields = ["invoice_number", "customer_name", "issue_date", "currency", "total"];
    const rows = [
      "A-1,Harbor & Pine,2026-10-01,,100",
      "A-2,Atelier Nord,2026-10-01,,100",
      "A-3,Somebody New,2026-10-01,,100",
      "A-4,Atelier Nord,2026-10-01,CHF,100",
    ];
    const csv = [fields.join(","), ...rows].join("\n");
    await call("POST", "/invoices/import", { csv, mapping: mapping(fields), dry_run: false });
    expect(stored("invoices", "invoice_number")).toEqual({
      "A-1": "GBP",
      "A-2": "EUR",
      "A-3": "EUR",
      "A-4": "CHF",
    });
  });

  test("expenses: the workspace's", async () => {
    const fields = ["vendor", "expense_date", "amount"];
    const csv = `${fields.join(",")}\nTrain,${DAY},40`;
    await call("POST", "/expenses/import", { csv, mapping: mapping(fields), dry_run: false });
    expect(stored("expenses", "vendor")).toEqual({ Train: "EUR" });
  });
});

describe("saving without a currency keeps the stored one", () => {
  test.each(["/invoices", "/quotes"])("%s", async (path) => {
    const made = await call("POST", path, document(plain, { currency: "CHF" }));
    const save = (fields: object) => call("PUT", `${path}/${made.id}`, document(plain, fields));
    expect((await save({})).currency).toBe("CHF");
    // Another customer doesn't change it either: the amounts are in it.
    expect((await save({ customer_id: british })).currency).toBe("CHF");
    expect((await save({ currency: "GBP" })).currency).toBe("GBP");
  });

  test("an expense", async () => {
    const { id } = await call("POST", "/expenses", expense({ currency: "CHF" }));
    expect((await call("PUT", `/expenses/${id}`, expense())).currency).toBe("CHF");
    expect((await call("PUT", `/expenses/${id}`, expense({ currency: "GBP" }))).currency).toBe(
      "GBP",
    );
  });

  test("and the rate that goes with it", async () => {
    const made = await call(
      "POST",
      "/invoices",
      document(plain, { currency: "CHF", exchange_rate: 1.05 }),
    );
    expect((await call("PUT", `/invoices/${made.id}`, document(plain))).exchange_rate).toBe(1.05);
    const { id } = await call(
      "POST",
      "/expenses",
      expense({ currency: "CHF", exchange_rate: 1.1 }),
    );
    expect((await call("PUT", `/expenses/${id}`, expense())).exchange_rate).toBe(1.1);
  });
});

describe("a currency that doesn't exist", () => {
  const settings = () => call("GET", "/settings");
  const records: [string, () => Promise<{ id: string }>, () => object][] = [
    ["invoices", () => call("POST", "/invoices", document(plain)), () => document(plain)],
    ["quotes", () => call("POST", "/quotes", document(plain)), () => document(plain)],
    ["expenses", () => call("POST", "/expenses", expense()), () => expense()],
    ["customers", () => call("POST", "/customers", { name: "New" }), () => ({ name: "New" })],
  ];

  test.each(
    records,
  )("is refused for %s, but one that has it can be saved", async (table, create, body) => {
    const refused = `"code":"UNKNOWN_CURRENCY"`;
    await expect(call("POST", `/${table}`, { ...body(), currency: "EU" })).rejects.toThrow(refused);
    const { id } = await create();
    const save = (currency?: string) => call("PUT", `/${table}/${id}`, { ...body(), currency });
    await expect(save("QQQ")).rejects.toThrow(refused);
    expect((await save("chf")).currency).toBe("CHF");

    getDb().run(`UPDATE ${table} SET currency = 'EU' WHERE id = ?`, [id]);
    expect((await save("EU")).currency).toBe("EU");
    await expect(save("QQQ")).rejects.toThrow(refused);
    expect((await save("GBP")).currency).toBe("GBP");
  });

  test("is refused in Settings, unless it was there", async () => {
    const before = (await settings()).currency;
    await expect(call("PUT", "/settings", { currency: "EU" })).rejects.toThrow("Unknown currency");
    expect((await settings()).currency).toBe(before);
    getDb().run("UPDATE settings SET value = 'EU' WHERE key = 'currency'");
    await call("PUT", "/settings", { currency: "EU", company_name: "Old one" });
    expect((await settings()).company_name).toBe("Old one");
    getDb().run("UPDATE settings SET value = ? WHERE key = 'currency'", [before]);
  });
});
