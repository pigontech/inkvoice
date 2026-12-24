// A customer that something still needs can't be deleted, and the answer names
// what it is, so that the app can say it in its own language.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { createInvoice, deleteInvoice } from "../services/invoice.service";
import { createQuote } from "../services/quote.service";
import { createRecurring } from "../services/recurring.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-customer-delete.db";
let app: Hono;
let token: string;

async function authed(path: string, opts: RequestInit = {}) {
  const headers: Record<string, string> = {
    ...((opts.headers as Record<string, string>) || {}),
    Authorization: `Bearer ${token}`,
  };
  if (opts.method && opts.method !== "GET") headers["Content-Type"] = "application/json";
  return app.request(new Request(`http://localhost${path}`, { ...opts, headers }));
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }

  initDatabase();
  runMigrations();
  await seed();
  app = createApp();

  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "testpass123" }),
  });
  token = ((await res.json()) as any).data.token;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

test("the answer names what still needs the customer", async () => {
  const items = [{ description: "Work", quantity: 1, unit_price: 10 }];
  const document = (customer_id: string) => ({ customer_id, issue_date: "2026-12-01", items });
  const template = createInvoice(document(createCustomer({ name: "Template" }).id)).id;
  const cases = {
    invoices: (id: string) => createInvoice(document(id)),
    trash: (id: string) => deleteInvoice(createInvoice(document(id)).id),
    quotes: (id: string) => createQuote(document(id)),
    recurring: (id: string) =>
      createRecurring({
        customer_id: id,
        template_invoice_id: template,
        frequency: "monthly",
        next_run_date: "2099-01-01",
      }),
  };
  for (const [by, use] of Object.entries(cases)) {
    const { id } = createCustomer({ name: by });
    use(id);
    const one = await authed(`/api/v1/customers/${id}`, { method: "DELETE" });
    expect(one.status).toBe(409);
    expect(await one.json()).toMatchObject({ code: "CUSTOMER_IN_USE", data: { by } });
    const batch = await authed("/api/v1/customers/batch", {
      method: "POST",
      body: JSON.stringify({ ids: [id], action: "delete" }),
    });
    expect(((await batch.json()) as any).data).toMatchObject({
      succeeded: 0,
      errors: [{ id, code: "CUSTOMER_IN_USE", data: { by } }],
    });
  }
  const { id } = createCustomer({ name: "Nobody needs me" });
  expect((await authed(`/api/v1/customers/${id}`, { method: "DELETE" })).status).toBe(200);
});
