// The list of bookings from bank files: what a file adds, what is recognised
// when it or one that overlaps is read again, what is suggested for a booking,
// what somebody does with it, and how long names and texts stay.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import type { CsvLayout } from "../plugins/camt-import/csv-statement";
import { importFile, lookAtFile } from "../plugins/camt-import/service";
import {
  bookTransaction,
  deleteFile,
  ignoreTransaction,
  type ListedTransaction,
  linkTransaction,
  listFiles,
  listTransactions,
  searchInvoices,
} from "../plugins/camt-import/transactions";
import { cleanUpPlugins } from "../plugins/clean-up";
import { runPluginMigrations } from "../plugins/runner";
import { setPluginEnabled } from "../plugins/settings";
import { createInvoice, finaliseForSending, getInvoice } from "../services/invoice.service";
import { deletePayment, listPayments, recordPayment } from "../services/payment.service";
import { getAllSettings, updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-bank-transactions.db";
let app: Hono;
let token: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "banktransactionstest";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  runPluginMigrations();
  await seed();
  app = createApp();
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "banktransactionstest" }),
  });
  token = ((await res.json()) as { data: { token: string } }).data.token;
  setPluginEnabled("camt-import", true);
});

afterAll(() => {
  resetEnvCache();
  closeDatabase();
  for (const s of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + s);
    } catch {}
  }
});

function customer(name: string): string {
  const id = crypto.randomBytes(16).toString("hex");
  getDb().run("INSERT INTO customers (id, name) VALUES (?, ?)", [id, name]);
  return id;
}

function invoice(
  customer_id: string,
  total: number,
  { currency = "EUR", due = "2026-10-15" } = {},
) {
  const draft = createInvoice({
    customer_id,
    issue_date: "2026-10-01",
    due_date: due,
    currency,
    items: [{ description: "Work", quantity: 1, unit_price: total }],
  });
  finaliseForSending(draft.id);
  getDb().run("UPDATE invoices SET status = 'sent' WHERE id = ?", [draft.id]);
  return getInvoice(draft.id)!;
}

type Row = [date: string, name: string, text: string, amount: string, balance?: string];

/** A bank's CSV with a balance beside the amount. */
const csv = (...rows: Row[]) =>
  new TextEncoder().encode(
    [
      "Date;Name;Description;Amount;Balance",
      ...rows.map(([d, n, t, a, b = "9999.99"]) => [d, n, t, a, b].join(";")),
    ].join("\n"),
  );
const LAYOUT: CsvLayout = {
  encoding: "utf-8",
  separator: ";",
  header: true,
  columns: { 0: "date", 1: "name", 2: "text", 3: "amount" },
  decimal: ".",
  date_order: "dmy",
  currency: "EUR",
};
const read = (file: Uint8Array, options = {}) =>
  importFile(file, { name: "bank.csv", layout: LAYOUT, ...options });

/** Everything in the list, or what has a text. */
const list = (text?: string): ListedTransaction[] =>
  listTransactions({ page: 1, limit: 100 }).items.filter(
    (item) => !text || item.texts.includes(text),
  );
const only = (text: string) => {
  const items = list(text);
  expect(items).toHaveLength(1);
  return items[0];
};
const BY = {};

