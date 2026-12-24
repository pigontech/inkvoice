import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import { unlinkSync } from "node:fs";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import {
  createCreditNote,
  createInvoice,
  finaliseForSending,
  getInvoice,
  markSent,
} from "../services/invoice.service";
import {
  deletePayment,
  listPayableInvoices,
  listPayments,
  listPaymentsWithGroup,
  recordGroupPayment,
  recordPayment,
} from "../services/payment.service";
import { resetEnvCache } from "../utils/env";

// One payment (a check, a transfer) that covers several invoices of one customer.

const TEST_DB = "./data/test-group-payments.db";
let adminToken = "";
let customerId: string;
let otherCustomerId: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "grouppaymentstestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  const login = await createApp().request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "grouppaymentstestpass" }),
  });
  adminToken = ((await login.json()) as { data: { token: string } }).data.token;
  customerId = crypto.randomBytes(16).toString("hex");
  otherCustomerId = crypto.randomBytes(16).toString("hex");
  const db = getDb();
  db.run("INSERT INTO customers (id, name) VALUES (?, ?)", [customerId, "Check Writer"]);
  db.run("INSERT INTO customers (id, name) VALUES (?, ?)", [otherCustomerId, "Someone Else"]);
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

function sentInvoice(owner: string, amount: number, currency = "USD"): string {
  const inv = createInvoice({
    customer_id: owner,
    issue_date: "2026-01-10",
    currency,
    items: [{ description: "Work", quantity: 1, unit_price: amount }],
  });
  finaliseForSending(inv.id);
  return inv.id;
}

const pay = (allocations: { invoice_id: string; amount: number }[], extra = {}) =>
  recordGroupPayment({
    payment_date: "2026-01-20",
    method: "check",
    reference: "1042",
    allocations,
    ...extra,
  });

describe("recordGroupPayment", () => {
  test("pays several invoices in full with one reference", () => {
    const a = sentInvoice(customerId, 100);
    const b = sentInvoice(customerId, 250.5);
    const result = pay([
      { invoice_id: a, amount: 100 },
      { invoice_id: b, amount: 250.5 },
    ]);
    expect(result.success).toBe(true);
    expect(getInvoice(a)?.status).toBe("paid");
    expect(getInvoice(b)?.status).toBe("paid");
    const [pa] = listPaymentsWithGroup(a);
    expect(pa.reference).toBe("1042");
    expect(pa.payment_group_id).toBeTruthy();
    expect(pa.group_total).toBe(350.5);
    expect(pa.group_invoices.map((m) => m.id)).toEqual([b]);
  });

  test("a partial amount leaves that invoice partly paid", () => {
    const a = sentInvoice(customerId, 100);
    const b = sentInvoice(customerId, 100);
    expect(
      pay([
        { invoice_id: a, amount: 100 },
        { invoice_id: b, amount: 40 },
      ]).success,
    ).toBe(true);
    expect(getInvoice(a)?.status).toBe("paid");
    expect(getInvoice(b)?.status).toBe("partially_paid");
    expect(getInvoice(b)?.amount_paid).toBe(40);
  });

  test("an invoice already part paid can take the rest", () => {
    const a = sentInvoice(customerId, 100);
    const b = sentInvoice(customerId, 100);
    recordPayment(a, { amount: 30, payment_date: "2026-01-15" });
    expect(
      pay([
        { invoice_id: a, amount: 70 },
        { invoice_id: b, amount: 100 },
      ]).success,
    ).toBe(true);
    expect(getInvoice(a)?.status).toBe("paid");
  });

  test("refuses invoices of different customers and saves nothing", () => {
    const a = sentInvoice(customerId, 100);
    const b = sentInvoice(otherCustomerId, 100);
    const result = pay([
      { invoice_id: a, amount: 100 },
      { invoice_id: b, amount: 100 },
    ]);
    expect(result.success).toBe(false);
    expect(listPayments(a)).toHaveLength(0);
    expect(getInvoice(a)?.status).toBe("sent");
  });

  test("refuses invoices in different currencies and saves nothing", () => {
    const usd = sentInvoice(customerId, 100);
    const eur = sentInvoice(customerId, 100, "EUR");
    const result = pay([
      { invoice_id: usd, amount: 100 },
      { invoice_id: eur, amount: 100 },
    ]);
    expect(result.success).toBe(false);
    expect(listPayments(usd)).toHaveLength(0);
    expect(listPayments(eur)).toHaveLength(0);
    expect(getInvoice(usd)?.status).toBe("sent");
  });

  test("a credit note lowers what an invoice can take", () => {
    const a = sentInvoice(customerId, 1000);
    const credit = createCreditNote(a, {
      items: [{ item_id: getInvoice(a)?.items[0].id as string, quantity: 0.6 }],
    });
    if (!credit.success) throw new Error(credit.error);
    markSent(credit.data.id);
    expect(listPayableInvoices(customerId).find((i) => i.id === a)?.balance).toBe(400);
    expect(pay([{ invoice_id: a, amount: 1000 }]).success).toBe(false);
    expect(listPayableInvoices(customerId).find((i) => i.id === a)?.balance).toBe(400);
    expect(pay([{ invoice_id: a, amount: 400 }]).success).toBe(true);
    expect(getInvoice(a)?.status).toBe("paid");
  });

  test("an invoice that is credited in full is not listed", () => {
    const a = sentInvoice(customerId, 100);
    const credit = createCreditNote(a);
    if (!credit.success) throw new Error(credit.error);
    markSent(credit.data.id);
    expect(listPayableInvoices(customerId).some((i) => i.id === a)).toBe(false);
  });

  test("the list can be limited to one currency", () => {
    const usd = sentInvoice(customerId, 10);
    const eur = sentInvoice(customerId, 10, "EUR");
    const ids = (c?: string) => listPayableInvoices(customerId, c).map((i) => i.id);
    expect(ids("EUR")).toContain(eur);
    expect(ids("EUR")).not.toContain(usd);
    expect(ids()).toEqual(expect.arrayContaining([usd, eur]));
  });

  test("refuses more than an invoice's balance, saving nothing", () => {
    const a = sentInvoice(customerId, 100);
    const b = sentInvoice(customerId, 100);
    const result = pay([
      { invoice_id: a, amount: 100 },
      { invoice_id: b, amount: 100.01 },
    ]);
    expect(result.success).toBe(false);
    expect(listPayments(a)).toHaveLength(0);
    expect(getInvoice(a)?.status).toBe("sent");
  });

  test("refuses a paid invoice, a draft, an empty list, a repeat and a zero amount", () => {
    const a = sentInvoice(customerId, 100);
    const b = sentInvoice(customerId, 100);
    pay([
      { invoice_id: a, amount: 100 },
      { invoice_id: b, amount: 100 },
    ]);
    const c = sentInvoice(customerId, 100);
    expect(
      pay([
        { invoice_id: a, amount: 1 },
        { invoice_id: c, amount: 1 },
      ]).success,
    ).toBe(false);
    const draftId = createInvoice({
      customer_id: customerId,
      issue_date: "2026-01-10",
      currency: "USD",
      items: [{ description: "Work", quantity: 1, unit_price: 5 }],
    }).id;
    expect(
      pay([
        { invoice_id: draftId, amount: 1 },
        { invoice_id: c, amount: 1 },
      ]).success,
    ).toBe(false);
    expect(pay([]).success).toBe(false);
    expect(
      pay([
        { invoice_id: c, amount: 1 },
        { invoice_id: c, amount: 1 },
      ]).success,
    ).toBe(false);
    const d = sentInvoice(customerId, 100);
    expect(
      pay([
        { invoice_id: c, amount: 0 },
        { invoice_id: d, amount: 1 },
      ]).success,
    ).toBe(false);
  });
});

