import { afterAll, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import crypto from "node:crypto";
import { unlinkSync } from "node:fs";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createInvoice } from "../services/invoice.service";
import { createRecurring } from "../services/recurring.service";
import { getCashFlowForecast } from "../services/report.service";
import { resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";

const TEST_DB = "./data/test-cash-flow-forecast.db";
let customerId: string;
let templateId: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "cashflowforecasttestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();

  initDatabase();
  runMigrations();
  await seed();

  customerId = crypto.randomBytes(16).toString("hex");
  getDb().run("INSERT INTO customers (id, name) VALUES (?, ?)", [customerId, "Forecast Co"]);
  // A draft template: it is not outstanding, so only the recurring column moves.
  templateId = createInvoice({
    customer_id: customerId,
    issue_date: "2026-11-01",
    items: [{ description: "Retainer", quantity: 1, unit_price: 100, tax_rate: 0 }],
  }).id;

  // Midday UTC is 18 December in every time zone from UTC-11 to UTC+11.
  setSystemTime(new Date("2026-12-18T12:00:00Z"));
});

afterAll(() => {
  setSystemTime();
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

beforeEach(() => {
  getDb().run("DELETE FROM recurring_invoices");
});

function schedule(nextRunDate: string, endDate?: string) {
  createRecurring({
    customer_id: customerId,
    template_invoice_id: templateId,
    frequency: "monthly",
    interval_value: 1,
    next_run_date: nextRunDate,
    end_date: endDate,
  });
}

function recurringByMonth(): Record<string, number> {
  return Object.fromEntries(getCashFlowForecast(6).map((r) => [r.month, r.expected_recurring]));
}

describe("cash-flow forecast, monthly recurring invoices", () => {
  test("a schedule on the 31st is counted in February, as the scheduler runs it on the 28th", () => {
    // Scheduler runs: 2027-01-31, 02-28, 03-28, 04-28, 05-28.
    schedule("2027-01-31");
    expect(recurringByMonth()).toEqual({
      "2026-12": 0,
      "2027-01": 100,
      "2027-02": 100,
      "2027-03": 100,
      "2027-04": 100,
      "2027-05": 100,
    });
  });

  test("control: a schedule on the 15th is counted once a month", () => {
    schedule("2027-01-15");
    expect(recurringByMonth()).toEqual({
      "2026-12": 0,
      "2027-01": 100,
      "2027-02": 100,
      "2027-03": 100,
      "2027-04": 100,
      "2027-05": 100,
    });
  });

  test("an end date on 28 February still includes the February run", () => {
    // Scheduler runs 2027-01-31 and 2027-02-28, then completes (03-28 is after the end).
    schedule("2027-01-31", "2027-02-28");
    expect(recurringByMonth()).toEqual({
      "2026-12": 0,
      "2027-01": 100,
      "2027-02": 100,
      "2027-03": 0,
      "2027-04": 0,
      "2027-05": 0,
    });
  });

  test("a run on the last day of the horizon is counted", () => {
    schedule("2027-05-31");
    expect(recurringByMonth()["2027-05"]).toBe(100);
  });

  test("an unknown frequency is counted once, not on every loop pass", () => {
    getDb().run(
      `INSERT INTO recurring_invoices (customer_id, template_invoice_id, frequency, interval_value, next_run_date)
       VALUES (?, ?, 'fortnightly', 1, '2027-01-10')`,
      [customerId, templateId],
    );
    expect(recurringByMonth()["2027-01"]).toBe(100);
  });
});

test("keeps past-due balances separate from expected cash and counts them once", () => {
  const cases = [
    { dueDate: "2026-11-30", status: "partially_paid", paid: 40, rate: 1.5 },
    { dueDate: "2026-12-17", status: "sent" },
    { dueDate: "2026-12-18", status: "sent" },
    { dueDate: "2027-01-10", status: "sent" },
    { dueDate: "2026-12-01", status: "paid", paid: 100 },
    { dueDate: "2026-12-01", status: "sent", deleted: true },
    { dueDate: "2026-12-01", status: "sent", type: "credit_note" },
    { dueDate: "2026-12-01", status: "partially_paid", paid: 125 },
  ];
  for (const fixture of cases) {
    const invoice = createInvoice({
      customer_id: customerId,
      issue_date: "2026-11-01",
      due_date: fixture.dueDate,
      items: [{ description: "Synthetic service", quantity: 1, unit_price: 100, tax_rate: 0 }],
    });
    getDb().run(
      "UPDATE invoices SET status = ?, amount_paid = ?, exchange_rate = ?, deleted_at = ?, type = ? WHERE id = ?",
      [
        fixture.status,
        fixture.paid ?? 0,
        fixture.rate ?? 1,
        fixture.deleted ? "2026-12-02" : null,
        fixture.type ?? "invoice",
        invoice.id,
      ],
    );
  }
  schedule("2027-01-15");

  expect(getCashFlowForecast(2)).toEqual([
    {
      month: "2026-12",
      expected_invoiced: 100,
      expected_recurring: 0,
      total: 100,
      overdue_receivables: 190,
    },
    {
      month: "2027-01",
      expected_invoiced: 100,
      expected_recurring: 100,
      total: 200,
      overdue_receivables: 0,
    },
  ]);
});

describe("cash-flow forecast CSV", () => {
  function sentInvoice(dueDate: string) {
    const invoice = createInvoice({
      customer_id: customerId,
      issue_date: "2026-11-01",
      due_date: dueDate,
      items: [{ description: "Synthetic service", quantity: 1, unit_price: 100, tax_rate: 0 }],
    });
    getDb().run("UPDATE invoices SET status = 'sent' WHERE id = ?", [invoice.id]);
  }

  async function csv(): Promise<string> {
    const admin = getDb().query("SELECT id FROM users WHERE username = 'admin'").get() as {
      id: string;
    };
    const token = await signToken({ sub: admin.id, username: "admin", is_admin: true });
    const res = await createApp().request("/api/v1/reports/cash-flow-forecast/csv?months=2", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    return res.text();
  }

  beforeAll(() => {
    // Earlier tests leave invoices behind; the draft template stays for schedule().
    getDb().run("UPDATE invoices SET deleted_at = '2026-12-01' WHERE id <> ?", [templateId]);
    sentInvoice("2027-01-10");
  });

  test("ends with an overdue line of 0 when nothing is past due", async () => {
    expect(await csv()).toBe(
      [
        "Month,Outstanding Invoices,Recurring Invoices,Total Expected",
        "2026-12,0,0,0",
        "2027-01,100,0,100",
        "Overdue before 2026-12-18 (not in Total Expected),0,,",
      ].join("\r\n"),
    );
  });

  test("puts the past-due balance on its own line, outside the months and Total Expected", async () => {
    sentInvoice("2026-11-30");
    sentInvoice("2026-12-17");
    expect(await csv()).toBe(
      [
        "Month,Outstanding Invoices,Recurring Invoices,Total Expected",
        "2026-12,0,0,0",
        "2027-01,100,0,100",
        "Overdue before 2026-12-18 (not in Total Expected),200,,",
      ].join("\r\n"),
    );
  });
});