describe("reading a file", () => {
  test("keeps what matches no invoice, and leaves out money that went out unless asked", () => {
    const file = csv(
      ["2026-10-02", "Kim Lee", "first file", "120.00"],
      ["2026-10-03", "Rent Ltd", "rent October", "-800.00"],
    );
    expect(read(file)).toMatchObject({ added: 1, outgoing: 1, rows: [{ status: "no_invoice" }] });
    expect(only("first file")).toMatchObject({
      date: "2026-10-02",
      amount: 120,
      currency: "EUR",
      name: "Kim Lee",
      state: "open",
      suggestion: null,
    });
    expect(list("rent October")).toEqual([]);

    expect(read(file, { outgoing: true })).toMatchObject({
      added: 1,
      outgoing: 1,
      known_outgoing: 0,
    });
    // The same file once more: nothing in it is new, also not what went out.
    expect(read(file, { outgoing: true })).toMatchObject({
      added: 0,
      outgoing: 1,
      known_outgoing: 1,
    });
    expect(only("rent October")).toMatchObject({ amount: -800, suggestion: null });
    expect(listTransactions({ page: 1, limit: 1 })).toMatchObject({
      total: 2,
      totalPages: 2,
      open: { in: 1, out: 1 },
    });
    expect(list("first file")).toHaveLength(1);
  });

  test("a file that leaves no line is remembered only by how it was read", () => {
    const file = new TextEncoder().encode("Tag;Wer;Wofür;Summe\n2026-10-03;Rent Ltd;rent;-9.00");
    const files = listFiles().length;
    expect(read(file, { name: "private.csv" })).toMatchObject({ outgoing: 1 });
    expect(listFiles()).toHaveLength(files);
    expect(getDb().query("SELECT 1 FROM bank_files WHERE name = 'private.csv'").get()).toBeNull();
    expect(lookAtFile(file).csv).toMatchObject({ remembered: true });
  });

  test("the same file, and one that overlaps with other balances, add nothing twice", () => {
    const known: Row = ["2026-10-04", "Ada", "overlap one", "10.00", "100.00"];
    const twin: Row = ["2026-10-04", "Ada", "twin", "20.00", "120.00"];
    const files = listFiles().length;
    expect(read(csv(known, twin, twin))).toMatchObject({ added: 3 });
    expect(read(csv(known, twin, twin))).toMatchObject({ added: 0 });
    expect(listFiles()).toHaveLength(files + 1);

    known[4] = twin[4] = "";
    const next: Row = ["2026-10-05", "Ada", "overlap two", "30.00"];
    expect(read(csv(next, known, twin, twin))).toMatchObject({ added: 1 });
    expect(list("twin")).toHaveLength(2);
    expect(only("overlap one").state).toBe("open");
  });

  test("a line that can't be read is reported with its number and not kept", () => {
    const { rows, added } = read(
      csv(["2026-10-06", "Ada", "broken", "12.x0"], ["2026-10-06", "Ada", "whole", "12.00"]),
    );
    expect(rows.map(({ status, position }) => [status, position])).toEqual([
      ["invalid", 2],
      ["no_invoice", 3],
    ]);
    expect(added).toBe(1);
    expect(list("broken")).toEqual([]);
  });

  test("a CSV has to be explained once, and is then remembered by its header row", () => {
    const file = (day: string) =>
      new TextEncoder().encode(`Day it was;What;How much\n${day};once;5,50\n`);
    expect(() => importFile(file("03/04/2026"))).toThrow("Say how this CSV file is read");

    const layout = {
      columns: { 0: "date", 1: "text", 2: "amount" },
      date_order: "mdy",
      currency: "CHF",
    } as const;
    expect(importFile(file("03/04/2026"), { layout })).toMatchObject({ added: 1 });
    expect(only("once")).toMatchObject({ date: "2026-03-04", amount: 5.5, currency: "CHF" });

    const look = lookAtFile(file("05/06/2026")).csv!;
    expect(look).toMatchObject({ remembered: true, questions: [], layout });
    expect(look.sample).toMatchObject({ total: 1, lines: [{ date: "2026-05-06" }] });
    // What the file proves counts more than what was right for the last one.
    expect(importFile(file("25/06/2026")).rows[0].date).toBe("2026-06-25");
  });

  test("Turkish letters are proposed for a Turkish business", () => {
    const file = new Uint8Array(
      readFileSync(join(import.meta.dir, "fixtures/bank-files/de-sparkasse-camt.csv")),
    );
    expect(lookAtFile(file).csv!.layout.encoding).toBe("windows-1252");
    const { locale } = getAllSettings();
    for (const [key, value] of [
      ["company_country", "TR"],
      ["company_country", "Türkiye"],
      ["locale", "tr-TR"],
    ]) {
      updateSettings({ [key]: value });
      expect(lookAtFile(file).csv!.layout.encoding).toBe("windows-1254");
      updateSettings({ company_country: "DE", locale });
    }
  });

  test("a payment that went out settles no invoice when only a column beside it says so", () => {
    const rent = invoice(customer("Bakkerij De Linde"), 89.9);
    const bring = (way: string) => {
      const file = new TextEncoder().encode(
        `Datum;Omschrijving;Bedrag;Af Bij;Munt\n18-12-2026;${rent.invoice_number};89,90;${way};EUR\n`,
      );
      // As the dialog proposes it.
      importFile(file, { layout: lookAtFile(file).csv!.layout as CsvLayout, outgoing: true });
      return getInvoice(rent.id);
    };
    expect(bring("Af")).toMatchObject({ status: "sent", amount_paid: 0 });
    expect(only(rent.invoice_number!)).toMatchObject({ amount: -89.9 });
    expect(bring("Bij")).toMatchObject({ status: "paid", amount_paid: 89.9 });
  });
});

