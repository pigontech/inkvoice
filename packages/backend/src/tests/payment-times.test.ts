import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import {
  createCreditNote,
  createInvoice,
  deleteInvoice,
  getInvoice,
  markComplete,
  markPaid,
  markSent,
  restoreInvoice,
  voidInvoice,
} from "../services/invoice.service";
import {
  planInvoiceImport,
  runInvoiceImport,
  suggestInvoiceImportMapping,
} from "../services/invoice-import.service";
import { BY_SYSTEM } from "../services/invoice-paid";
import { deletePayment, recordPayment } from "../services/payment.service";
import { getPaymentTimes } from "../services/report.service";
import { writeOffInvoice } from "../services/write-off.service";
import { resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";

// Every number of days is worked out by hand from the dates in the test.

const TEST_DB = "./data/test-payment-times.db";
let token: string;
let customerId: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "paymenttimestestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();

  initDatabase();
  runMigrations();
  await seed();
  const admin = getDb().query("SELECT id FROM users WHERE username = 'admin'").get() as {
    id: string;
  };
  token = await signToken({ sub: admin.id, username: "admin", is_admin: true });
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

beforeEach(() => {
  getDb().run("DELETE FROM payments");
  getDb().run("DELETE FROM invoices");
  customerId = createCustomer({ name: "Acme" }).id;
});

function sentInvoice(
  issued: string,
  due: string | null,
  { total = 1000, customer = customerId, currency = "USD", rate = 1 } = {},
): string {
  const { id } = createInvoice({
    customer_id: customer,
    issue_date: issued,
    due_date: due,
    currency,
    exchange_rate: rate,
    items: [{ description: "Work", quantity: 1, unit_price: total }],
  });
  markSent(id);
  return id;
}

function pay(id: string, day: string, amount = 1000, method = "bank_transfer"): string {
  const paid = recordPayment(id, { amount, payment_date: day, method });
  if (!paid.success) throw new Error(paid.error);
  return paid.data.id;
}

const acme = (paid: number, days: number, late: number, daysLate: number | null) => ({
  customer_name: "Acme",
  paid_count: paid,
  days_to_pay: days,
  late_count: late,
  days_late: daysLate,
});

/** 20 days and on time; 60 days and 30 late. */
function workedExample() {
  pay(sentInvoice("2026-10-01", "2026-10-31"), "2026-10-21");
  const halves = sentInvoice("2026-10-01", "2026-10-31");
  pay(halves, "2026-10-31", 500);
  pay(halves, "2026-11-30", 500);
}

describe("the days", () => {
  test("the last payment settles an invoice: 40 days to pay, 1 of 2 late, by 30 days", () => {
    workedExample();
    expect(getPaymentTimes({})).toEqual([acme(2, 40, 1, 30)]);
  });

  test("the order in which payments were entered does not matter", () => {
    const id = sentInvoice("2026-10-01", "2026-10-31");
    pay(id, "2026-11-30", 500);
    pay(id, "2026-10-31", 500);
    expect(getPaymentTimes({})).toEqual([acme(1, 60, 1, 30)]);
  });

  test("a payment on the due date is on time, one a day later is a day late", () => {
    pay(sentInvoice("2026-10-01", "2026-10-31"), "2026-10-31");
    expect(getPaymentTimes({})).toEqual([acme(1, 30, 0, null)]);
    pay(sentInvoice("2026-10-01", "2026-10-31"), "2026-11-01");
    // 30 and 31 days: 30.5, rounded to 31.
    expect(getPaymentTimes({})).toEqual([acme(2, 31, 1, 1)]);
  });

  test("a payment before the issue date counts as 0 days, not as fewer", () => {
    pay(sentInvoice("2026-10-11", "2026-10-31"), "2026-10-01");
    pay(sentInvoice("2026-10-11", "2026-10-31"), "2026-10-31");
    expect(getPaymentTimes({})).toEqual([acme(2, 10, 0, null)]);
  });

  test("without a due date it counts for the days to pay and is never late", () => {
    pay(sentInvoice("2026-10-01", null), "2026-12-30");
    expect(getPaymentTimes({})).toEqual([acme(1, 90, 0, null)]);
  });

  test("each invoice counts the same, whatever its amount and currency", () => {
    pay(sentInvoice("2026-10-01", "2026-10-31"), "2026-10-11");
    const euros = { total: 50_000, currency: "EUR", rate: 1.2 };
    pay(sentInvoice("2026-10-01", "2026-10-31", euros), "2026-11-20", 50_000);
    expect(getPaymentTimes({})).toEqual([acme(2, 30, 1, 20)]);
  });

  test("whole days across the change of the clocks and of the year, also with a time", () => {
    pay(sentInvoice("2026-10-24", "2026-10-25"), "2026-10-26");
    expect(getPaymentTimes({})).toEqual([acme(1, 2, 1, 1)]);
    // An API client may send a time with the date.
    pay(sentInvoice("2026-12-30", "2026-12-31"), "2026-12-31T23:30:00Z");
    expect(getPaymentTimes({ date_from: "2026-12-31", date_to: "2026-12-31" })).toEqual([
      acme(1, 1, 0, null),
    ]);
  });

  test("a payment date that is no date leaves the invoice out", () => {
    pay(sentInvoice("2026-10-01", "2026-10-31"), "31.10.2026");
    expect(getPaymentTimes({})).toEqual([]);
  });
});

describe("the invoices", () => {
  test("open, partially paid, voided and written-off ones are not in it", () => {
    sentInvoice("2026-10-01", "2026-10-31");
    pay(sentInvoice("2026-10-01", "2026-10-31"), "2026-11-30", 500);
    const voided = sentInvoice("2026-10-01", "2026-10-31");
    pay(voided, "2026-11-30", 500);
    voidInvoice(voided);
    const badDebt = sentInvoice("2026-10-01", "2026-10-31");
    pay(badDebt, "2026-11-30", 500);
    writeOffInvoice(badDebt, { kind: "bad_debt", date: "2026-12-01" }, BY_SYSTEM);
    expect(getInvoice(badDebt)!.status).toBe("written_off");
    expect(getPaymentTimes({})).toEqual([]);
  });

  test("one marked as complete stays in it", () => {
    const id = sentInvoice("2026-10-01", "2026-10-31");
    pay(id, "2026-10-21");
    expect(markComplete(id)!.status).toBe("complete");
    expect(getPaymentTimes({})).toEqual([acme(1, 20, 0, null)]);
  });

  test("one in the trash is out until it is restored", () => {
    workedExample();
    const late = sentInvoice("2026-10-01", "2026-10-31");
    pay(late, "2026-12-30");
    // 20, 60 and 90 days; 30 and 60 late.
    expect(getPaymentTimes({})).toEqual([acme(3, 57, 2, 45)]);
    deleteInvoice(late);
    expect(getPaymentTimes({})).toEqual([acme(2, 40, 1, 30)]);
    restoreInvoice(late);
    expect(getPaymentTimes({})).toEqual([acme(3, 57, 2, 45)]);
  });

  test("a deleted payment opens the invoice again", () => {
    const id = sentInvoice("2026-10-01", "2026-10-31");
    pay(id, "2026-10-21", 500);
    const last = pay(id, "2026-11-30", 500);
    expect(getPaymentTimes({})).toEqual([acme(1, 60, 1, 30)]);
    deletePayment(id, last);
    expect(getPaymentTimes({})).toEqual([]);
    pay(id, "2026-11-10", 500);
    expect(getPaymentTimes({})).toEqual([acme(1, 40, 1, 10)]);
  });

  test("a credit note is no invoice, and one that covers the whole invoice is no payment", () => {
    pay(sentInvoice("2026-10-01", "2026-10-31"), "2026-10-21");
    const credited = sentInvoice("2026-10-01", "2026-10-31");
    const note = createCreditNote(credited);
    if (!note.success) throw new Error(note.error);
    markSent(note.data.id);
    markPaid(note.data.id);
    expect(getInvoice(note.data.id)!.status).toBe("paid");
    // As older versions left it: a credit note with a payment on it.
    getDb().run(
      "INSERT INTO payments (invoice_id, amount, payment_date) VALUES (?, 1000, '2026-12-30')",
      [note.data.id],
    );
    getDb().run("UPDATE invoices SET status = 'paid' WHERE id = ?", [credited]);
    expect(getPaymentTimes({})).toEqual([acme(1, 20, 0, null)]);
  });

  test("the customer's credit is no payment, alone or after one", () => {
    pay(sentInvoice("2026-10-01", "2026-10-31"), "2026-11-30", 1000, "credit");
    expect(getPaymentTimes({})).toEqual([]);
    const both = sentInvoice("2026-10-01", "2026-10-31");
    pay(both, "2026-10-21", 600);
    pay(both, "2026-11-30", 400, "credit");
    expect(getInvoice(both)!.status).toBe("paid");
    expect(getPaymentTimes({})).toEqual([acme(1, 20, 0, null)]);
  });

  test("an imported payment whose date is only the due date or the issue date is left out", () => {
    const headers = [
      "Invoice Number",
      "Customer",
      "Date",
      "Due Date",
      "Total",
      "Status",
      "Paid Date",
    ];
    const rows = [
      ["A-1", "Imported Co", "2026-10-01", "2026-10-31", "1000.00", "Paid", ""],
      ["A-2", "Imported Co", "2026-10-01", "", "1000.00", "Paid", ""],
      ["A-3", "Imported Co", "2026-10-01", "2026-10-31", "1000.00", "Paid", "2026-11-10"],
    ];
    const plan = planInvoiceImport(headers, rows, suggestInvoiceImportMapping(headers));
    expect(plan.errors).toEqual([]);
    expect(runInvoiceImport(plan)).toMatchObject({ created: 3, errors: [] });
    const dates = getDb().query("SELECT payment_date FROM payments ORDER BY payment_date").all();
    expect(dates).toEqual([
      { payment_date: "2026-10-01" },
      { payment_date: "2026-10-31" },
      { payment_date: "2026-11-10" },
    ]);
    // Only the one with a date of its own counts: 40 days, 10 late.
    expect(getPaymentTimes({})).toEqual([{ ...acme(1, 40, 1, 10), customer_name: "Imported Co" }]);
  });
});

describe("the report", () => {
  test("the range is about the last payment, with both of its days", () => {
    workedExample();
    const range = (date_from?: string, date_to?: string) => getPaymentTimes({ date_from, date_to });
    expect(range("2026-10-21", "2026-11-30")).toEqual([acme(2, 40, 1, 30)]);
    expect(range("2026-10-22", "2026-11-30")).toEqual([acme(1, 60, 1, 30)]);
    expect(range("2026-10-21", "2026-11-29")).toEqual([acme(1, 20, 0, null)]);
    // The first half of the second invoice, paid on 31 October, is not its last payment.
    expect(range("2026-10-31", "2026-10-31")).toEqual([]);
    expect(range("2026-11-30")).toEqual([acme(1, 60, 1, 30)]);
    expect(range(undefined, "2026-10-21")).toEqual([acme(1, 20, 0, null)]);
    expect(range("", "")).toEqual([acme(2, 40, 1, 30)]);
  });

  test("the customers who pay latest come first, and two with one name stay apart", () => {
    const paidOn = (name: string, day: string) =>
      pay(sentInvoice("2026-10-01", "2026-10-31", { customer: createCustomer({ name }).id }), day);
    paidOn("Early", "2026-10-06");
    paidOn("On the day", "2026-10-31");
    paidOn("Twin", "2026-11-05");
    paidOn("Twin", "2026-11-20");
    expect(getPaymentTimes({}).map((r) => [r.customer_name, r.days_to_pay, r.days_late])).toEqual([
      ["Twin", 50, 20],
      ["Twin", 35, 5],
      ["On the day", 30, null],
      ["Early", 5, null],
    ]);
  });

  test("the CSV has the rows of the page, in the same range", async () => {
    workedExample();
    const early = createCustomer({ name: "Early, Inc." }).id;
    pay(sentInvoice("2026-10-01", "2026-10-31", { customer: early }), "2026-10-06");
    const app = createApp();
    const get = async (path: string) => {
      const res = await app.request(`/api/v1/reports/${path}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res.status).toBe(200);
      return res.text();
    };
    expect(JSON.parse(await get("payment-times"))).toEqual({
      success: true,
      data: [acme(2, 40, 1, 30), { ...acme(1, 5, 0, null), customer_name: "Early, Inc." }],
    });
    const header = "Customer,Paid Invoices,Average Days to Pay,Paid Late,Average Days Late";
    expect((await get("payment-times/csv")).split("\r\n")).toEqual([
      header,
      "Acme,2,40,1,30",
      '"Early, Inc.",1,5,0,',
    ]);
    const november = "?date_from=2026-11-01&date_to=2026-11-30";
    expect(JSON.parse(await get(`payment-times${november}`)).data).toEqual([acme(1, 60, 1, 30)]);
    expect((await get(`payment-times/csv${november}`)).split("\r\n")).toEqual([
      header,
      "Acme,1,60,1,30",
    ]);
  });
});
