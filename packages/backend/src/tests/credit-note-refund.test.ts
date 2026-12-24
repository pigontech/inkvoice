// Money that goes back to the customer for a credit note is on record once the
// credit note is marked as paid: how much, and when. The statement, revenue and
// the files for the accountant have it.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { getPaymentExportRows } from "../services/accounting-export.service";
import { createCustomer, getCustomer, updateCustomer } from "../services/customer.service";
import {
  createCreditNote,
  createInvoice,
  deleteInvoice,
  finaliseForSending,
  getInvoice,
  markComplete,
  publishInvoice,
  restoreInvoice,
  voidInvoice,
} from "../services/invoice.service";
import { recordPayment } from "../services/payment.service";
import { getRevenueByCustomer } from "../services/report.service";
import { updateSettings } from "../services/settings.service";
import { buildStatementData } from "../services/statement.service";
import { lastFullPeriod, statementScheduleStatus } from "../services/statement-schedule.service";
import { todayIso, toIsoDate } from "../utils/date";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-credit-note-refund.db";
let app: Hono;
let token: string;
let customerId: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "creditnoterefundpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  updateSettings({ currency: "EUR" });
  app = createApp();
  token = (
    await call("POST", "/auth/login", { username: "admin", password: "creditnoterefundpass" })
  ).data.token;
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

async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, ...((await res.json()) as any) };
}

const daysAgo = (n: number) => toIsoDate(new Date(Date.now() - n * 24 * 60 * 60 * 1000));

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

/** An invoice of 119, paid and credited in full; returns the credit note. */
function credited() {
  const id = invoice("2026-03-01", 119);
  pay(id, "2026-03-05", 119);
  return credit(id, "2026-03-10");
}

const markPaid = (id: string, body?: unknown) => call("POST", `/invoices/${id}/mark-paid`, body);
const refund = (id: string) => {
  const { status, refunded_amount, refunded_on, refundable_amount } = getInvoice(id)!;
  return { status, refunded_amount, refunded_on, refundable_amount };
};
/** Up to today, because a refund without a day is recorded today. */
const statement = (from = "2026-01-01", to = todayIso()) =>
  buildStatementData(customerId, from, to)!;
const closing = () => statement().closing_balance_raw;
const available = () => getCustomer(customerId)!.available_credit;

