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

/** A record without what every save sets anew: when it was, and the ids of an invoice's lines. */
// biome-ignore lint/suspicious/noExplicitAny: test payloads
function lasting({ updated_at, items, ...record }: any) {
  // biome-ignore lint/suspicious/noExplicitAny: test payloads
  return { ...record, items: items?.map(({ id, created_at, ...line }: any) => line) };
}

/** Reads a record, sends it back unchanged and reads it again. */
async function roundTrip(path: string) {
  const before = (await call("GET", path)).data;
  const put = await call("PUT", path, before);
  expect([put.status, put.error]).toEqual([200, undefined]);
  const after = (await call("GET", path)).data;
  expect(lasting(after)).toEqual(lasting(before));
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

  describe.each(["/invoices", "/quotes"])("%s", (path) => {
    let customer_id: string;
    const work = { description: "Work", quantity: 1, unit_price: 100 };
    const create = async (body: object) => {
      const { status, data } = await call("POST", path, {
        customer_id,
        issue_date: "2026-10-01",
        ...body,
      });
      expect(status).toBe(201);
      return data;
    };
    const taxId = async (body: object) => (await call("POST", "/tax-definitions", body)).data.id;

    beforeAll(async () => {
      const customer = {
        name: "Harbor",
        email: "a@harbor.example",
        extra_emails: "b@harbor.example",
      };
      customer_id = (await call("POST", "/customers", customer)).data.id;
    });

    test("one with only a line", async () => {
      const data = await create({ items: [work] });
      expect(data.prices_include_tax).toBe(0);
      await roundTrip(`${path}/${data.id}`);
    });

    test("one with everything", async () => {
      const gst = await taxId({ name: "GST", rate: 5 });
      const qst = await taxId({ name: "QST", rate: 9.975 });
      const both = await taxId({ name: "GST + QST", component_ids: [gst, qst] });
      const data = await create({
        due_date: "2026-10-31",
        valid_until: "2026-10-31",
        service_period_start: "2026-09-01",
        service_period_end: "2026-09-30",
        currency: "CAD",
        exchange_rate: 0.72,
        locale: "fr",
        notes: "Merci",
        payment_terms: "30 jours",
        discount_type: "percentage",
        discount_value: 7.5,
        cash_discount_type: "percentage",
        cash_discount_value: 2,
        cash_discount_days: 10,
        email_to: "b@harbor.example",
        tags: ["retail"],
        items: [
          { ...work, quantity: 3, unit_price: 26.99, unit: "hour", tax_id: both },
          { ...work, tax_id: gst, sort_order: 1 },
        ],
      });
      expect(data.items[0].taxes).toHaveLength(2);
      await roundTrip(`${path}/${data.id}`);
    });

    test("one with prices that include tax keeps its amounts", async () => {
      const vat = await taxId({ name: "VAT 19", rate: 19 });
      const gst = await taxId({ name: "GST 5", rate: 5 });
      const pst = await taxId({ name: "PST 7", rate: 7 });
      const both = await taxId({ name: "GST + PST", component_ids: [gst, pst] });
      const data = await create({
        prices_include_tax: true,
        discount_type: "amount",
        discount_value: 10,
        items: [
          { ...work, quantity: 7, unit_price: 9.99, tax_id: vat },
          { ...work, quantity: 1.5, unit_price: 1234.57, tax_id: both, sort_order: 1 },
          { ...work, unit_price: 0.35, sort_order: 2 },
        ],
      });
      expect(data.prices_include_tax).toBe(1);
      expect(data.items[0].unit_price).toBe(8.394958);
      await roundTrip(`${path}/${data.id}`);

      // A new price in a body read with GET is a net one, as the others in it.
      const read = (await call("GET", `${path}/${data.id}`)).data;
      read.items = [{ ...read.items[0], quantity: 1, unit_price: 100 }];
      read.discount_value = 0;
      const { data: changed } = await call("PUT", `${path}/${data.id}`, read);
      expect(changed).toMatchObject({ subtotal: 100, tax_total: 19, total: 119 });
      // What was entered with tax is sent with true.
      const { data: gross } = await call("PUT", `${path}/${data.id}`, {
        ...read,
        prices_include_tax: true,
      });
      expect(gross).toMatchObject({ subtotal: 84.03, tax_total: 15.97, total: 100 });
    });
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
