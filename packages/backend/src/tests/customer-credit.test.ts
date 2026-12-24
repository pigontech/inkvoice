// A payment by credit moves credit the customer has to an invoice. It is not
// money: the statement, the credit that is left, revenue and the files for the
// accountant do not take it for a payment that came in.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer, getCustomer } from "../services/customer.service";
import {
  createCreditNote,
  createInvoice,
  deleteInvoice,
  finaliseForSending,
  getInvoice,
  markComplete,
  voidInvoice,
} from "../services/invoice.service";
import { deletePayment, recordPayment } from "../services/payment.service";
import { getRevenueByCustomer } from "../services/report.service";
import { updateSettings } from "../services/settings.service";
import { buildStatementData } from "../services/statement.service";
import { lastFullPeriod, statementScheduleStatus } from "../services/statement-schedule.service";
import { writeOffInvoice } from "../services/write-off.service";
import { todayIso } from "../utils/date";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-customer-credit.db";
let app: Hono;
let token: string;
let customerId: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "customercreditpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  updateSettings({ currency: "EUR" });
  app = createApp();
  const login = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "customercreditpass" }),
  });
  token = ((await login.json()) as { data: { token: string } }).data.token;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

let customers = 0;
beforeEach(() => {
  customers += 1;
  customerId = createCustomer({ name: `Customer ${customers}`, email: "a@client.example" }).id;
});

/** A sent invoice of the customer. */
function invoice(
  issue_date: string,
  total: number,
  extra: Partial<Parameters<typeof createInvoice>[0]> = {},
) {
  const { id } = createInvoice({
    customer_id: customerId,
    issue_date,
    currency: "EUR",
    items: [{ description: "Work", quantity: 1, unit_price: total }],
    ...extra,
  });
  return finaliseForSending(id)!.id;
}

/** A sent credit note over a share of an invoice. */
function credit(invoiceId: string, issue_date: string, share = 1) {
  const [item] = getInvoice(invoiceId)!.items;
  const note = createCreditNote(invoiceId, { items: [{ item_id: item.id, quantity: share }] });
  if (!note.success) throw new Error(note.error);
  getDb().run("UPDATE invoices SET issue_date = ? WHERE id = ?", [issue_date, note.data.id]);
  return finaliseForSending(note.data.id)!.id;
}

function pay(invoiceId: string, payment_date: string, amount: number, method = "bank_transfer") {
  const result = recordPayment(invoiceId, { amount, payment_date, method });
  if (!result.success) throw new Error(result.error);
  return result.data.id;
}

const statement = (from = "2026-01-01", to = "2026-12-31") =>
  buildStatementData(customerId, from, to)!;
const closing = (to?: string) =>
  Math.round(statement("2026-01-01", to).closing_balance_raw * 100) / 100;
/** What each line says it is and what it takes off or puts on, as plain numbers. */
const lines = (from?: string, to?: string) =>
  statement(from, to).lines.map((l) => {
    const amount = Number((l.charge || l.credit).replace(/[^\d.]/g, ""));
    return `${l.raw_date.slice(5)} ${l.description} ${l.charge ? amount : -amount}`;
  });
const available = () => getCustomer(customerId)!.available_credit;

/** 119 paid and credited in full, so the customer has 119. */
function hasCredit() {
  const id = invoice("2026-03-01", 119);
  pay(id, "2026-03-05", 119);
  credit(id, "2026-03-10");
  return id;
}

