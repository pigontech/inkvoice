import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import {
  getRecentInvoices,
  getStats,
  getTopCustomersByRevenue,
} from "../services/dashboard.service";
import { createExpense } from "../services/expense.service";
import {
  createCreditNote,
  createInvoice,
  markComplete,
  markSent,
} from "../services/invoice.service";
import { recordPayment } from "../services/payment.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-dashboard-widgets.db";
let app: Hono;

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
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

/** A local date `days` from today, negative for the past. */
function dayOffset(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function invoice(
  customerId: string,
  amount: number,
  dates: { issue?: string; due?: string } = {},
): string {
  return createInvoice({
    customer_id: customerId,
    issue_date: dates.issue ?? dayOffset(0),
    due_date: dates.due,
    items: [{ description: "Work", quantity: 1, unit_price: amount }],
  }).id;
}

function sent(customerId: string, amount: number, dates: { issue?: string; due?: string } = {}) {
  const id = invoice(customerId, amount, dates);
  markSent(id);
  return id;
}

function pay(invoiceId: string, amount: number): void {
  const res = recordPayment(invoiceId, { amount, payment_date: dayOffset(0) });
  if (!res.success) throw new Error(res.error);
}

describe("dashboard stat strip", () => {
  test("unrated_invoices are the issued ones in another currency that count 1:1", () => {
    const customer = createCustomer({ name: "Abroad Co" });
    const before = getStats().unrated_invoices.count;
    const foreign = (rate: number | undefined, issue: string) =>
      createInvoice({
        customer_id: customer.id,
        currency: "CHF",
        exchange_rate: rate,
        issue_date: issue,
        items: [{ description: "Work", quantity: 1, unit_price: 100 }],
      }).id;
    foreign(1, "2001-01-02"); // a draft is in no sum
    markSent(foreign(1.1, "2001-02-03"));
    sent(customer.id, 100, { issue: "2001-03-04" });
    expect(getStats().unrated_invoices.count).toBe(before);

    markSent(foreign(1, "2001-04-05"));
    expect(getStats().unrated_invoices).toEqual({ count: before + 1, since: "2001-04-05" });
  });

  test("total_overdue is what is still due on unpaid invoices past their due date", () => {
    const before = getStats().total_overdue;
    const customer = createCustomer({ name: "Overdue Co" });

    // Past due, partly paid: 300 of 500 still due.
    const partial = sent(customer.id, 500, { due: dayOffset(-10) });
    pay(partial, 200);
    // Past due and already turned overdue: 250.
    const turned = sent(customer.id, 250, { due: dayOffset(-10) });
    getDb().run("UPDATE invoices SET status = 'overdue' WHERE id = ?", [turned]);
    // Not due yet, or paid: nothing.
    sent(customer.id, 400, { due: dayOffset(10) });
    const paid = sent(customer.id, 900, { due: dayOffset(-10) });
    pay(paid, 900);

    expect(getStats().total_overdue - before).toBeCloseTo(550, 2);
  });

  test("the net income trend is each month's revenue less its expenses", () => {
    const before = getStats().trends.net_income;
    const customer = createCustomer({ name: "Net Co" });
    const paid = sent(customer.id, 1000);
    pay(paid, 1000);
    createExpense({ vendor: "Office", amount: 300, expense_date: dayOffset(0) });

    const after = getStats().trends.net_income;
    expect(after).toHaveLength(12);
    expect(after[11] - before[11]).toBeCloseTo(700, 2);
  });
});

describe("dashboard top customers", () => {
  test("revenue is counted as the stat strip counts it, and the count is every invoice", () => {
    const revenueBefore = getStats().total_revenue;
    const customer = createCustomer({ name: "Top Widget Co" });

    const paid = sent(customer.id, 2000);
    pay(paid, 2000);
    const completed = sent(customer.id, 500);
    pay(completed, 500);
    expect(markComplete(completed)?.status).toBe("complete");
    // A paid credit note takes its amount back off.
    const credit = createCreditNote(completed);
    if (!credit.success) throw new Error(credit.error);
    getDb().run("UPDATE invoices SET status = 'paid' WHERE id = ?", [credit.data.id]);
    // Partly paid and draft invoices bring in no revenue yet, but are invoices.
    const partial = sent(customer.id, 1000);
    pay(partial, 400);
    invoice(customer.id, 700);

    const row = getTopCustomersByRevenue(50).find((c) => c.id === customer.id);
    expect(row?.total_revenue).toBeCloseTo(2000, 2);
    expect(row?.invoice_count).toBe(4);
    expect(getStats().total_revenue - revenueBefore).toBeCloseTo(2000, 2);
  });
});

describe("dashboard recent invoices", () => {
  test("come newest first by issue date, with what the invoice list shows by the number", () => {
    const customer = createCustomer({ name: "Recent Co" });
    invoice(customer.id, 100, { issue: dayOffset(0) });
    // Entered last, but dated a month back: it is not the most recent invoice.
    const backdated = invoice(customer.id, 100, { issue: dayOffset(-30) });

    const rows = getRecentInvoices() as unknown as {
      id: string;
      issue_date: string;
      is_published: number;
      peppol_status: string | null;
    }[];
    expect(rows).toHaveLength(5);
    expect(rows[0].id).not.toBe(backdated);
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i - 1].issue_date >= rows[i].issue_date).toBe(true);
    }
    expect(rows[0]).toHaveProperty("is_published");
    expect(rows[0]).toHaveProperty("peppol_status");
  });
});

describe("display formats", () => {
  test("the public config carries the date and number formats Settings sets", async () => {
    const res = await app.request("/api/v1/public/config");
    const body = (await res.json()) as {
      data: { display_formats: { date_format: string | null; number_format: string | null } };
    };
    expect(body.data.display_formats).toEqual({
      date_format: "YYYY-MM-DD",
      number_format: "1,000.00",
    });
  });
});