describe("marking a credit note as paid", () => {
  test("records what goes back, on today or the day given", async () => {
    const [first, second] = [credited(), credited()];
    expect(refund(first)).toEqual({
      status: "sent",
      refunded_amount: 0,
      refunded_on: null,
      refundable_amount: 119,
    });
    const paid = await markPaid(first);
    expect(paid.status).toBe(200);
    expect(paid.data).toMatchObject({
      status: "paid",
      refunded_amount: 119,
      refunded_on: todayIso(),
      refundable_amount: 0,
    });
    await markPaid(second, { refunded_on: "2026-03-12" });
    expect(refund(second)).toMatchObject({ refunded_amount: 119, refunded_on: "2026-03-12" });
    expect([available(), closing()]).toEqual([0, 0]);
  });

  test("how it goes back is kept until the refund is undone, and is in the files", async () => {
    const note = credited();
    const number = getInvoice(note)!.invoice_number;
    for (const refund_method of ["credit", "paypal"]) {
      expect((await markPaid(note, { refund_method })).status).toBe(400);
    }
    const paid = await markPaid(note, { refunded_on: "2026-03-12", refund_method: "card" });
    expect(paid.data.refund_method).toBe("card");
    const row = getPaymentExportRows({}).find((r) => r.invoice_number === number);
    expect(row).toMatchObject({ kind: "refund", amount: -119, method: "card" });
    await call("DELETE", `/invoices/${note}/refund`);
    expect(getInvoice(note)!.refund_method).toBeNull();
    await markPaid(note);
    expect(getInvoice(note)!.refund_method).toBeNull();
    expect((await markPaid(invoice("2026-03-01", 1), { refund_method: "card" })).status).toBe(400);
  });

  test("nothing goes back when the invoice needed the credit note", async () => {
    const id = invoice("2026-03-01", 100);
    const note = credit(id, "2026-03-10");
    expect(refund(note).refundable_amount).toBe(0);
    await markPaid(note, { refunded_on: "2026-03-12" });
    expect(refund(note)).toEqual({
      status: "paid",
      refunded_amount: 0,
      refunded_on: null,
      refundable_amount: 0,
    });
  });

  test("a part when the invoice needed a part", async () => {
    const part = invoice("2026-03-01", 100);
    pay(part, "2026-03-05", 70);
    const note = credit(part, "2026-03-10", 0.6);
    expect(refund(note).refundable_amount).toBe(30);
    await markPaid(note);
    expect(refund(note).refunded_amount).toBe(30);
    expect(closing()).toBe(0);
  });

  test("an early-payment discount does not go back", async () => {
    const id = invoice("2026-03-01", 100, {
      cash_discount_type: "percentage",
      cash_discount_value: 2,
      cash_discount_days: 14,
    });
    recordPayment(id, { amount: 98, payment_date: "2026-03-05", apply_cash_discount: true });
    const notes = [credit(id, "2026-03-10", 0.6), credit(id, "2026-03-11", 0.4)];
    await markPaid(notes[0]!);
    expect(refund(notes[1]!).refundable_amount).toBe(38);
    await markPaid(notes[1]!);
    expect(notes.map((note) => refund(note).refunded_amount)).toEqual([60, 38]);
    expect([available(), closing(), getCustomer(customerId)!.total_revenue]).toEqual([0, 0, 0]);
  });

  test("not what was used on another invoice", async () => {
    const [note, used] = [credited(), credited()];
    pay(invoice("2026-04-01", 500), "2026-04-02", 180, "credit");
    expect(refund(note).refundable_amount).toBe(58);
    await markPaid(note);
    expect(refund(note).refunded_amount).toBe(58);
    expect(refund(used).refundable_amount).toBe(0);
    await markPaid(used);
    expect(refund(used)).toMatchObject({ status: "paid", refunded_amount: 0, refunded_on: null });
    expect(closing()).toBe(320);
  });

  test("two credit notes of one invoice share what it has too much", async () => {
    const id = invoice("2026-03-01", 100);
    pay(id, "2026-03-05", 50);
    // The customer has more credit from somewhere else, which is not theirs to take.
    pay(invoice("2026-03-01", 10), "2026-03-05", 200);
    const notes = [credit(id, "2026-03-10", 0.4), credit(id, "2026-03-11", 0.6)];
    expect(notes.map((note) => refund(note).refundable_amount)).toEqual([40, 50]);
    await markPaid(notes[0]!);
    expect(refund(notes[1]!).refundable_amount).toBe(10);
    await markPaid(notes[1]!);
    expect(notes.map((note) => refund(note).refunded_amount)).toEqual([40, 10]);
    expect(available()).toBe(190);
  });

  test("one without an invoice, or with one that is voided, goes back in full", async () => {
    const loose = invoice("2026-03-01", -40, { type: "credit_note" });
    const voided = invoice("2026-03-01", 100);
    const note = credit(voided, "2026-03-10", 0.3);
    voidInvoice(voided);
    expect([loose, note].map((id) => refund(id).refundable_amount)).toEqual([40, 30]);
    await markPaid(loose);
    await markPaid(note);
    expect([available(), closing()]).toEqual([0, 0]);
  });

  test("in the currency of the credit note", async () => {
    const dollars = invoice("2026-03-01", 99.99, { currency: "USD", exchange_rate: 0.9137 });
    pay(dollars, "2026-03-05", 99.99);
    const yen = invoice("2026-03-01", 100, { currency: "JPY", exchange_rate: 0.00625 });
    pay(yen, "2026-03-05", 100);
    const notes = [credit(dollars, "2026-03-10"), credit(yen, "2026-03-10")];
    for (const note of notes) await markPaid(note);
    expect(notes.map((note) => refund(note).refunded_amount)).toEqual([99.99, 100]);
    expect(closing()).toBeCloseTo(0, 6);
  });

  test("many at once record the same", async () => {
    const [first, second] = [credited(), credited()];
    const open = invoice("2026-04-01", 50);
    pay(open, "2026-04-02", 50, "credit");
    const res = await call("POST", "/invoices/batch", {
      ids: [first, second],
      action: "mark-paid",
    });
    expect(res.data).toMatchObject({ succeeded: 2, failed: 0 });
    expect([refund(first), refund(second)]).toMatchObject([
      { refunded_amount: 119, refunded_on: todayIso() },
      { refunded_amount: 69, refunded_on: todayIso() },
    ]);
    expect(closing()).toBe(0);
  });

  test("one dated tomorrow goes back tomorrow", async () => {
    const id = invoice("2026-03-01", 60);
    pay(id, "2026-03-05", 60);
    const note = credit(id, daysAgo(-1));
    expect(refund(note).refundable_amount).toBe(60);
    await markPaid(note);
    expect(refund(note)).toMatchObject({ refunded_amount: 60, refunded_on: daysAgo(-1) });
  });

  test("the day has to fit", async () => {
    const note = credited();
    const refused = async (refunded_on: unknown, id = note) => {
      const res = await markPaid(id, { refunded_on });
      expect(res.status).toBe(400);
      return JSON.stringify(res);
    };
    await refused("2026-02-30");
    await refused("yesterday");
    expect(await refused("2026-03-09")).toContain("before the credit note");
    expect(await refused("2099-01-01")).toContain("in the future");
    expect(await refused("2026-03-12", invoice("2026-03-01", 10))).toContain("credit note");
    // The money came in on the 20th, so it did not go back before.
    const late = invoice("2026-03-01", 80);
    const early = credit(late, "2026-03-02");
    pay(late, "2026-03-20", 80);
    expect(await refused("2026-03-03", early)).toContain("less credit than what goes back");
    expect(refund(early)).toMatchObject({ status: "sent", refunded_amount: 0 });
    await markPaid(early, { refunded_on: "2026-03-20" });
    expect(refund(early)).toMatchObject({ refunded_amount: 80, refunded_on: "2026-03-20" });
    expect(refund(note).refundable_amount).toBe(119);
  });
});