describe("the statement", () => {
  test("a payment by credit does not take the credit off a second time", () => {
    hasCredit();
    expect(available()).toBe(119);
    const next = invoice("2026-04-01", 200);
    pay(next, "2026-04-02", 119, "credit");
    expect(getInvoice(next)!).toMatchObject({ open_amount: 81, status: "partially_paid" });
    expect(closing()).toBe(81);
    expect(lines()).toEqual([
      "03-01 Invoice 119",
      "03-05 Payment -119",
      "03-10 Credit note -119",
      "04-01 Invoice 200",
    ]);
    expect(available()).toBe(0);
    pay(next, "2026-04-20", 81);
    expect(closing()).toBe(0);
    expect(getInvoice(next)!.status).toBe("paid");
  });

  test("covered in part, its line shows the part that is not", () => {
    hasCredit();
    const next = invoice("2026-04-01", 200);
    pay(next, "2026-04-02", 150, "credit");
    expect(lines("2026-04-01")).toEqual(["04-01 Invoice 200", "04-02 Payment -31"]);
    expect(closing()).toBe(50);
    expect(available()).toBe(0);
  });

  test("without a source it lowers the balance, and credit that comes later is new", () => {
    const next = invoice("2026-02-01", 200);
    pay(next, "2026-02-02", 119, "credit");
    expect(closing()).toBe(81);
    expect(lines()).toEqual(["02-01 Invoice 200", "02-02 Payment -119"]);
    hasCredit();
    expect(available()).toBe(119);
    expect(closing()).toBe(81 - 119);
    // The first statement still says what it said.
    expect(closing("2026-02-28")).toBe(81);
  });

  test("a credit note of the same day comes first, a later one does not", () => {
    const id = invoice("2026-03-01", 100);
    pay(id, "2026-03-05", 100);
    const next = invoice("2026-03-02", 100);
    pay(next, "2026-03-10", 100, "credit");
    const note = credit(id, "2026-03-10");
    expect(closing()).toBe(0);
    getDb().run("UPDATE invoices SET issue_date = '2026-03-11' WHERE id = ?", [note]);
    expect(closing()).toBe(-100);
    expect(available()).toBe(100);
  });

  test("the credit of an overpayment is used the same way, and what is left stays", () => {
    pay(invoice("2026-03-01", 100), "2026-03-05", 160);
    expect(available()).toBe(60);
    pay(invoice("2026-04-01", 100), "2026-04-02", 45, "credit");
    expect(available()).toBe(15);
    expect(closing()).toBe(100 - 60);
    expect(lines("2026-04-01")).toEqual(["04-01 Invoice 100"]);
  });

  test("a period starts with what the last one ended with, and its aging adds up", () => {
    hasCredit();
    const next = invoice("2026-04-01", 200, { due_date: "2026-04-10" });
    pay(next, "2026-04-02", 150, "credit");
    pay(invoice("2026-05-01", 10), "2026-05-01", 30);
    const months = ["03", "04", "05", "06"].map((m) => statement(`2026-${m}-01`, `2026-${m}-30`));
    expect(months.map((s) => s.closing_balance_raw)).toEqual([-119, 50, 30, 30]);
    expect(months.slice(1).map((s) => s.opening_balance_raw)).toEqual([-119, 50, 30]);
    for (const { aging, closing_balance_raw } of months) {
      expect(aging.reduce((sum, bucket) => sum + bucket.raw, 0)).toBeCloseTo(closing_balance_raw);
    }
    expect(months[2]!.aging.map((bucket) => bucket.raw)).toEqual([-20, 0, 50, 0, 0]);
  });

  test("what an invoice was paid before its date is no credit for another one", () => {
    pay(invoice("2026-05-01", 50), "2026-03-01", 50);
    expect(available()).toBe(0);
    pay(invoice("2026-04-01", 100), "2026-04-02", 50, "credit");
    expect(lines("2026-04-01")).toEqual([
      "04-01 Invoice 100",
      "04-02 Payment -50",
      "05-01 Invoice 50",
    ]);
    expect(closing()).toBe(50);
    // What is paid beyond that one is.
    pay(invoice("2026-05-02", 50), "2026-03-01", 70);
    expect(available()).toBe(0);
    expect(closing()).toBe(50);
  });

  test("goes by the base currency", () => {
    const id = invoice("2026-03-01", 100, { currency: "USD", exchange_rate: 0.5 });
    pay(id, "2026-03-05", 100);
    credit(id, "2026-03-10");
    expect(available()).toBe(50);
    pay(invoice("2026-04-01", 80), "2026-04-02", 60, "credit");
    expect(lines("2026-04-01")).toEqual(["04-01 Invoice 80", "04-02 Payment -10"]);
    expect(closing()).toBe(20);
  });
});

