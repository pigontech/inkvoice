// The dates of invoices, quotes, expenses and payments: a day that exists,
// written as YYYY-MM-DD. A time after it is accepted and dropped.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { runPluginMigrations } from "../plugins/runner";
import { createCustomer } from "../services/customer.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-api-dates.db";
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

async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  // biome-ignore lint/suspicious/noExplicitAny: test payloads
  return { status: res.status, data: ((await res.json()) as any).data };
}

const items = [{ description: "Work", quantity: 1, unit_price: 100 }];
const invoiceBody = (fields: object) => ({
  customer_id: customer,
  issue_date: "2026-12-01",
  items,
  ...fields,
});
const quoteBody = invoiceBody;
const expenseBody = (fields: object) => ({ expense_date: "2026-12-01", amount: 50, ...fields });

const count = (table: string) =>
  (getDb().query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

async function openInvoice(): Promise<string> {
  const { data } = await call("POST", "/invoices", invoiceBody({}));
  await call("POST", `/invoices/${data.id}/mark-sent`);
  return data.id;
}

const BAD = [
  "2026-02-30",
  "2027-02-29",
  "tomorrow",
  "26.12.2026",
  "2026-1-5",
  "2026-12-26T25:00:00Z",
  "2026-02-30T10:00:00Z",
  "2026-12-26 10:00",
];
const TIMED = [
  "2026-12-26T10:00:00Z",
  "2026-12-26T23:30:00.123-05:00",
  "2026-12-26T10:00:00",
  "2026-12-26T10:00",
];

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "api-dates-pass";
  process.env.JWT_SECRET = "api-dates-secret-at-least-32-characters";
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
    body: JSON.stringify({ username: "admin", password: "api-dates-pass" }),
  });
  token = ((await login.json()) as { data: { token: string } }).data.token;
  customer = createCustomer({ name: "Globex" }).id;
});

afterAll(() => {
  closeDatabase();
  removeDb();
});

const documents = [
  { path: "/invoices", table: "invoices", body: invoiceBody, date: "issue_date" },
  { path: "/invoices", table: "invoices", body: invoiceBody, date: "due_date", optional: true },
  { path: "/quotes", table: "quotes", body: quoteBody, date: "issue_date" },
  { path: "/quotes", table: "quotes", body: quoteBody, date: "valid_until", optional: true },
  { path: "/expenses", table: "expenses", body: expenseBody, date: "expense_date" },
];

for (const { path, table, body, date, optional } of documents) {
  describe(`${date} of ${path}`, () => {
    test("a date that doesn't exist or isn't YYYY-MM-DD is refused", async () => {
      const made = await call("POST", path, body({ [date]: "2026-12-24" }));
      const before = count(table);
      for (const value of BAD) {
        expect((await call("POST", path, body({ [date]: value }))).status).toBe(400);
        const change = await call("PUT", `${path}/${made.data.id}`, body({ [date]: value }));
        expect(change.status).toBe(400);
      }
      expect(count(table)).toBe(before);
      expect((await call("GET", `${path}/${made.data.id}`)).data[date]).toBe("2026-12-24");
    });

    test("a time is accepted and only the day is saved", async () => {
      for (const value of TIMED) {
        const made = await call("POST", path, body({ [date]: value }));
        expect(made.status).toBe(201);
        expect(made.data[date]).toBe("2026-12-26");
        const change = await call("PUT", `${path}/${made.data.id}`, body({ [date]: value }));
        expect(change.data[date]).toBe("2026-12-26");
      }
    });

    if (optional) {
      test("empty, null or left out means none", async () => {
        for (const fields of [{ [date]: "" }, { [date]: null }, {}]) {
          const made = await call("POST", path, body(fields));
          expect(made.status).toBe(201);
          expect(made.data[date]).toBeNull();
          await call("PUT", `${path}/${made.data.id}`, body({ [date]: "2026-12-31" }));
          const change = await call("PUT", `${path}/${made.data.id}`, body(fields));
          expect(change.status).toBe(200);
          expect(change.data[date]).toBeNull();
        }
      });
    } else {
      test("empty, null or left out is refused", async () => {
        for (const value of ["", null, undefined]) {
          expect((await call("POST", path, body({ [date]: value }))).status).toBe(400);
        }
      });
    }
  });
}

describe("payment_date", () => {
  const single = (id: string, payment_date: string) =>
    call("POST", `/invoices/${id}/payments`, { amount: 10, payment_date });
  const several = (id: string, payment_date: string) =>
    call("POST", "/invoices/group-payments", {
      payment_date,
      allocations: [{ invoice_id: id, amount: 10 }],
    });

  for (const [name, pay] of [
    ["for one invoice", single],
    ["for several", several],
  ] as const) {
    test(`${name}: only a real day is saved, without its time`, async () => {
      const id = await openInvoice();
      const before = count("payments");
      for (const value of ["", ...BAD]) {
        expect((await pay(id, value)).status).toBe(400);
      }
      expect(count("payments")).toBe(before);
      for (const value of ["2026-12-26", ...TIMED]) {
        expect((await pay(id, value)).status).toBe(201);
      }
      const { data } = await call("GET", `/invoices/${id}/payments`);
      expect(data.map((p: { payment_date: string }) => p.payment_date)).toEqual(
        Array(TIMED.length + 1).fill("2026-12-26"),
      );
    });
  }
});

describe("issue_date of an invoice from unbilled time", () => {
  const TRACKER = "/plugins/time-tracker";
  const bill = (fields: object) =>
    call("POST", `${TRACKER}/invoice`, { customer_id: customer, ...fields });
  const track = async () => {
    const { data } = await call("POST", `${TRACKER}/projects`, {
      name: "Website",
      customer_id: customer,
      hourly_rate: 100,
    });
    const entry = await call("POST", `${TRACKER}/entries`, {
      project_id: data.id,
      started_at: "2026-12-01",
      duration_seconds: 3600,
    });
    expect(entry.status).toBe(201);
  };

  test("only a real day is saved, without its time", async () => {
    await track();
    const before = count("invoices");
    for (const value of ["", null, ...BAD]) {
      expect((await bill({ issue_date: value })).status).toBe(400);
    }
    expect(count("invoices")).toBe(before);
    for (const value of ["2026-12-26", ...TIMED]) {
      const made = await bill({ issue_date: value });
      expect(made.status).toBe(201);
      expect(made.data.invoice.issue_date).toBe("2026-12-26");
      await track();
    }
  });

  test("left out means today", async () => {
    await track();
    const made = await bill({});
    expect(made.status).toBe(201);
    expect(made.data.invoice.issue_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