describe("a single invoice", () => {
  test("is an ordinary payment, with no group", () => {
    const a = sentInvoice(customerId, 80);
    expect(pay([{ invoice_id: a, amount: 80 }]).success).toBe(true);
    expect(getInvoice(a)?.status).toBe("paid");
    expect(listPayments(a)[0].payment_group_id).toBeNull();
  });
});

describe("deleting a grouped payment", () => {
  function groupOfTwo() {
    const a = sentInvoice(customerId, 100);
    const b = sentInvoice(customerId, 100);
    pay([
      { invoice_id: a, amount: 100 },
      { invoice_id: b, amount: 100 },
    ]);
    return { a, b };
  }

  test("deleting any row of a combined payment removes it from every invoice", () => {
    const { a, b } = groupOfTwo();
    deletePayment(a, listPayments(a)[0].id);
    expect(getInvoice(a)?.status).toBe("sent");
    expect(getInvoice(b)?.status).toBe("sent");
    expect(listPayments(b)).toHaveLength(0);
  });
});

describe("activity log", () => {
  const call = (method: string, path: string, body?: unknown) =>
    createApp().request(path, {
      method,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const entries = (invoiceId: string) =>
    getDb()
      .query(
        "SELECT action, user_name, metadata FROM activity_log WHERE resource_id = ? AND action LIKE 'payment_%' ORDER BY rowid",
      )
      .all(invoiceId) as { action: string; user_name: string | null; metadata: string }[];

  test("recording and deleting a payment are logged with who did it", async () => {
    const a = sentInvoice(customerId, 60);
    const rec = await call("POST", `/api/v1/invoices/${a}/payments`, {
      amount: 60,
      payment_date: "2026-01-20",
    });
    expect(rec.status).toBe(201);
    const id = ((await rec.json()) as { data: { id: string } }).data.id;
    const del = await call("DELETE", `/api/v1/invoices/${a}/payments/${id}`);
    expect(del.status).toBe(200);
    const rows = entries(a);
    expect(rows.map((r) => r.action)).toEqual(["payment_recorded", "payment_deleted"]);
    expect(rows[1].user_name).toBe("admin");
    expect(JSON.parse(rows[1].metadata).amount).toBe(60);
  });

  test("deleting a whole combined payment logs it on every invoice", async () => {
    const a = sentInvoice(customerId, 50);
    const b = sentInvoice(customerId, 70);
    const made = await call("POST", "/api/v1/invoices/group-payments", {
      payment_date: "2026-01-20",
      allocations: [
        { invoice_id: a, amount: 50 },
        { invoice_id: b, amount: 70 },
      ],
    });
    expect(made.status).toBe(201);
    const pid = listPayments(a)[0].id;
    await call("DELETE", `/api/v1/invoices/${a}/payments/${pid}`);
    for (const inv of [a, b]) {
      const actions = entries(inv).map((r) => r.action);
      expect(actions).toEqual(["payment_recorded", "payment_deleted"]);
    }
    expect(JSON.parse(entries(b)[1].metadata).covers_invoices).toBe(2);
  });
});