describe("a suggestion", () => {
  const suggest = (row: Row) => {
    read(csv(row));
    const { suggestion } = only(row[2]);
    return (
      suggestion && [
        suggestion.reason,
        suggestion.invoices.map((line) => [line.invoice_number, line.amount]),
      ]
    );
  };

  test("goes by the number, then by customer and amount, then by amount and due date", () => {
    const [mueller, other] = [customer("Müller & Söhne GmbH"), customer("Other Inc.")];
    const a = invoice(mueller, 511);
    const near = invoice(other, 511, { due: "2026-10-20" });
    const b = invoice(mueller, 77);

    expect(suggest(["2026-10-20", "", `part of ${a.invoice_number}`, "200.00"])).toEqual([
      "number",
      [[a.invoice_number, 200]],
    ]);
    expect(
      suggest(["2026-10-20", "", `${a.invoice_number} and ${b.invoice_number}`, "588.00"]),
    ).toEqual([
      "number",
      [
        [a.invoice_number, 511],
        [b.invoice_number, 77],
      ],
    ]);
    expect(suggest(["2026-10-20", "MUELLER SOEHNE", "thanks", "511.00"])).toEqual([
      "customer",
      [[a.invoice_number, 511]],
    ]);
    expect(suggest(["2026-10-20", "Somebody", "no idea", "511.00"])).toEqual([
      "amount",
      [[near.invoice_number, 511]],
    ]);
    expect(suggest(["2026-10-20", "Müller & Söhne", "wrong amount", "512.00"])).toBeNull();
  });

  test("is none for a booking that names a paid invoice", () => {
    const id = customer("Twice Paid");
    const paid = invoice(id, 333);
    recordPayment(paid.id, { amount: 333, payment_date: "2026-09-01" });
    invoice(id, 333);
    expect(
      suggest(["2026-10-21", "Twice Paid", `again ${paid.invoice_number}`, "333.00"]),
    ).toBeNull();
  });

  test("comes with a payment or an expense that was entered by hand", () => {
    const { id: invoiceId, invoice_number } = invoice(customer("By Hand"), 456.78);
    recordPayment(invoiceId, { amount: 456.78, payment_date: "2026-10-22" });
    const { id } = listPayments(invoiceId)[0];
    getDb().run(
      `INSERT INTO expenses (id, vendor, expense_date, amount, total, currency)
       VALUES ('e1', 'Desk Shop', '2026-10-21', 90, 90, 'EUR')`,
    );
    read(
      csv(
        ["2026-10-24", "By Hand", "entered already", "456.78"],
        ["2026-10-22", "Desk", "a desk", "-90.00"],
        ["2026-10-29", "By Hand", "a week later", "456.78"],
      ),
      { outgoing: true },
    );
    expect(only("entered already").entered).toEqual({
      kind: "payment",
      id,
      label: invoice_number,
      date: "2026-10-22",
    });
    expect(only("a desk").entered).toMatchObject({ kind: "expense", id: "e1", label: "Desk Shop" });
    expect(only("a week later").entered).toBeNull();

    const [money, desk] = [only("entered already").id, only("a desk").id];
    expect(() => linkTransaction(money, { expense_id: "e1" })).toThrow("is no expense");
    expect(() => linkTransaction(desk, { payment_id: id })).toThrow("can't pay an invoice");
    linkTransaction(money, { payment_id: id });
    linkTransaction(desk, { expense_id: "e1" });
    expect(only("entered already")).toMatchObject({
      state: "booked",
      invoices: [{ id: invoiceId, amount: 456.78 }],
      expense: null,
    });
    expect(only("a desk")).toMatchObject({
      state: "booked",
      invoices: [],
      expense: { id: "e1", label: "Desk Shop" },
    });
    // One payment is one booking.
    expect(() => linkTransaction(only("a week later").id, { payment_id: id })).toThrow("not found");
    getDb().run("DELETE FROM expenses WHERE id = 'e1'");
    expect(only("a desk")).toMatchObject({ state: "open", expense: null });
  });
});

