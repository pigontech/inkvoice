import { afterAll, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import crypto from "node:crypto";
import { unlinkSync } from "node:fs";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCreditNote, createInvoice, getInvoice } from "../services/invoice.service";
import {
  createRecurring,
  generateInvoice,
  pauseRecurring,
  processAllDue,
} from "../services/recurring.service";
import { getAgingReport, getCashFlowForecast } from "../services/report.service";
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
    // Scheduler runs: 2027-01-31, 02-28, 03-31, 04-30, 05-31.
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
    // Scheduler runs 2027-01-31 and 2027-02-28, then completes (03-31 is after the end).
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

// Expected months are worked out by hand from the day each invoice is made and
// the days its template gives to pay.
describe("cash-flow forecast, recurring invoices with a due date", () => {
  /** A monthly 100 on a draft template that is due `days` after 1 November 2026. */
  function scheduleDueAfter(days: number, nextRunDate: string, endDate?: string) {
    const due = new Date(Date.UTC(2026, 10, 1 + days)).toISOString().slice(0, 10);
    const template = createInvoice({
      customer_id: customerId,
      issue_date: "2026-11-01",
      due_date: due,
      items: [{ description: "Retainer", quantity: 1, unit_price: 100, tax_rate: 0 }],
    });
    return createRecurring({
      customer_id: customerId,
      template_invoice_id: template.id,
      frequency: "monthly",
      interval_value: 1,
      next_run_date: nextRunDate,
      end_date: endDate,
    }).id;
  }

  /** The months that expect recurring cash, without the empty ones. */
  function expected(): Record<string, number> {
    return Object.fromEntries(Object.entries(recurringByMonth()).filter(([, v]) => v !== 0));
  }

  test("counts in the month it is due, and only up to the last month shown", () => {
    // Made 12-20, 01-20, 02-20, 03-20, 04-20, 05-20; due 01-19, 02-19, 03-22, 04-19, 05-20, 06-19.
    scheduleDueAfter(30, "2026-12-20");
    expect(expected()).toEqual({
      "2027-01": 100,
      "2027-02": 100,
      "2027-03": 100,
      "2027-04": 100,
      "2027-05": 100,
    });
  });

  test("the last day of the last month still counts, the day after does not", () => {
    scheduleDueAfter(30, "2027-05-01"); // due 05-31
    scheduleDueAfter(30, "2027-05-02"); // due 06-01
    expect(expected()).toEqual({ "2027-05": 100 });
  });

  test("two invoices can be due in one month and none in another", () => {
    // Made 01-31, 02-28, 03-31; due 03-02, 03-30, 04-30. The next is after the end date.
    scheduleDueAfter(30, "2027-01-31", "2027-03-31");
    expect(expected()).toEqual({ "2027-03": 200, "2027-04": 100 });
  });

  test("a schedule on the 31st is back on it after February", () => {
    // Made 01-31, 02-28, 03-31 and 04-30, each due the day after.
    scheduleDueAfter(1, "2027-01-31");
    expect(expected()).toEqual({
      "2027-02": 100,
      "2027-03": 100,
      "2027-04": 100,
      "2027-05": 100,
    });
  });

  test("the end date is about when the last one is made, not when it is due", () => {
    // Made 12-20 and 01-20; due 02-03 and 03-06, both after the end date.
    scheduleDueAfter(45, "2026-12-20", "2027-01-31");
    expect(expected()).toEqual({ "2027-02": 100, "2027-03": 100 });
  });

  test("due on the day it is made: the same month", () => {
    scheduleDueAfter(0, "2027-01-31", "2027-02-28");
    expect(expected()).toEqual({ "2027-01": 100, "2027-02": 100 });
  });

  test("a run that is late is made today and due from today", () => {
    // Was to be made on 11-25 (due 12-09), is made on 12-18 and due 01-01.
    scheduleDueAfter(14, "2026-11-25", "2026-11-30");
    expect(expected()).toEqual({ "2027-01": 100 });
  });

  test("a due date that is no date counts like none, in the month the invoice is made", () => {
    // The API takes any text as a due date.
    const id = scheduleDueAfter(30, "2027-01-31", "2027-01-31");
    getDb().run(
      `UPDATE invoices SET due_date = 'soon'
       WHERE id = (SELECT template_invoice_id FROM recurring_invoices WHERE id = ?)`,
      [id],
    );
    expect(expected()).toEqual({ "2027-01": 100 });
  });

  test("a paused schedule counts nowhere", () => {
    pauseRecurring(scheduleDueAfter(30, "2026-12-20"));
    expect(expected()).toEqual({});
  });

  test("one that is charged by itself counts in the month it is made, once there is a card", () => {
    // Made 01-20 and due 02-19, but the card is charged on 01-20.
    const id = scheduleDueAfter(30, "2027-01-20", "2027-01-31");
    getDb().run("UPDATE recurring_invoices SET auto_bill = 1 WHERE id = ?", [id]);
    expect(expected()).toEqual({ "2027-02": 100 });
    getDb().run(
      `INSERT INTO customer_payment_methods
         (id, customer_id, gateway_customer_id, gateway_method_id, is_default)
       VALUES ('pm-forecast', ?, 'cus_x', 'pm_x', 1)`,
      [customerId],
    );
    try {
      expect(expected()).toEqual({ "2027-01": 100 });
      getDb().run("UPDATE recurring_invoices SET auto_bill = 0 WHERE id = ?", [id]);
      expect(expected()).toEqual({ "2027-02": 100 });
    } finally {
      getDb().run("DELETE FROM customer_payment_methods WHERE id = 'pm-forecast'");
    }
  });

  test("the money stays in its month when the scheduler makes the invoice", async () => {
    const id = scheduleDueAfter(30, "2026-12-18", "2027-01-31");
    const before = getCashFlowForecast(4).map((r) => [r.month, r.expected_recurring]);
    // Made 12-18 and 01-18; due 01-17 and 02-17.
    expect(before).toEqual([
      ["2026-12", 0],
      ["2027-01", 100],
      ["2027-02", 100],
      ["2027-03", 0],
    ]);

    const made = (await generateInvoice(id))!;
    expect(getInvoice(made)!.due_date).toBe("2027-01-17");
    getDb().run("UPDATE invoices SET status = 'sent' WHERE id = ?", [made]);
    const after = getCashFlowForecast(4);
    getDb().run("DELETE FROM invoices WHERE id = ?", [made]);

    expect(after.map((r) => [r.month, r.expected_invoiced, r.expected_recurring])).toEqual([
      ["2026-12", 0, 0],
      ["2027-01", 100, 0],
      ["2027-02", 0, 100],
      ["2027-03", 0, 0],
    ]);
  });

  test("a schedule that missed several runs makes them all from today", async () => {
    // 10-25 and 11-25 are both made on 12-18 and due 01-01.
    scheduleDueAfter(14, "2026-10-25", "2026-11-30");
    expect(expected()).toEqual({ "2027-01": 200 });
    await processAllDue();
    await processAllDue();
    const made = getDb()
      .query("SELECT id, due_date FROM invoices WHERE issue_date = '2026-12-18'")
      .all() as { id: string; due_date: string }[];
    for (const { id } of made) getDb().run("DELETE FROM invoices WHERE id = ?", [id]);
    expect(made.map((i) => i.due_date)).toEqual(["2027-01-01", "2027-01-01"]);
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
      undated_receivables: 0,
    },
    {
      month: "2027-01",
      expected_invoiced: 100,
      expected_recurring: 100,
      total: 200,
      overdue_receivables: 0,
      undated_receivables: 0,
    },
  ]);
});