describe("available credit", () => {
  test("is none while the invoice needs its credit note, and the rest when it needs a part", () => {
    const id = invoice("2026-03-01", 100);
    credit(id, "2026-03-10", 0.7);
    expect(available()).toBe(0);
    pay(id, "2026-03-12", 80);
    expect(available()).toBe(50);
  });

  test("a credit note without an invoice counts in full, or with one that is gone", () => {
    invoice("2026-03-01", -40, { type: "credit_note" });
    expect(available()).toBe(40);
    const [voided, trashed] = [invoice("2026-03-02", 100), invoice("2026-03-03", 100)];
    credit(voided, "2026-03-10", 0.3);
    credit(trashed, "2026-03-10", 0.2);
    expect(available()).toBe(40);
    voidInvoice(voided);
    deleteInvoice(trashed);
    expect(available()).toBe(90);
    expect(closing()).toBe(-90);
  });

  test("a draft, voided or deleted credit note is none, and a use without it is not covered", () => {
    const id = invoice("2026-03-01", 100);
    pay(id, "2026-03-05", 100);
    const note = credit(id, "2026-03-10");
    const used = pay(invoice("2026-04-01", 100), "2026-04-02", 100, "credit");
    expect([available(), closing()]).toEqual([0, 0]);
    voidInvoice(note);
    expect([available(), closing()]).toEqual([0, 0]);
    expect(lines("2026-04-01")).toEqual(["04-01 Invoice 100", "04-02 Payment -100"]);
    const second = credit(id, "2026-04-05");
    expect(available()).toBe(100);
    deleteInvoice(second);
    expect(available()).toBe(0);
    const { invoice_id } = getDb()
      .query("SELECT invoice_id FROM payments WHERE id = ?")
      .get(used) as { invoice_id: string };
    deletePayment(invoice_id, used);
    expect(closing()).toBe(100);
  });

  test("a use dated later is taken off already", () => {
    hasCredit();
    pay(invoice("2026-04-01", 200), "2099-01-01", 100, "credit");
    expect(available()).toBe(19);
  });
});

describe("an early-payment discount is no credit", () => {
  const DISCOUNT = {
    cash_discount_type: "percentage",
    cash_discount_value: 2,
    cash_discount_days: 14,
  };
  /** 100, settled with 98 and a discount of 2. */
  function settled(extra = {}) {
    const id = invoice("2026-03-01", 100, { ...DISCOUNT, ...extra } as object);
    const paid = recordPayment(id, {
      amount: 98,
      payment_date: "2026-03-05",
      apply_cash_discount: true,
    });
    if (!paid.success) throw new Error(paid.error);
    return id;
  }

  test("credited in full, the customer has what was paid", () => {
    credit(settled(), "2026-03-10");
    expect(available()).toBe(98);
    expect(closing()).toBe(-98);
    expect(lines()).toEqual([
      "03-01 Invoice 100",
      "03-05 Payment -98",
      "03-05 Early payment discount -2",
      "03-10 Credit note -100",
      "03-10 Early payment discount 2",
    ]);
    // Until the credit note, the discount stands.
    expect(closing("2026-03-09")).toBe(0);
    const { opening_balance_raw, aging, aging_total_raw } = statement("2026-03-10");
    expect([opening_balance_raw, aging_total_raw]).toEqual([0, -98]);
    expect(aging.reduce((sum, bucket) => sum + bucket.raw, 0)).toBe(-98);

    // All of it used, nothing is left over.
    const next = invoice("2026-04-01", 98);
    pay(next, "2026-04-02", 98, "credit");
    expect([available(), closing()]).toEqual([0, 0]);
  });

  test("credited in part it stands, as far as something is left of the invoice", () => {
    const id = settled();
    const notes = [credit(id, "2026-03-10", 0.5)];
    expect([available(), closing()]).toEqual([50, -50]);
    notes.push(credit(id, "2026-03-11", 0.49));
    expect([available(), closing()]).toEqual([98, -98]);
    notes.push(credit(id, "2026-03-12", 0.01));
    expect([available(), closing()]).toEqual([98, -98]);
    expect(lines("2026-03-10")).toEqual([
      "03-10 Credit note -50",
      "03-11 Credit note -49",
      "03-11 Early payment discount 1",
      "03-12 Credit note -1",
      "03-12 Early payment discount 1",
    ]);
    voidInvoice(notes[0]!);
    expect([available(), closing()]).toEqual([50, -50]);
  });

  test("a credit note from before the limit, over more than the invoice, gives the rest as credit", () => {
    const { id } = createInvoice({
      customer_id: customerId,
      issue_date: "2026-03-10",
      currency: "EUR",
      type: "credit_note",
      reference_invoice_id: settled(),
      items: [{ description: "Work", quantity: 1, unit_price: -120 }],
    });
    getDb().run("UPDATE invoices SET status = 'sent' WHERE id = ?", [id]);
    expect([available(), closing()]).toEqual([118, -118]);
  });

  test("goes by the base currency, and by the later of the two when the credit note is older", () => {
    const id = settled({ currency: "USD", exchange_rate: 0.5 });
    credit(id, "2026-03-02");
    expect([available(), closing()]).toEqual([49, -49]);
    expect(lines("2026-03-05")).toEqual([
      "03-05 Payment ($98.00) -49",
      "03-05 Early payment discount ($2.00) -1",
      "03-05 Early payment discount ($2.00) 1",
    ]);
  });

  test("a small difference written off goes with the credit note, also on a complete invoice", () => {
    for (const complete of [false, true]) {
      const id = invoice("2026-03-01", 100);
      pay(id, "2026-03-05", 98);
      writeOffInvoice(id, { kind: "small_difference" }, { name: "Test" });
      if (complete) markComplete(id);
      credit(id, "2026-03-10");
    }
    expect([available(), closing()]).toEqual([196, -196]);
  });
});

