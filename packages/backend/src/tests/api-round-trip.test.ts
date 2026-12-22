// What GET returns can go back in a PUT: an empty field is null there, and null
// means the same as an empty string.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-api-round-trip.db";
let app: Hono;
let token: string;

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
  return { status: res.status, ...((await res.json()) as any) };
}

/** Reads a record, sends it back unchanged and reads it again. */
async function roundTrip(path: string) {
  const before = (await call("GET", path)).data;
  const put = await call("PUT", path, before);
  expect([put.status, put.error]).toEqual([200, undefined]);
  const after = (await call("GET", path)).data;
  expect({ ...after, updated_at: "" }).toEqual({ ...before, updated_at: "" });
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "api-round-trip-pass";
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
    body: JSON.stringify({ username: "admin", password: "api-round-trip-pass" }),
  });
  token = ((await login.json()) as { data: { token: string } }).data.token;
});

afterAll(() => {
  closeDatabase();
  removeDb();
});

describe("GET, then PUT", () => {
  test("a customer with only a name, and one with everything", async () => {
    const { data: bare } = await call("POST", "/customers", { name: "Harbor" });
    expect(bare.phone).toBeNull();
    await roundTrip(`/customers/${bare.id}`);
    const { data: full } = await call("POST", "/customers", {
      name: "Atelier Nord",
      contact_person: "Rick de Graaff",
      email: "rick@nord.example",
      extra_emails: "books@nord.example",
      phone: "+49 30 1234",
      einvoice_format: "xrechnung",
      statement_auto: false,
      tags: ["retail"],
    });
    await roundTrip(`/customers/${full.id}`);
  });

  test("a product with only a name and a price", async () => {
    const { data } = await call("POST", "/products", { name: "Studio hire", unit_price: 450 });
    expect(data.description).toBeNull();
    await roundTrip(`/products/${data.id}`);
  });

  test("an expense with only a date and an amount", async () => {
    const { data } = await call("POST", "/expenses", { expense_date: "2026-10-01", amount: 12.5 });
    expect(data.vendor).toBeNull();
    await roundTrip(`/expenses/${data.id}`);
  });

  test("a recurring invoice", async () => {
    const { data: customer } = await call("POST", "/customers", { name: "Harbor" });
    const { data: invoice } = await call("POST", "/invoices", {
      customer_id: customer.id,
      issue_date: "2026-10-01",
      items: [{ description: "Work", quantity: 1, unit_price: 100 }],
    });
    const { data } = await call("POST", "/recurring-invoices", {
      customer_id: customer.id,
      template_invoice_id: invoice.id,
      frequency: "monthly",
      next_run_date: "2027-01-01",
      auto_send: true,
    });
    expect(data.auto_send).toBe(1);
    await roundTrip(`/recurring-invoices/${data.id}`);
  });
});

test("null clears a customer's field, as an empty string does", async () => {
  const customer = { name: "Harbor", contact_person: "Ada", phone: "1", city: "Bonn" };
  const { data } = await call("POST", "/customers", customer);
  const put = await call("PUT", `/customers/${data.id}`, {
    ...customer,
    contact_person: null,
    phone: null,
    city: "",
  });
  expect(put.data).toMatchObject({ contact_person: null, phone: null, city: null });
  expect((await call("PUT", `/customers/${data.id}`, { name: null })).status).toBe(400);
  expect((await call("POST", "/customers", { ...customer, phone: null })).status).toBe(201);
});