test("open invoices without a due date are one figure, outside the months and the overdue balance", () => {
  getDb().run("UPDATE invoices SET deleted_at = '2026-12-01' WHERE id <> ?", [templateId]);
  const open = (status: string, extra: Partial<Parameters<typeof createInvoice>[0]> = {}) => {
    const { id } = createInvoice({
      customer_id: customerId,
      issue_date: "2026-11-01",
      items: [{ description: "Synthetic service", quantity: 1, unit_price: 100, tax_rate: 0 }],
      ...extra,
    });
    getDb().run("UPDATE invoices SET status = ? WHERE id = ?", [status, id]);
    return id;
  };
  // 100, plus (100 - 40 paid) at 1.5, plus 100 less a credit note of 100.
  open("sent");
  const partly = open("partially_paid", { currency: "EUR", exchange_rate: 1.5 });
  getDb().run("UPDATE invoices SET amount_paid = 40 WHERE id = ?", [partly]);
  const note = createCreditNote(open("sent"));
  if (!note.success) throw new Error(note.error);
  getDb().run("UPDATE invoices SET status = 'sent' WHERE id = ?", [note.data.id]);
  // Not open: a draft, a paid one, a voided one and one in the trash.
  open("draft");
  getDb().run("UPDATE invoices SET amount_paid = 100 WHERE id = ?", [open("paid")]);
  open("voided");
  getDb().run("UPDATE invoices SET deleted_at = '2026-12-02' WHERE id = ?", [open("sent")]);

  const empty = {
    expected_invoiced: 0,
    expected_recurring: 0,
    total: 0,
    overdue_receivables: 0,
    undated_receivables: 0,
  };
  expect(getCashFlowForecast(2)).toEqual([
    { ...empty, month: "2026-12", undated_receivables: 190 },
    { ...empty, month: "2027-01" },
  ]);
  // The aging report has the same amount as not yet due.
  expect(getAgingReport().map((b) => b.total)).toEqual([190, 0, 0, 0, 0]);
});

describe("cash-flow forecast CSV", () => {
  function sentInvoice(dueDate: string | null) {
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
        "Without a due date (not in Total Expected),0,,",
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
        "Without a due date (not in Total Expected),0,,",
      ].join("\r\n"),
    );
  });

  test("puts what is open without a due date on its own line too", async () => {
    sentInvoice(null);
    expect(await csv()).toBe(
      [
        "Month,Outstanding Invoices,Recurring Invoices,Total Expected",
        "2026-12,0,0,0",
        "2027-01,100,0,100",
        "Overdue before 2026-12-18 (not in Total Expected),200,,",
        "Without a due date (not in Total Expected),100,,",
      ].join("\r\n"),
    );
  });
});