describe("booking by hand", () => {
  const open = (text: string, amount: string) => {
    read(csv(["2026-11-02", "Payer", text, amount]));
    return only(text).id;
  };

  test("a part, and too much, as with a payment entered by hand", () => {
    const [a, b] = [invoice(customer("Part"), 100), invoice(customer("Much"), 100)];
    bookTransaction(open("a part", "40.00"), [{ invoice_id: a.id, amount: 40 }], BY, {});
    expect(getInvoice(a.id)).toMatchObject({ status: "partially_paid", amount_paid: 40 });
    expect(listPayments(a.id)[0]).toMatchObject({
      payment_date: "2026-11-02",
      method: "bank_transfer",
      reference: "a part",
    });
    bookTransaction(open("too much", "130.00"), [{ invoice_id: b.id, amount: 130 }], BY, {});
    expect(getInvoice(b.id)).toMatchObject({ status: "paid", amount_paid: 130 });
    expect(only("too much")).toMatchObject({
      state: "booked",
      invoices: [{ id: b.id, invoice_number: b.invoice_number, amount: 130 }],
    });
  });

  test("one transfer for several invoices, and deleting the payment opens it again", () => {
    const id = customer("Several");
    const [a, b] = [invoice(id, 60), invoice(id, 40)];
    const transfer = open("for both", "100.00");
    const allocations = [
      { invoice_id: a.id, amount: 60 },
      { invoice_id: b.id, amount: 40 },
    ];
    const payments = bookTransaction(transfer, allocations, BY, {});
    expect(payments).toHaveLength(2);
    expect(only("for both")).toMatchObject({
      state: "booked",
      invoices: [{ amount: 60 }, { amount: 40 }],
    });
    expect(() => bookTransaction(transfer, allocations, BY, {})).toThrow("recorded already");
    expect(() => ignoreTransaction(transfer, true)).toThrow("recorded already");

    deletePayment(a.id, payments[0].id);
    expect(only("for both").state).toBe("open");
    expect(getInvoice(b.id)!.status).toBe("sent");
  });

  test("a deleted payment is not made again by the next file", () => {
    const { id, invoice_number } = invoice(customer("Undone"), 71);
    const file = csv(["2026-11-03", "Undone", invoice_number, "71.00"]);
    expect(read(file)).toMatchObject({ paid: 1 });
    expect(only(invoice_number).state).toBe("booked");
    deletePayment(id, listPayments(id)[0].id);
    expect(read(file)).toMatchObject({ paid: 0, added: 0, rows: [{ status: "duplicate" }] });
    expect(only(invoice_number)).toMatchObject({ state: "open", suggestion: { reason: "number" } });
  });

  test("an open booking is matched again when its invoice is there", () => {
    const { id, invoice_number } = invoice(customer("Late"), 72);
    getDb().run("UPDATE invoices SET status = 'draft' WHERE id = ?", [id]);
    const file = csv(["2026-11-03", "Late", invoice_number, "72.00"]);
    expect(read(file)).toMatchObject({ paid: 0, added: 1 });
    getDb().run("UPDATE invoices SET status = 'sent' WHERE id = ?", [id]);
    expect(read(file)).toMatchObject({ paid: 1, added: 0 });
  });

  test("a payment from an import that kept no list is recognised", () => {
    const { id, invoice_number } = invoice(customer("Before"), 73);
    recordPayment(id, { amount: 73, payment_date: "2026-11-04", reference: invoice_number });
    const twin: Row = ["2026-11-04", "Before", invoice_number, "73.00"];
    expect(read(csv(twin, twin)).rows.map((row) => row.status)).toEqual([
      "duplicate",
      "amount_mismatch",
    ]);
    expect(list(invoice_number).map((item) => item.state)).toEqual(["booked", "open"]);
  });

  test("not more than the bank booked, not in another currency, not in the trash", () => {
    const id = customer("Refused");
    const [euro, dollar, trashed] = [
      invoice(id, 50),
      invoice(id, 50, { currency: "USD" }),
      invoice(id, 50),
    ];
    getDb().run("UPDATE invoices SET deleted_at = datetime('now') WHERE id = ?", [trashed.id]);
    const transfer = open("refused", "50.00");
    const book = (invoice_id: string, amount: number) => () =>
      bookTransaction(transfer, [{ invoice_id, amount }], BY, {});
    expect(book(euro.id, 50.01)).toThrow("more than the bank booked");
    expect(book(dollar.id, 50)).toThrow("The invoice is in USD, not in EUR");
    expect(book(trashed.id, 50)).toThrow("in the trash");
    expect(book("nothing", 50)).toThrow("Invoice not found");
    expect(only("refused").state).toBe("open");
    expect(listPayments(euro.id)).toEqual([]);
  });

  test("ignoring can be taken back", () => {
    const id = open("private", "5.00");
    ignoreTransaction(id, true);
    expect(only("private")).toMatchObject({ state: "ignored", suggestion: null });
    ignoreTransaction(id, false);
    expect(only("private").state).toBe("open");
  });

  test("invoices are found by number, customer and amount, in the currency of the booking", () => {
    const id = customer("Findable Oy");
    const [a, b] = [invoice(id, 1234.5), invoice(id, 9, { currency: "USD" })];
    const found = (currency: string, search: string) =>
      searchInvoices(currency, search).map((choice) => choice.id);
    for (const search of [
      a.invoice_number.toLowerCase(),
      "findable",
      "1.234,50",
      "1234.5",
      "1234",
    ]) {
      expect(found("EUR", search)).toEqual([a.id]);
    }
    expect(found("USD", "Findable")).toEqual([b.id]);
    const marked = invoice(customer("Işık Straße"), 7);
    expect(found("EUR", "ISIK STRASSE")).toEqual([marked.id]);
  });
});