describe("undoing a refund", () => {
  const undo = (id: string) => call("DELETE", `/invoices/${id}/refund`);

  test("the credit note is open again, and the customer has the credit", async () => {
    const id = invoice("2026-03-01", 119);
    pay(id, "2026-03-05", 119);
    markComplete(id);
    const note = credit(id, "2026-03-10");
    const before = [getInvoice(id), getInvoice(note)];
    for (const complete of [false, true]) {
      await markPaid(note, { refunded_on: "2026-03-12" });
      if (complete) markComplete(note);
      expect([available(), closing()]).toEqual([0, 0]);
      const undone = await undo(note);
      expect(undone.status).toBe(200);
      expect(undone.data).toMatchObject({ id: note, status: "sent", refundable_amount: 119 });
      const now = [getInvoice(id), getInvoice(note)];
      for (const doc of [...before, ...now]) doc!.updated_at = "";
      expect(now).toEqual(before);
      expect([available(), closing()]).toEqual([119, -119]);
    }
    const entries = getDb()
      .query(
        `SELECT user_name, metadata FROM activity_log
         WHERE action = 'refund_undone' AND resource_type = 'invoice' AND resource_id = ?`,
      )
      .all(note) as { user_name: string; metadata: string }[];
    expect(entries.map((e) => [e.user_name, JSON.parse(e.metadata)])).toEqual(
      Array(2).fill([
        "admin",
        { invoice_number: before[1]!.invoice_number, amount: 119, currency: "EUR" },
      ]),
    );
  });

  test("only where one is recorded", async () => {
    const id = invoice("2026-03-01", 100);
    const needed = credit(id, "2026-03-10");
    await markPaid(needed);
    const open = credited();
    for (const doc of [id, needed, open]) {
      expect(await undo(doc)).toMatchObject({
        status: 400,
        error: "No refund is recorded on this document",
      });
    }
    const deleted = credited();
    await markPaid(deleted);
    deleteInvoice(deleted);
    expect((await undo(deleted)).status).toBe(409);
    expect((await undo("none")).status).toBe(404);
    expect(refund(deleted)).toMatchObject({ status: "paid", refunded_amount: 119 });
  });

  test("needs the permission to update invoices", async () => {
    const note = credited();
    await markPaid(note);
    const undoAs = async (username: string, action: string) => {
      const password = "Passw0rd!long";
      const { data } = await call("POST", "/users", { username, password });
      await call("PUT", `/users/${data.id}/permissions`, {
        permissions: ["read", action].map((action) => ({ resource: "invoices", action })),
      });
      const login = await call("POST", "/auth/login", { username, password });
      const res = await app.request(`/api/v1/invoices/${note}/refund`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${login.data.token}` },
      });
      return res.status;
    };
    expect(await undoAs("voider", "void")).toBe(403);
    expect(refund(note).refunded_amount).toBe(119);
    expect(await undoAs("editor", "update")).toBe(200);
  });
});

describe("a credit note that was paid back", () => {
  test("is voided only after the refund is undone", async () => {
    const note = credited();
    const needed = credit(invoice("2026-03-01", 100), "2026-03-10");
    for (const id of [note, needed]) await markPaid(id);
    for (const complete of [false, true]) {
      if (complete) markComplete(note);
      const refused = await call("POST", `/invoices/${note}/void`);
      expect(refused.status).toBe(400);
      expect(refused.error).toContain("Undo the refund first");
    }
    // One where nothing went back can be voided.
    const { data } = await call("POST", "/invoices/batch", { ids: [note, needed], action: "void" });
    expect(data).toMatchObject({ succeeded: 1, failed: 1, errors: [{ id: note }] });
    expect(data.errors[0].reason).toContain("Undo the refund first");
    expect(getInvoice(needed)!.status).toBe("voided");
    expect(refund(note)).toMatchObject({ status: "complete", refunded_amount: 119 });

    await call("DELETE", `/invoices/${note}/refund`);
    expect((await call("POST", `/invoices/${note}/void`)).data).toMatchObject({
      status: "voided",
      refunded_amount: 0,
    });
  });
});

describe("a payment for a credit note", () => {
  test("is refused with what to do instead", async () => {
    const note = credited();
    const res = await call("POST", `/invoices/${note}/payments`, {
      amount: 119,
      payment_date: "2026-03-12",
      method: "bank_transfer",
    });
    expect(res.status).toBe(400);
    expect(res.error).toContain("Mark it as paid");
    expect(refund(note)).toMatchObject({ status: "sent", refundable_amount: 119 });
  });

  test("that is there from before is no money that came in", async () => {
    const note = credited();
    getDb().run(
      "INSERT INTO payments (id, invoice_id, amount, payment_date) VALUES (?, ?, 119, '2026-03-12')",
      [`old-${note}`, note],
    );
    getDb().run(
      `UPDATE invoices SET status = 'paid', amount_paid = 119, refunded_amount = 119,
         refunded_on = '2026-03-12' WHERE id = ?`,
      [note],
    );
    expect(statement("2026-03-11").lines.map((l) => [l.description, l.charge, l.credit])).toEqual([
      ["Refund", "€119.00", ""],
    ]);
    expect([available(), closing()]).toEqual([0, 0]);
    expect(getCustomer(customerId)!.total_revenue).toBe(0);
    // Without it the credit note is open again, and nothing went back.
    await call("DELETE", `/invoices/${note}/payments/old-${note}`);
    expect(refund(note)).toEqual({
      status: "sent",
      refunded_amount: 0,
      refunded_on: null,
      refundable_amount: 119,
    });
  });
});

describe("where a refund shows", () => {
  test("the statement has it as a charge on its day", async () => {
    const note = credited();
    await markPaid(note, { refunded_on: "2026-04-05" });
    const { lines } = statement();
    const number = getInvoice(note)!.invoice_number;
    expect(lines.at(-1)).toEqual({
      raw_date: "2026-04-05",
      date: expect.any(String),
      reference: number,
      description: "Refund",
      charge: "€119.00",
      credit: "",
      balance: "€0.00",
    });
    expect(statement("2026-03-01", "2026-04-04").closing_balance_raw).toBe(-119);
    expect(statement("2026-04-06").opening_balance_raw).toBe(0);
    for (const [language, word] of [
      ["tr", "Geri ödeme"],
      ["es", "Reembolso"],
      ["de", "Rückerstattung"],
      ["fr", "Remboursement"],
    ]) {
      updateCustomer(customerId, { ...getCustomer(customerId)!, language });
      expect(statement().lines.at(-1)!.description).toBe(word!);
    }
  });

  test("one of a deleted credit note does not count until it is restored", async () => {
    const note = credited();
    const number = getInvoice(note)!.invoice_number;
    await markPaid(note, { refunded_on: "2026-04-05" });
    const everywhere = () => [
      available(),
      closing(),
      getCustomer(customerId)!.total_revenue,
      statement().lines.filter((line) => line.raw_date === "2026-04-05").length,
      getPaymentExportRows({ date_from: "2026-04-05", date_to: "2026-04-05" }).filter(
        (row) => row.invoice_number === number,
      ).length,
    ];
    const before = everywhere();
    expect(before).toEqual([0, 0, 0, 1, 1]);
    deleteInvoice(note);
    expect(everywhere()).toEqual([0, 0, 119, 0, 0]);
    restoreInvoice(note);
    expect(everywhere()).toEqual(before);
    expect(refund(note)).toMatchObject({ status: "paid", refunded_amount: 119 });
  });

  test("automatic statements go by it", async () => {
    const { from, to } = lastFullPeriod("monthly", todayIso());
    const reached = (filter: string) =>
      statementScheduleStatus({
        statement_auto_frequency: "monthly",
        statement_auto_filter: filter,
        statement_auto_day: "1",
      }).preview.customers;
    const before = [reached("open"), reached("activity")];
    const note = credited();
    invoice("2026-04-01", 60);
    expect([reached("open"), reached("activity")]).toEqual(before);
    await markPaid(note, { refunded_on: from });
    expect(statement("2026-01-01", to).closing_balance_raw).toBe(60);
    expect([reached("open"), reached("activity")]).toEqual([before[0]! + 1, before[1]! + 1]);
  });

  test("revenue by customer and on the customer's page is less, on the credit note's date", async () => {
    const id = invoice("2026-03-01", 119);
    pay(id, "2026-03-05", 119);
    await markPaid(credit(id, "2026-04-10", 0.5));
    const { name, total_revenue } = getCustomer(customerId)!;
    expect(total_revenue).toBe(59.5);
    const row = (range = {}) => getRevenueByCustomer(range).find((r) => r.customer_name === name);
    expect(row()).toEqual({
      customer_name: name,
      invoice_count: 1,
      total_revenue: 59.5,
      average_invoice: 59.5,
    });
    expect(row({ date_to: "2026-03-31" })).toMatchObject({ total_revenue: 119 });
    expect(row({ date_from: "2026-04-01" })).toEqual({
      customer_name: name,
      invoice_count: 0,
      total_revenue: -59.5,
      average_invoice: 0,
    });
  });

  test("the files for the accountant have the money going out", async () => {
    const note = credited();
    await markPaid(note, { refunded_on: "2026-04-05" });
    const number = getInvoice(note)!.invoice_number;
    const { name } = getCustomer(customerId)!;
    const file = async (path: string) => {
      const res = await app.request(`/api/v1/reports/accounting-export/${path}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res.status).toBe(200);
      return (await res.text()).split(/\r?\n/).filter((line) => line.includes(number));
    };
    const april = "dataset=payments&date_from=2026-04-01&date_to=2026-04-30";
    expect(await file(`csv?${april}&format=quickbooks`)).toEqual([
      `2026-04-05,${name} - Refund ${number},-119.00`,
    ]);
    expect(await file(`csv?${april}&format=xero`)).toEqual([
      `2026-04-05,-119.00,${name},Refund ${number},${number}`,
    ]);
    const [booking, ...more] = await file(
      `datev?${april}&consultant_number=29098&client_number=55003`,
    );
    expect(more).toEqual([]);
    expect(booking!.split(";").slice(0, 10)).toEqual([
      "119,00",
      '"H"',
      '"EUR"',
      "",
      "",
      "",
      "1200",
      "10000",
      "",
      "0504",
    ]);
  });

  test("not on the page the customer sees", async () => {
    const note = credited();
    const { share_token } = publishInvoice(note)!;
    const page = await call("GET", `/public/invoices/${share_token}`);
    expect(page.status).toBe(200);
    expect(Object.keys(page.data.invoice).filter((key) => key.startsWith("refund"))).toEqual([]);
  });
});

test("a credit note is not edited or duplicated like an invoice", async () => {
  const id = invoice(daysAgo(20), 100);
  const note = createCreditNote(id);
  if (!note.success) throw new Error(note.error);
  const path = `/invoices/${note.data.id}`;
  const body = (await call("GET", path)).data;
  // As GET returned it, with its negative prices, and as an invoice.
  const items = [{ description: "Work", quantity: 1, unit_price: 100 }];
  for (const changed of [body, { ...body, items }]) {
    expect(await call("PUT", path, changed)).toMatchObject({ status: 400, code: "CREDIT_NOTE" });
  }
  expect(await call("POST", `${path}/duplicate`)).toMatchObject({
    status: 400,
    code: "CREDIT_NOTE",
  });
  expect((await call("GET", path)).data).toEqual(body);
  expect((await call("POST", `/invoices/${id}/duplicate`)).status).toBe(201);
});
