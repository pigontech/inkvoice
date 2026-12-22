import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { createInvoice, markSent } from "../services/invoice.service";
import { recordPayment } from "../services/payment.service";
import { buildStatementData } from "../services/statement.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-statements.db";
let app: Hono;
let token: string;

async function authed(path: string, opts: RequestInit = {}) {
  const headers: Record<string, string> = {
    ...((opts.headers as Record<string, string>) || {}),
    Authorization: `Bearer ${token}`,
  };
  return app.request(new Request(`http://localhost${path}`, { ...opts, headers }));
}

function makeInvoice(
  customerId: string,
  issueDate: string,
  unitPrice: number,
  opts: { type?: "invoice" | "credit_note"; currency?: string; exchange_rate?: number } = {},
) {
  const inv = createInvoice({
    customer_id: customerId,
    issue_date: issueDate,
    type: opts.type ?? "invoice",
    currency: opts.currency ?? "USD",
    exchange_rate: opts.exchange_rate,
    items: [{ description: "Item", quantity: 1, unit_price: unitPrice }],
  });
  markSent(inv.id);
  return inv;
}

/** An invoice settled on a day with its 2 % early-payment discount. */
function settleWithDiscount(
  customerId: string,
  issueDate: string,
  unitPrice: number,
  paidOn: string,
  opts: { currency?: string; exchange_rate?: number } = {},
) {
  const inv = createInvoice({
    customer_id: customerId,
    issue_date: issueDate,
    currency: opts.currency ?? "USD",
    exchange_rate: opts.exchange_rate,
    cash_discount_type: "percentage",
    cash_discount_value: 2,
    cash_discount_days: 10,
    items: [{ description: "Item", quantity: 1, unit_price: unitPrice }],
  });
  markSent(inv.id);
  const paid = recordPayment(inv.id, {
    amount: unitPrice * 0.98,
    payment_date: paidOn,
    apply_cash_discount: true,
  });
  if (!paid.success) throw new Error(paid.error);
  return inv;
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();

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

describe("statement balance math", () => {
  test("opening balance, running balance, credits, and closing balance", () => {
    const cust = createCustomer({ name: "Acme Co", email: "acme@example.com" });
    makeInvoice(cust.id, "2026-01-10", 100); // before period → opening
    makeInvoice(cust.id, "2026-03-05", 200); // in period (charge)
    makeInvoice(cust.id, "2026-03-10", -30, { type: "credit_note" }); // in period (credit)

    const data = buildStatementData(cust.id, "2026-02-01", "2026-03-31");
    expect(data).not.toBeNull();
    if (!data) return;

    // Opening = the 2026-01-10 invoice of 100 (dated before the period).
    expect(data.opening_balance_raw).toBe(100);
    // Period: +200 invoice, -30 credit note. Closing = 100 + 200 - 30 = 270.
    expect(data.closing_balance_raw).toBe(270);
    expect(data.has_lines).toBe(true);
    expect(data.lines.length).toBe(2);
  });

  test("payments reduce the balance and appear as period lines", () => {
    const cust = createCustomer({ name: "Pay Co", email: "pay@example.com" });
    const inv = makeInvoice(cust.id, "2026-01-10", 100); // opening 100
    recordPayment(inv.id, { amount: 40, payment_date: "2026-02-15", method: "cash" });

    const data = buildStatementData(cust.id, "2026-02-01", "2026-03-31");
    if (!data) throw new Error("no data");
    expect(data.opening_balance_raw).toBe(100);
    // One payment line of -40 → closing 60.
    expect(data.lines.length).toBe(1);
    expect(data.closing_balance_raw).toBe(60);
  });

  test("aging buckets the customer's outstanding invoices in base currency", () => {
    const cust = createCustomer({ name: "Age Co", email: "age@example.com" });
    makeInvoice(cust.id, "2026-01-10", 100);
    makeInvoice(cust.id, "2026-01-10", 200);

    const data = buildStatementData(cust.id, "2026-01-01", "2026-12-31");
    if (!data) throw new Error("no data");
    expect(data.aging_total_raw).toBe(300);
  });

  test("multi-currency amounts are consolidated via exchange_rate", () => {
    const cust = createCustomer({ name: "Euro Co", email: "euro@example.com" });
    // 100 EUR at rate 2 → 200 in base currency.
    makeInvoice(cust.id, "2026-01-05", 100, { currency: "EUR", exchange_rate: 2 });

    const data = buildStatementData(cust.id, "2026-01-01", "2026-12-31");
    if (!data) throw new Error("no data");
    expect(data.closing_balance_raw).toBe(200);
  });

  test("returns null for an unknown customer", () => {
    expect(buildStatementData("does-not-exist", "2026-01-01", "2026-12-31")).toBeNull();
  });
});

const november = (customerId: string) => {
  const data = buildStatementData(customerId, "2026-11-01", "2026-11-30");
  if (!data) throw new Error("no data");
  return data;
};

describe("an early-payment discount", () => {
  const rows = (customerId: string) =>
    november(customerId).lines.map((l) => [l.raw_date, l.description, l.credit, l.balance]);

  test("is a line of its own, right after the payment it came with", () => {
    const cust = createCustomer({ name: "Discount Lines Co" });
    settleWithDiscount(cust.id, "2026-11-10", 100, "2026-11-15");
    const other = makeInvoice(cust.id, "2026-11-10", 50);
    recordPayment(other.id, { amount: 50, payment_date: "2026-11-15" });

    expect(rows(cust.id)).toEqual([
      ["2026-11-10", "Invoice", "", "$100.00"],
      ["2026-11-10", "Invoice", "", "$150.00"],
      ["2026-11-15", "Payment", "$98.00", "$52.00"],
      ["2026-11-15", "Early payment discount", "$2.00", "$50.00"],
      ["2026-11-15", "Payment", "$50.00", "$0.00"],
    ]);
    expect(november(cust.id).closing_balance_raw).toBe(0);
  });

  test("counts in the opening balance when it was taken before the period", () => {
    const cust = createCustomer({ name: "Discount Before Co" });
    settleWithDiscount(cust.id, "2026-10-20", 1190, "2026-10-28");
    const data = november(cust.id);
    expect(data.has_lines).toBe(false);
    expect(data.opening_balance_raw).toBeCloseTo(0);
    // Not "-$0.00".
    expect(data.opening_balance).toBe("$0.00");
    expect(data.closing_balance).toBe("$0.00");
  });

  test("is not taken yet when it comes after the period", () => {
    const cust = createCustomer({ name: "Discount After Co" });
    settleWithDiscount(cust.id, "2026-11-25", 100, "2026-12-02");
    expect(rows(cust.id)).toEqual([["2026-11-25", "Invoice", "", "$100.00"]]);
    expect(november(cust.id).closing_balance_raw).toBe(100);
  });

  test("is in the base currency by its invoice's rate", () => {
    const cust = createCustomer({ name: "Discount Euro Co", language: "de-DE" });
    settleWithDiscount(cust.id, "2026-11-10", 100, "2026-11-15", {
      currency: "EUR",
      exchange_rate: 1.5,
    });
    const discount = november(cust.id).lines[2];
    expect(discount.description).toBe("Skonto");
    expect(discount.credit).toContain("3,00");
    expect(november(cust.id).closing_balance_raw).toBeCloseTo(0);
  });

  test("is dated like the invoice when its payment is gone, and leaves with a voided one", () => {
    const cust = createCustomer({ name: "Discount Undated Co" });
    const inv = settleWithDiscount(cust.id, "2026-11-10", 100, "2026-11-15");
    getDb().run("DELETE FROM payments WHERE invoice_id = ?", [inv.id]);
    expect(rows(cust.id)).toEqual([
      ["2026-11-10", "Invoice", "", "$100.00"],
      ["2026-11-10", "Early payment discount", "$2.00", "$98.00"],
    ]);
    getDb().run("UPDATE invoices SET status = 'voided' WHERE id = ?", [inv.id]);
    expect(rows(cust.id)).toEqual([]);
  });
});

describe("aging as of the end of the period", () => {
  test("an invoice issued after the period is left out", () => {
    const cust = createCustomer({ name: "Later Invoice Co" });
    makeInvoice(cust.id, "2026-11-10", 100);
    makeInvoice(cust.id, "2026-12-03", 250);

    const data = november(cust.id);
    expect(data.closing_balance_raw).toBe(100);
    expect(data.aging_total_raw).toBe(100);
  });

  test("a payment made after the period does not count yet, also on a paid invoice", () => {
    const cust = createCustomer({ name: "Later Payment Co" });
    const partly = makeInvoice(cust.id, "2026-11-05", 100);
    recordPayment(partly.id, { amount: 30, payment_date: "2026-11-20" });
    recordPayment(partly.id, { amount: 20, payment_date: "2026-12-02" });
    const settled = makeInvoice(cust.id, "2026-11-06", 80);
    recordPayment(settled.id, { amount: 80, payment_date: "2026-12-04" });
    const settledInTime = makeInvoice(cust.id, "2026-11-07", 60);
    recordPayment(settledInTime.id, { amount: 60, payment_date: "2026-11-30" });

    const data = november(cust.id);
    expect(data.closing_balance_raw).toBe(150);
    expect(data.aging_total_raw).toBe(150);

    // Counted up to a day after the payments, only what is open now is left.
    const now = buildStatementData(cust.id, "2026-11-01", "2026-12-31");
    expect(now?.closing_balance_raw).toBe(50);
    expect(now?.aging_total_raw).toBe(50);
  });

  test("an early-payment discount is not debt, and one taken later was not taken yet", () => {
    const inTime = createCustomer({ name: "Discount Co" });
    settleWithDiscount(inTime.id, "2026-11-25", 100, "2026-11-28");
    expect(november(inTime.id).aging_total_raw).toBe(0);

    const later = createCustomer({ name: "Later Discount Co" });
    settleWithDiscount(later.id, "2026-11-25", 100, "2026-12-02");
    expect(november(later.id).closing_balance_raw).toBe(100);
    expect(november(later.id).aging_total_raw).toBe(100);
  });
});

describe("statement HTTP route", () => {
  test("GET returns print-ready HTML for the customer", async () => {
    const cust = createCustomer({ name: "Html Co", email: "html@example.com" });
    makeInvoice(cust.id, "2026-03-01", 150);

    const res = await authed(
      `/api/v1/customers/${cust.id}/statement?from=2026-01-01&to=2026-12-31`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("Html Co");
    expect(html).toContain("<table");
  });

  test("GET returns 404 for an unknown customer", async () => {
    const res = await authed("/api/v1/customers/nope/statement");
    expect(res.status).toBe(404);
  });
});
