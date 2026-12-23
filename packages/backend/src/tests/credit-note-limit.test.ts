// The credit notes of an invoice together never take off more than its total,
// and no more goes back to the customer than that.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import {
  createCreditNote,
  createInvoice,
  finaliseForSending,
  getInvoice,
} from "../services/invoice.service";
import { recordPayment } from "../services/payment.service";
import { convertQuoteToInvoices, createQuote } from "../services/quote.service";
import { updateSettings } from "../services/settings.service";
import { round2 } from "../utils/currency";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-credit-note-limit.db";
const DAY = "2026-03-02";
let app: Hono;
let token: string;
let customerId: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "creditnotelimitpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  updateSettings({ currency: "EUR" });
  app = createApp();
  token = (
    await call("POST", "/auth/login", { username: "admin", password: "creditnotelimitpass" })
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

/** A sent invoice, over 100 when no lines are given. */
function invoice(
  items = [{ description: "Work", quantity: 1, unit_price: 100, tax_rate: 0 }],
  extra: Partial<Parameters<typeof createInvoice>[0]> = {},
) {
  const { id } = createInvoice({
    customer_id: customerId,
    issue_date: DAY,
    currency: "EUR",
    items,
    ...extra,
  });
  return finaliseForSending(id)!.id;
}

const pay = (id: string) =>
  recordPayment(id, { amount: getInvoice(id)!.total, payment_date: DAY, method: "cash" });

/** Asks the API for a credit note over a share of the first line, or over all of the invoice. */
const credit = (invoiceId: string, share?: number) =>
  call(
    "POST",
    `/invoices/${invoiceId}/credit-note`,
    share && { items: [{ item_id: getInvoice(invoiceId)!.items[0].id, quantity: share }] },
  );

/** The id of a credit note that has to go through. */
async function credited(invoiceId: string, share?: number): Promise<string> {
  const res = await credit(invoiceId, share);
  expect(res.status).toBe(201);
  return res.data.id;
}

const issue = (id: string) => call("POST", `/invoices/${id}/mark-sent`);
const refund = (id: string) => call("POST", `/invoices/${id}/mark-paid`);
const notesOf = (invoiceId: string) =>
  getDb()
    .query("SELECT id, status, total, refunded_amount FROM invoices WHERE reference_invoice_id = ?")
    .all(invoiceId) as { id: string; status: string; total: number; refunded_amount: number }[];

/** Sent credit notes from before there was a limit, each over the whole line at its own price. */
function oldNotes(invoiceId: string, amounts: number[], status = "sent"): string[] {
  return amounts.map((amount) => {
    const { id } = createInvoice({
      customer_id: customerId,
      type: "credit_note",
      reference_invoice_id: invoiceId,
      issue_date: DAY,
      currency: "EUR",
      items: [{ description: "Work", quantity: 1, unit_price: -amount }],
    });
    getDb().run("UPDATE invoices SET status = ? WHERE id = ?", [status, id]);
    return id;
  });
}

function expectRefused(res: any, left: number, currency = "EUR") {
  expect(res.status).toBe(409);
  expect(res.code).toBe("CREDIT_LIMIT");
  expect(res.data).toEqual({ creditable_amount: left, currency });
}

describe("creating a credit note", () => {
  test("a second one over the whole invoice is refused, and nothing of it stays", async () => {
    const id = invoice();
    await credited(id);
    const next = (await call("GET", "/invoices/next-number")).data;
    const res = await credit(id);
    expectRefused(res, 0);
    expect(res.error).toBe(
      "This invoice is already credited in full. Void or delete another of its credit notes first.",
    );
    expect(notesOf(id)).toHaveLength(1);
    expect((await call("GET", "/invoices/next-number")).data).toEqual(next);
  });

  test("parts go through up to the exact total, and the refusal says what is left", async () => {
    const id = invoice();
    await credited(id, 0.6);
    const res = await credit(id, 0.5);
    expectRefused(res, 40);
    expect(res.error).toStartWith("Only €40.00 of this invoice can still be credited.");
    await credited(id, 0.4);
    expectRefused(await credit(id, 0.01), 0);
  });

  test("an issued one counts as a draft does", async () => {
    const id = invoice();
    expect((await issue(await credited(id, 0.7))).status).toBe(200);
    expectRefused(await credit(id, 0.4), 30);
  });

  test("voiding or deleting one frees its amount", async () => {
    const id = invoice();
    const first = await credited(id);
    await issue(first);
    expectRefused(await credit(id), 0);
    expect((await call("POST", `/invoices/${first}/void`)).status).toBe(200);
    const second = await credited(id);
    expectRefused(await credit(id), 0);
    expect((await call("DELETE", `/invoices/${second}`)).status).toBe(200);
    await credited(id);
  });

  test("of two at the same time one goes through", async () => {
    const id = invoice();
    const results = await Promise.all([credit(id), credit(id), credit(id)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(notesOf(id)).toHaveLength(1);
  });

  test("with tax, a discount and gross prices", async () => {
    for (const prices_include_tax of [false, true]) {
      const id = invoice(
        [
          { description: "Work", quantity: 3, unit_price: 33.33, tax_rate: 19 },
          { description: "Food", quantity: 7, unit_price: 1.19, tax_rate: 7 },
        ],
        { discount_type: "percentage", discount_value: 7.5, prices_include_tax },
      );
      await credited(id);
      expect(round2(notesOf(id)[0].total + getInvoice(id)!.total)).toBe(0);
      expectRefused(await credit(id, 0.1), 0);
    }
  });

  test("in the currency of the invoice, without decimals too", async () => {
    const id = invoice([{ description: "Work", quantity: 1, unit_price: 5000, tax_rate: 0 }], {
      currency: "JPY",
      exchange_rate: 0.006,
    });
    await credited(id, 0.5);
    expectRefused(await credit(id), 2500, "JPY");
    await credited(id, 0.5);
    expectRefused(await credit(id, 0.5), 0, "JPY");
  });

  test("a line with a negative price is taken back, not credited again", async () => {
    const id = invoice([
      { description: "Work", quantity: 1, unit_price: 120, tax_rate: 0 },
      { description: "Discount", quantity: 1, unit_price: -10, tax_rate: 0 },
    ]);
    await credited(id);
    expect(notesOf(id)[0].total).toBe(-110);
  });

  test("only the line above such a line is more than the invoice", async () => {
    const id = invoice([
      { description: "Work", quantity: 1, unit_price: 120, tax_rate: 0 },
      { description: "Discount", quantity: 1, unit_price: -10, tax_rate: 0 },
    ]);
    expectRefused(await credit(id, 1), 110);
  });
});

describe("the last instalment of a quote", () => {
  // It takes the odd cent of the others: 6.33 + 6.33 + 6.34, where its own line says 6.33.
  const WORK = { description: "Work", quantity: 1, unit_price: 100, tax_rate: 19 };
  const LESS = { description: "Less", quantity: 1, unit_price: -10, tax_rate: 0 };

  test.each([
    ["one line", [WORK], 39.68],
    ["a line that takes something off", [WORK, LESS], 36.35],
  ])("is credited to the cent, and once: %s", async (_, items, total) => {
    const quote = createQuote({ customer_id: customerId, issue_date: DAY, currency: "EUR", items });
    const split = convertQuoteToInvoices(
      quote.id,
      [33.33, 33.33, 33.34].map((value) => ({ value, unit: "percent", due_offset_days: 0 })),
    );
    if (!split.success) throw new Error(split.error);
    const { id } = split.data.invoices[2];
    finaliseForSending(id);
    expect(getInvoice(id)!.total).toBe(total);

    await credited(id);
    const [note] = notesOf(id);
    expect(note.total).toBe(-total);
    expectRefused(await credit(id), 0);
    expectRefused(await credit(id, 0.01), 0);
    expect(notesOf(id)).toHaveLength(1);

    finaliseForSending(note.id);
    expect(getInvoice(id)!.open_amount).toBe(0);
  });
});

describe("cents from rounding", () => {
  // 3 x 0.35 with 10% tax is 1.16, one of them on its own is 0.39.
  const LINE = [{ description: "Work", quantity: 3, unit_price: 0.35, tax_rate: 10 }];

  test("the part that finishes the invoice goes through, and then nothing more", async () => {
    const id = invoice(LINE);
    pay(id);
    expect(getInvoice(id)!.total).toBe(1.16);
    await credited(id, 1);
    await credited(id, 1);
    await credited(id, 1);
    expect(round2(notesOf(id).reduce((sum, n) => sum - n.total, 0))).toBe(1.17);
    expectRefused(await credit(id, 0.03), 0);
    for (const note of notesOf(id)) expect((await issue(note.id)).status).toBe(200);
    // Each goes back as it says, so no cent stays behind as credit.
    for (const note of notesOf(id)) expect((await refund(note.id)).status).toBe(200);
    expect(notesOf(id).map((n) => n.refunded_amount)).toEqual([0.39, 0.39, 0.39]);
  });

  test("a cent for each line, and not one more", async () => {
    // Issuing checks the same way, and an old draft can have any amount.
    const twoLines = [
      { description: "Work", quantity: 1, unit_price: 50, tax_rate: 0 },
      { description: "More", quantity: 1, unit_price: 50, tax_rate: 0 },
    ];
    // One line in each of the two credit notes: 2 cents.
    for (const [amount, status] of [
      [40.02, 200],
      [40.03, 409],
    ]) {
      const id = invoice(twoLines);
      oldNotes(id, [60]);
      const [draft] = oldNotes(id, [amount], "draft");
      const res = await issue(draft);
      expect(res.status).toBe(status);
      if (status === 409) expectRefused(res, 40);
    }
  });

  test("a line named many times is one line", async () => {
    const id = invoice([{ description: "Work", quantity: 100, unit_price: 1, tax_rate: 0 }]);
    const [old] = oldNotes(id, [99.95]);
    const item_id = getInvoice(id)!.items[0].id;
    const res = await call("POST", `/invoices/${id}/credit-note`, {
      items: Array.from({ length: 10 }, () => ({ item_id, quantity: 0.01 })),
    });
    expectRefused(res, 0.05);
    expect(notesOf(id).map((n) => n.id)).toEqual([old]);
  });
});

describe("restoring a credit note", () => {
  test("is refused when another took its place, and goes through once that is gone", async () => {
    const id = invoice();
    const first = await credited(id);
    await call("DELETE", `/invoices/${first}`);
    const second = await credited(id);
    expectRefused(await call("POST", `/invoices/${first}/restore`), 0);
    expect(getDb().query("SELECT deleted_at FROM invoices WHERE id = ?").get(first)).not.toEqual({
      deleted_at: null,
    });
    await call("DELETE", `/invoices/${second}`);
    expect((await call("POST", `/invoices/${first}/restore`)).status).toBe(200);
  });

  test("many at once: those that fit come back, the others say why", async () => {
    const id = invoice();
    const first = await credited(id);
    await call("DELETE", `/invoices/${first}`);
    const second = await credited(id);
    await call("DELETE", `/invoices/${second}`);
    const other = invoice();
    await call("DELETE", `/invoices/${other}`);

    const res = await call("POST", "/invoices/trash/batch", {
      ids: [first, second, other],
      action: "restore",
    });
    expect(res.status).toBe(200);
    expect(res.data.succeeded).toBe(2);
    expect(res.data.errors).toEqual([
      {
        id: second,
        reason:
          "This invoice is already credited in full. Void or delete another of its credit notes first.",
        code: "CREDIT_LIMIT",
        data: { creditable_amount: 0, currency: "EUR" },
      },
    ]);
  });

  test("a voided one comes back", async () => {
    const id = invoice();
    const first = await credited(id);
    await issue(first);
    await call("POST", `/invoices/${first}/void`);
    getDb().run("UPDATE invoices SET deleted_at = datetime('now') WHERE id = ?", [first]);
    await credited(id);
    expect((await call("POST", `/invoices/${first}/restore`)).status).toBe(200);
  });
});

describe("an invoice credited too much before", () => {
  test("of two full drafts one can be issued", async () => {
    const id = invoice();
    const [a, b] = oldNotes(id, [100, 100], "draft");
    expect((await issue(a)).status).toBe(200);
    expectRefused(await issue(b), 0);
    expect(getInvoice(b)!.status).toBe("draft");
    const batch = await call("POST", "/invoices/batch", { ids: [b], action: "mark-sent" });
    expect(batch.data.errors[0]).toMatchObject({ id: b, code: "CREDIT_LIMIT" });
    expect(getInvoice(b)!.status).toBe("draft");
  });

  test("the second refund is refused, in a batch too", async () => {
    const id = invoice();
    pay(id);
    const [a, b] = oldNotes(id, [100, 100]);
    expect((await refund(a)).status).toBe(200);
    expectRefused(await refund(b), 0);
    const batch = await call("POST", "/invoices/batch", { ids: [b], action: "mark-paid" });
    expect(batch.data.errors[0]).toMatchObject({ id: b, code: "CREDIT_LIMIT" });
    expect(notesOf(id).map((n) => [n.status, n.refunded_amount])).toEqual([
      ["paid", 100],
      ["sent", 0],
    ]);
  });

  test("both in one batch: only one goes back", async () => {
    const id = invoice();
    pay(id);
    const ids = oldNotes(id, [100, 100]);
    const batch = await call("POST", "/invoices/batch", { ids, action: "mark-paid" });
    expect(batch.data).toMatchObject({ succeeded: 1, failed: 1 });
    expect(notesOf(id).reduce((sum, n) => sum + n.refunded_amount, 0)).toBe(100);
  });

  test("two over 80 of 100 pay back 100 together", async () => {
    const id = invoice();
    pay(id);
    const [a, b] = oldNotes(id, [80, 80]);
    expect((await refund(a)).status).toBe(200);
    expect(getInvoice(b)!.refundable_amount).toBe(20);
    expect((await refund(b)).status).toBe(200);
    expect(notesOf(id).map((n) => n.refunded_amount)).toEqual([80, 20]);
  });

  test("stays readable, and the credit note too many can be voided or deleted", async () => {
    const id = invoice();
    pay(id);
    const [a, b, draft] = [...oldNotes(id, [100, 100]), ...oldNotes(id, [100], "draft")];
    for (const each of [id, a, b, draft]) {
      expect((await call("GET", `/invoices/${each}`)).status).toBe(200);
    }
    expect((await call("PUT", `/invoices/${b}/tags`, { tags: ["late"] })).status).toBe(200);
    expect((await call("DELETE", `/invoices/${draft}`)).status).toBe(200);
    expect((await call("POST", `/invoices/${b}/void`)).status).toBe(200);
    expect((await refund(a)).status).toBe(200);
    expect(getInvoice(a)!.refunded_amount).toBe(100);
  });
});

describe("the rest works as before", () => {
  test("a credit note goes back in full when the invoice was paid", async () => {
    const id = invoice();
    pay(id);
    const note = await credited(id);
    await issue(note);
    expect((await refund(note)).status).toBe(200);
    expect(getInvoice(note)!.refunded_amount).toBe(100);
  });

  test("parts of a paid invoice go back one after the other", async () => {
    const id = invoice();
    pay(id);
    for (const share of [0.3, 0.3, 0.4]) {
      const note = await credited(id, share);
      await issue(note);
      expect((await refund(note)).status).toBe(200);
    }
    expect(notesOf(id).map((n) => n.refunded_amount)).toEqual([30, 30, 40]);
  });

  test("one without an invoice has no limit", async () => {
    const { id } = createInvoice({
      customer_id: customerId,
      type: "credit_note",
      issue_date: DAY,
      currency: "EUR",
      items: [{ description: "Goodwill", quantity: 1, unit_price: -500 }],
    });
    expect((await issue(id)).status).toBe(200);
    expect((await refund(id)).status).toBe(200);
    expect(getInvoice(id)!.refunded_amount).toBe(500);
  });

  test("a transaction around it is undone as a whole", () => {
    const id = invoice();
    const db = getDb();
    expect(() =>
      db.transaction(() => {
        createCreditNote(id);
        createCreditNote(id);
      })(),
    ).toThrow("already credited in full");
    expect(notesOf(id)).toHaveLength(0);
  });
});