describe("what is kept", () => {
  const row = (id: string) =>
    getDb().query("SELECT * FROM bank_transactions WHERE id = ?").get(id) as Record<
      string,
      unknown
    >;
  const age = (id: string, column: "done_at" | "created_at", since: string) =>
    getDb().run(`UPDATE bank_transactions SET ${column} = datetime('now', ?) WHERE id = ?`, [
      since,
      id,
    ]);
  const cleared = { name: null, account: null, texts: null };

  test("account numbers are shortened", () => {
    const file = new TextEncoder().encode(
      "Date;Text;IBAN;Amount;Currency\n2026-11-05;short;DE02 1203 0000 0000 2020 51;1.00;EUR\n",
    );
    const columns = { 0: "date", 1: "text", 2: "account", 3: "amount", 4: "currency" } as const;
    importFile(file, { layout: { columns } });
    expect(only("short").account).toBe("DE02…2051");
    const stored = JSON.stringify(getDb().query("SELECT * FROM bank_transactions").all());
    expect(stored).not.toContain("20205");
  });

  test("deleting a file takes its open bookings, and the texts of the others", () => {
    const { id: invoiceId, invoice_number } = invoice(customer("Deleted File"), 81);
    const file = csv(
      ["2026-11-06", "Deleted File", invoice_number, "81.00"],
      ["2026-11-06", "Somebody", "left open", "82.00"],
    );
    read(file);
    const booked = only(invoice_number);
    deleteFile(booked.file_id!);
    expect(list("left open")).toEqual([]);
    expect(row(booked.id)).toMatchObject({ ...cleared, file_id: null, amount: 81 });
    expect(listPayments(invoiceId)).toHaveLength(1);

    // Read again: the open one comes back, the booked one stays what it is.
    expect(read(file)).toMatchObject({ added: 1, paid: 0 });
    expect(row(booked.id)).toMatchObject(cleared);
    // Once its payment is gone, it needs its texts again.
    deletePayment(invoiceId, listPayments(invoiceId)[0].id);
    read(file);
    expect(only(invoice_number)).toMatchObject({ id: booked.id, state: "open" });
  });

  test("names and texts go 90 days after a booking is done, or after a year", () => {
    setPluginEnabled("camt-import", false);
    const texts = ["done long ago", "done lately", "open for a year", "open for a month"];
    read(csv(...texts.map((text): Row => ["2026-11-07", "Name", text, "91.00"])));
    const [old, recent, stale, fresh] = texts.map((text) => only(text).id);
    ignoreTransaction(old, true);
    ignoreTransaction(recent, true);
    age(old, "done_at", "-91 days");
    age(recent, "done_at", "-89 days");
    age(stale, "created_at", "-13 months");
    age(fresh, "created_at", "-11 months");
    cleanUpPlugins();
    expect(row(old)).toMatchObject({ ...cleared, ignored: 1, amount: 91 });
    expect(row(stale)).toMatchObject({ ...cleared, ignored: 1 });
    expect(row(recent).texts).not.toBeNull();
    expect(row(fresh)).toMatchObject({ name: "Name", ignored: 0 });
    // Still recognised.
    expect(read(csv(["2026-11-07", "Name", "done long ago", "91.00"]))).toMatchObject({ added: 0 });
    setPluginEnabled("camt-import", true);
  });
});

