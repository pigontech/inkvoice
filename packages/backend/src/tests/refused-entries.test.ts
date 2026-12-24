import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createInvoice, getInvoice, markSent } from "../services/invoice.service";
import { listPayments } from "../services/payment.service";
import { todayIso } from "../utils/date";
import { resetEnvCache } from "../utils/env";
import { logger } from "../utils/logger";

// What the database refuses because of another entry is answered with a reason,
// not with "Internal server error".

const TEST_DB = "./data/test-refused-entries.db";
const app = createApp();
let token = "";

const call = (method: string, path: string, body?: unknown) =>
  app.request(`/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const refusal = async (method: string, path: string, body?: unknown) => {
  const res = await call(method, path, body);
  return { status: res.status, ...((await res.json()) as object) };
};

const invoice = () => {
  const { id } = createInvoice({
    customer_id: "c1",
    issue_date: todayIso(),
    items: [{ description: "Work", quantity: 1, unit_price: 100 }],
  });
  markSent(id);
  return getInvoice(id)!;
};

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "refusedentriespass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  getDb().run("INSERT INTO customers (id, name) VALUES ('c1', 'Acme')");
  const login = await call("POST", "/auth/login", {
    username: "admin",
    password: "refusedentriespass",
  });
  token = ((await login.json()) as { data: { token: string } }).data.token;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-shm", "-wal"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

test("a second payment with the same reference says what to do", async () => {
  const { id } = invoice();
  const payment = { amount: 40, payment_date: todayIso(), reference: "wire" };
  expect((await call("POST", `/invoices/${id}/payments`, payment)).status).toBe(201);
  const second = await refusal("POST", `/invoices/${id}/payments`, payment);
  expect(second).toMatchObject({ status: 409, code: "PAYMENT_REFERENCE_TAKEN" });
  expect(listPayments(id)).toHaveLength(1);

  // Another reference, and none at all as often as there are payments.
  for (const reference of ["wire 2", "", "", undefined]) {
    const res = await call("POST", `/invoices/${id}/payments`, {
      ...payment,
      amount: 10,
      reference,
    });
    expect(res.status).toBe(201);
  }
});

test("a payment for several invoices names the one with the reference, and books nothing", async () => {
  const [a, b] = [invoice(), invoice()];
  const payment = { payment_date: todayIso(), reference: "check 7" };
  await call("POST", `/invoices/${b.id}/payments`, { ...payment, amount: 10 });
  const res = await refusal("POST", "/invoices/group-payments", {
    ...payment,
    allocations: [
      { invoice_id: a.id, amount: 100 },
      { invoice_id: b.id, amount: 90 },
    ],
  });
  expect(res).toMatchObject({
    status: 409,
    code: "PAYMENT_REFERENCE_TAKEN",
    data: { invoice_number: b.invoice_number },
    error: expect.stringContaining(`${b.invoice_number}: This invoice already has a payment`),
  });
  expect(listPayments(a.id)).toHaveLength(0);
  expect(listPayments(b.id)).toHaveLength(1);
});

test("a username can be taken, and then nothing of the change is saved", async () => {
  const user = { username: "ada", password: "a-long-password-1" };
  const made = (await (await call("POST", "/users", user)).json()) as { data: { id: string } };
  expect(await refusal("POST", "/users", user)).toMatchObject({
    status: 409,
    code: "USERNAME_TAKEN",
  });

  const hash = () =>
    getDb().query("SELECT password_hash FROM users WHERE id = ?").get(made.data.id);
  const before = hash();
  const change = { username: "admin", password: "another-long-password" };
  expect(await refusal("PUT", `/users/${made.data.id}`, change)).toMatchObject({
    status: 409,
    code: "USERNAME_TAKEN",
  });
  expect(hash()).toEqual(before);
  // The form sends the name back unchanged.
  expect((await call("PUT", `/users/${made.data.id}`, { username: "ada" })).status).toBe(200);
});

test("a unit and a category exist once, when they are added and when they are renamed", async () => {
  for (const [path, code] of [
    ["/products/units", "UNIT_EXISTS"],
    ["/products/categories", "CATEGORY_EXISTS"],
  ] as const) {
    await call("POST", path, { name: "Pallet" });
    expect(await refusal("POST", path, { name: "Pallet" })).toMatchObject({ status: 409, code });
    const other = (await (await call("POST", path, { name: "Crate" })).json()) as {
      data: { id: string };
    };
    const rename = await refusal("PUT", `${path}/${other.data.id}`, { name: "Pallet" });
    expect(rename).toMatchObject({ status: 409, code });
  }
});

test("a product on a quote is archived like one on an invoice", async () => {
  getDb().run("INSERT INTO products (id, name, unit_price) VALUES ('p1', 'Desk', 10)");
  const quote = await call("POST", "/quotes", {
    customer_id: "c1",
    issue_date: todayIso(),
    items: [{ product_id: "p1", description: "Desk", quantity: 1, unit_price: 10 }],
  });
  expect(quote.status).toBe(201);
  expect((await call("DELETE", "/products/p1")).status).toBe(200);
  expect(getDb().query("SELECT is_active FROM products WHERE id = 'p1'").get()).toEqual({
    is_active: 0,
  });
});

test("what the database refuses is a 409 with a reason, and is still logged", async () => {
  const error = spyOn(logger, "error").mockImplementation(() => {});
  try {
    // A tax rate that somebody deleted while the form was open.
    const gone = await refusal("POST", "/invoices", {
      customer_id: "c1",
      issue_date: todayIso(),
      items: [
        { description: "Work", quantity: 1, unit_price: 100, tax_id: "deleted", tax_rate: 20 },
      ],
    });
    expect(gone).toMatchObject({ status: 409, code: "ENTRY_GONE" });

    // A template that an invoice is printed with.
    getDb().run("INSERT INTO templates (id, name, html_content) VALUES ('t1', 'Mine', '<p></p>')");
    getDb().run("UPDATE invoices SET template_id = 't1' WHERE id = ?", [invoice().id]);
    expect(await refusal("DELETE", "/templates/t1")).toMatchObject({
      status: 409,
      code: "STILL_USED",
    });
    expect(error).toHaveBeenCalledTimes(2);

    // A body that is no JSON is the sender's mistake, not an error of the server.
    const res = await app.request("/api/v1/customers", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: "{ name:",
    });
    expect(res.status).toBe(400);
    expect(error).toHaveBeenCalledTimes(2);
  } finally {
    error.mockRestore();
  }
});
