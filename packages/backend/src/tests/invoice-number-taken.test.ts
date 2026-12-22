// A number another invoice has is refused with the field it is about.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-invoice-number-taken.db";
let app: Hono;
let token: string;
let customerId: string;

function removeDb() {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
}

async function create(invoice_number?: string) {
  const res = await app.request("/api/v1/invoices", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      customer_id: customerId,
      issue_date: "2026-10-01",
      invoice_number,
      items: [{ description: "Work", quantity: 1, unit_price: 100 }],
    }),
  });
  // biome-ignore lint/suspicious/noExplicitAny: test payloads
  return { status: res.status, body: (await res.json()) as any };
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "number-taken-pass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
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
    body: JSON.stringify({ username: "admin", password: "number-taken-pass" }),
  });
  token = ((await login.json()) as { data: { token: string } }).data.token;
  customerId = createCustomer({ name: "Harbor" }).id;
});

afterAll(() => {
  closeDatabase();
  removeDb();
});

test("a used invoice number is refused, also one in the trash", async () => {
  const first = await create("A-1");
  expect([first.status, first.body.data.invoice_number]).toEqual([201, "A-1"]);
  const refused = {
    status: 409,
    body: {
      success: false,
      error: "Invoice number already in use",
      code: "CONFLICT",
      errors: { invoice_number: ["Invoice number already in use"] },
    },
  };
  expect(await create("A-1")).toEqual(refused);
  expect(await create(" A-1 ")).toEqual(refused);
  getDb().run("UPDATE invoices SET deleted_at = datetime('now')");
  expect(await create("A-1")).toEqual(refused);
  expect(getDb().query("SELECT COUNT(*) AS n FROM invoices").get()).toEqual({ n: 1 });
});

test("a blank number is no number, so the draft gets a placeholder", async () => {
  const [one, two] = [await create("  "), await create("")];
  expect([one.status, two.status]).toEqual([201, 201]);
  expect(one.body.data.invoice_number.trim()).not.toBe("");
});