describe("the routes", () => {
  const call = async (path: string, init: RequestInit = {}, bearer = token) => {
    const res = await app.request(`/api/v1/plugins/camt-import${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
    });
    // biome-ignore lint/suspicious/noExplicitAny: answers of many shapes
    return { status: res.status, body: (await res.json()) as any };
  };
  const upload = async (path: string, file: Uint8Array, fields: Record<string, string> = {}) => {
    const form = new FormData();
    form.append("file", new File([file as BlobPart], "bank.csv"));
    for (const [name, value] of Object.entries(fields)) form.append(name, value);
    const res = await app.request(`/api/v1/plugins/camt-import${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    // biome-ignore lint/suspicious/noExplicitAny: answers of many shapes
    return { status: res.status, body: (await res.json()) as any };
  };

  test("from the preview to a booked payment and back", async () => {
    const { id } = invoice(customer("Route"), 61);
    const file = csv(["13/11/2026", "Route", "by the route", "61.00"]);
    const { data } = (await upload("/preview", file)).body;
    expect(data).toMatchObject({ format: "csv", csv: { remembered: true } });
    expect(list("by the route")).toEqual([]);

    const layout = JSON.stringify(data.csv.layout);
    const imported = await upload("/import", file, { layout, outgoing: "true" });
    expect(imported.body.data).toMatchObject({ added: 1, rows: [{ position: 2 }] });

    const listed = await call("/transactions?state=open&direction=in&limit=100");
    const item = listed.body.data.items.find((i: ListedTransaction) =>
      i.texts.includes("by the route"),
    );
    expect(item.suggestion).toMatchObject({ reason: "customer", invoices: [{ id }] });
    const body = JSON.stringify({ allocations: [{ invoice_id: id, amount: 61 }] });
    const booked = await call(`/transactions/${item.id}/book`, { method: "POST", body });
    expect(booked).toMatchObject({ status: 201, body: { data: { payments: [{ amount: 61 }] } } });
    const again = await call(`/transactions/${item.id}/book`, { method: "POST", body });
    expect(again).toMatchObject({ status: 409, body: { code: "CONFLICT" } });
    const deleted = await call(`/files/${item.file_id}`, { method: "DELETE" });
    expect(deleted.status).toBe(200);
  });

  test("a file that is refused says why, with a code", async () => {
    const page = new TextEncoder().encode("<!DOCTYPE html><html></html>");
    expect(await upload("/import", page)).toMatchObject({
      status: 400,
      body: { code: "WEB_PAGE" },
    });
    const zip = new TextEncoder().encode("PK\u0003\u0004");
    expect(await upload("/preview", zip)).toMatchObject({ status: 400, body: { code: "ARCHIVE" } });
    const layout = JSON.stringify({ currency: "nope" });
    expect(await upload("/import", csv(), { layout })).toMatchObject({
      status: 400,
      body: { code: "VALIDATION_FAILED" },
    });
  });

  test("who may only read invoices sees no bank account", async () => {
    const created = await app.request("/api/v1/users", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ username: "viewer", password: "viewerviewer12", role: "Viewer" }),
    });
    expect(created.status).toBe(201);
    const login = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "viewer", password: "viewerviewer12" }),
    });
    const viewer = ((await login.json()) as { data: { token: string } }).data.token;
    for (const path of ["/transactions", "/files", "/invoices"]) {
      expect((await call(path, {}, viewer)).status).toBe(403);
    }
  });
});