describe("who gets a statement on their own", () => {
  const { from, to } = lastFullPeriod("monthly", todayIso());
  const reached = (filter: string) =>
    statementScheduleStatus({
      statement_auto_frequency: "monthly",
      statement_auto_filter: filter,
      statement_auto_day: "1",
    }).preview.customers;

  test("goes by the balance the statement ends with", () => {
    const before = reached("open");
    const id = invoice(from, 119);
    pay(id, from, 119);
    credit(id, from);
    const next = invoice(from, 200);
    pay(next, from, 119, "credit");
    expect(buildStatementData(customerId, from, to)!.closing_balance_raw).toBe(81);
    expect(reached("open")).toBe(before + 1);
    // With credit for more than what is open there is nothing to ask for.
    invoice(from, -100, { type: "credit_note" });
    expect(buildStatementData(customerId, from, to)!.closing_balance_raw).toBe(-19);
    expect(reached("open")).toBe(before);
  });

  test("a discount the credit note takes back is no reason to leave one out", () => {
    const before = reached("open");
    const id = invoice(from, 100, {
      cash_discount_type: "percentage",
      cash_discount_value: 2,
      cash_discount_days: 14,
    });
    recordPayment(id, { amount: 98, payment_date: from, apply_cash_discount: true });
    credit(id, from);
    const next = invoice(from, 99);
    expect(buildStatementData(customerId, from, to)!.closing_balance_raw).toBe(1);
    expect(reached("open")).toBe(before + 1);
    voidInvoice(next);
    invoice(from, 98);
    expect(buildStatementData(customerId, from, to)!.closing_balance_raw).toBe(0);
    expect(reached("open")).toBe(before);
  });

  test("a payment by credit is no activity of its own", () => {
    const before = reached("activity");
    hasCredit();
    const next = invoice("2026-04-01", 200);
    pay(next, from, 119, "credit");
    expect(reached("activity")).toBe(before);
    pay(next, from, 1);
    expect(reached("activity")).toBe(before + 1);
  });
});

describe("what came in", () => {
  test("revenue by customer and on the customer's page counts the money once", () => {
    const range = { date_from: "2026-01-01", date_to: "2026-12-31" };
    hasCredit();
    const next = invoice("2026-04-01", 200);
    pay(next, "2026-04-02", 119, "credit");
    pay(next, "2026-04-03", 81);
    const { name, total_revenue } = getCustomer(customerId)!;
    expect(total_revenue).toBe(200);
    expect(getRevenueByCustomer(range).find((r) => r.customer_name === name)).toEqual({
      customer_name: name,
      invoice_count: 2,
      total_revenue: 200,
      average_invoice: 100,
    });
  });

  test("the files for the accountant have no payment by credit", async () => {
    hasCredit();
    const next = invoice("2026-04-01", 200);
    pay(next, "2026-04-02", 119, "credit");
    pay(next, "2026-04-03", 81);
    const number = getInvoice(next)!.invoice_number;
    const file = async (path: string) => {
      const res = await app.request(`/api/v1/reports/accounting-export/${path}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res.status).toBe(200);
      return (await res.text()).split("\n").filter((line) => line.includes(number));
    };
    const year = "dataset=payments&date_from=2026-01-01&date_to=2026-12-31";
    for (const format of ["quickbooks", "xero"]) {
      const rows = await file(`csv?${year}&format=${format}`);
      expect(rows.length).toBe(1);
      expect(rows[0]).toContain("81");
    }
    const datev = await file(`datev?${year}&consultant_number=29098&client_number=55003`);
    expect(datev.length).toBe(1);
    expect(datev[0]).toStartWith("81,00;");
  });
});
