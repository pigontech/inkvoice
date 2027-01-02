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
import { updateSettings } from "../services/settings.service";
import { buildStatementData } from "../services/statement.service";
import { round2 } from "../utils/currency";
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
  opts: {
    type?: "invoice" | "credit_note";
    due_date?: string;
    reference_invoice_id?: string;
    currency?: string;
    exchange_rate?: number;
  } = {},
) {
  const inv = createInvoice({
    customer_id: customerId,
    issue_date: issueDate,
    due_date: opts.due_date,
    type: opts.type ?? "invoice",
    reference_invoice_id: opts.reference_invoice_id,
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

/** A customer's statement, whose aging always has to add up to its balance. */
function statement(customerId: string, from: string, to: string) {
  const data = buildStatementData(customerId, from, to);
  if (!data) throw new Error("no data");
  const aged = data.aging.reduce((sum, bucket) => sum + bucket.raw, 0);
  expect(aged).toBeCloseTo(data.closing_balance_raw);
  expect(data.aging_total).toBe(data.closing_balance);
  return data;
}

const november = (customerId: string) => statement(customerId, "2026-11-01", "2026-11-30");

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

    const data = statement(cust.id, "2026-02-01", "2026-03-31");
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

    const data = statement(cust.id, "2026-02-01", "2026-03-31");
    expect(data.opening_balance_raw).toBe(100);
    // One payment line of -40 → closing 60.
    expect(data.lines.length).toBe(1);
    expect(data.closing_balance_raw).toBe(60);
  });

  test("aging buckets the customer's outstanding invoices in base currency", () => {
    const cust = createCustomer({ name: "Age Co", email: "age@example.com" });
    makeInvoice(cust.id, "2026-01-10", 100);
    makeInvoice(cust.id, "2026-01-10", 200);

    expect(statement(cust.id, "2026-01-01", "2026-12-31").aging_total_raw).toBe(300);
  });

  test("multi-currency amounts are consolidated via exchange_rate", () => {
    const cust = createCustomer({ name: "Euro Co", email: "euro@example.com" });
    // 100 EUR at rate 2 → 200 in base currency.
    makeInvoice(cust.id, "2026-01-05", 100, { currency: "EUR", exchange_rate: 2 });

    expect(statement(cust.id, "2026-01-01", "2026-12-31").closing_balance_raw).toBe(200);
  });

  test("a document in another currency names its own amount, and a sentence says how it was converted", () => {
    const cust = createCustomer({ name: "Franc Co", language: "de-DE" });
    const francs = { currency: "CHF", exchange_rate: 1.05 };
    const inv = makeInvoice(cust.id, "2026-11-05", 100, francs);
    recordPayment(inv.id, { amount: 40, payment_date: "2026-11-12" });
    makeInvoice(cust.id, "2026-11-20", -10, {
      ...francs,
      type: "credit_note",
      reference_invoice_id: inv.id,
    });
    makeInvoice(cust.id, "2026-11-25", 50);

    const data = november(cust.id);
    const plain = (text: string) => text.replaceAll("\u00a0", " ");
    expect(data.lines.map((line) => plain(line.description))).toEqual([
      "Rechnung (100,00 CHF)",
      "Zahlung (40,00 CHF)",
      "Gutschrift (10,00 CHF)",
      "Rechnung",
    ]);
    expect(data.closing_balance_raw).toBeCloseTo(102.5);
    expect(data.converted_note).toBe(
      "Beträge in anderen Währungen sind mit dem Wechselkurs der jeweiligen Rechnung in USD umgerechnet.",
    );
    // Without a line of its own it is in the opening balance and in the aging.
    const december = statement(cust.id, "2026-12-01", "2026-12-31");
    expect(december.has_lines).toBe(false);
    expect(december.converted_note).toBe(data.converted_note);
  });

  test("there is no such sentence once everything in another currency is settled", () => {
    const cust = createCustomer({ name: "Settled Franc Co" });
    const inv = makeInvoice(cust.id, "2026-10-05", 100, { currency: "CHF", exchange_rate: 1.05 });
    recordPayment(inv.id, { amount: 100, payment_date: "2026-10-12" });
    makeInvoice(cust.id, "2026-11-25", 50);
    const data = november(cust.id);
    expect(data.lines.map((line) => line.description)).toEqual(["Invoice"]);
    expect(data.converted_note).toBe("");
  });

  test("a payment by credit names no amount of its own when only a part of it counts", () => {
    const cust = createCustomer({ name: "Franc Credit Co" });
    const francs = { currency: "CHF", exchange_rate: 1 };
    const paid = makeInvoice(cust.id, "2026-11-01", 100, francs);
    recordPayment(paid.id, { amount: 130, payment_date: "2026-11-02" });
    const inv = makeInvoice(cust.id, "2026-11-10", 80, francs);
    recordPayment(inv.id, { amount: 80, payment_date: "2026-11-11", method: "credit" });
    const last = november(cust.id).lines.at(-1);
    expect([last?.description, last?.credit]).toEqual(["Payment", "$50.00"]);
  });

  test("returns null for an unknown customer", () => {
    expect(buildStatementData("does-not-exist", "2026-01-01", "2026-12-31")).toBeNull();
  });
});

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
    expect(discount.description).toBe("Skonto (2,00\u00a0€)");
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
    const now = statement(cust.id, "2026-11-01", "2026-12-31");
    expect(now.closing_balance_raw).toBe(50);
    expect(now.aging_total_raw).toBe(50);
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

describe("aging next to credit notes and overpayments", () => {
  /** Current, 1 to 30, 31 to 60, 61 to 90 and over 90 days. */
  const aging = (customerId: string) => november(customerId).aging.map((b) => round2(b.raw));

  /** 100 due 20 days before the end of November, next to 40 due 46 days before it. */
  function twoInvoices(name: string, opts: { currency?: string; exchange_rate?: number } = {}) {
    const cust = createCustomer({ name });
    const inv = makeInvoice(cust.id, "2026-11-02", 100, { due_date: "2026-11-10", ...opts });
    makeInvoice(cust.id, "2026-10-01", 40, { due_date: "2026-10-15", ...opts });
    const credit = (issueDate: string, amount: number) =>
      makeInvoice(cust.id, issueDate, -amount, {
        type: "credit_note",
        reference_invoice_id: inv.id,
        ...opts,
      });
    return { cust, inv, credit };
  }

  test("a credit note takes its amount off the invoice it belongs to", () => {
    const full = twoInvoices("Full Credit Co");
    full.credit("2026-11-20", 100);
    expect(aging(full.cust.id)).toEqual([0, 0, 40, 0, 0]);

    const partial = twoInvoices("Partial Credit Co");
    partial.credit("2026-11-20", 30);
    expect(aging(partial.cust.id)).toEqual([0, 70, 40, 0, 0]);
  });

  test("a credit note counts once it is sent, and not after it is voided or deleted", () => {
    const { cust, credit } = twoInvoices("Unsent Credit Co");
    const note = credit("2026-11-20", 30);
    for (const change of ["status = 'draft'", "status = 'voided'", "deleted_at = '2026-11-21'"]) {
      getDb().run(`UPDATE invoices SET ${change} WHERE id = ?`, [note.id]);
      expect(aging(cust.id)).toEqual([0, 100, 40, 0, 0]);
      getDb().run("UPDATE invoices SET status = 'sent', deleted_at = NULL WHERE id = ?", [note.id]);
    }
    expect(aging(cust.id)).toEqual([0, 70, 40, 0, 0]);
  });

  test("a credit note issued after the period does not count yet", () => {
    const { cust, credit } = twoInvoices("Later Credit Co");
    credit("2026-12-01", 100);
    expect(aging(cust.id)).toEqual([0, 100, 40, 0, 0]);
  });

  test("a credit note on a paid invoice is money in the customer's favor", () => {
    const { cust, inv, credit } = twoInvoices("Paid Credit Co");
    recordPayment(inv.id, { amount: 100, payment_date: "2026-11-12" });
    credit("2026-11-20", 25);
    expect(aging(cust.id)).toEqual([-25, 0, 40, 0, 0]);
  });

  test("so is what was paid too much", () => {
    const { cust, inv } = twoInvoices("Overpaid Co");
    recordPayment(inv.id, { amount: 160, payment_date: "2026-11-12" });
    expect(aging(cust.id)).toEqual([-60, 0, 40, 0, 0]);
    expect(november(cust.id).closing_balance_raw).toBe(-20);
  });

  test("so is a credit note without an invoice", () => {
    const { cust } = twoInvoices("Loose Credit Co");
    makeInvoice(cust.id, "2026-11-20", -15, { type: "credit_note" });
    expect(aging(cust.id)).toEqual([-15, 100, 40, 0, 0]);
  });

  test("in another currency everything goes by the invoice's rate", () => {
    const { cust, inv, credit } = twoInvoices("Euro Credit Co", {
      currency: "EUR",
      exchange_rate: 1.1,
    });
    recordPayment(inv.id, { amount: 20, payment_date: "2026-11-12" });
    credit("2026-11-20", 30);
    expect(aging(cust.id)).toEqual([0, 55, 44, 0, 0]);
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
    expect(html).toContain("<title>Statement: Html Co</title>");
    expect(html).not.toContain("Amounts in other currencies");
  });

  test.each([
    ["tr-TR", "tr", "Almanya"],
    ["de-DE", "de", "Deutschland"],
    // There are no Italian labels, so all of it is in English.
    ["it-IT", "en", "Germany"],
  ])("the document for %s is in %s, with the country by name", async (language, lang, country) => {
    const { id } = createCustomer({ name: "Country Co", country: "DE", language });
    const html = await (await authed(`/api/v1/customers/${id}/statement`)).text();
    expect(html).toContain(`<html lang="${lang}">`);
    expect(html).toContain(`${country}<br/>`);
  });

  test("the name of the month is in the language of the labels", () => {
    updateSettings({ locale: "de-DE", date_format: "D MMMM YYYY" });
    const dates = (language: string | null) => {
      const { id } = createCustomer({ name: "Month Co", language });
      makeInvoice(id, "2026-12-03", 10);
      const { period, lines } = buildStatementData(id, "2026-12-01", "2026-12-31")!;
      return [period, lines[0].date];
    };
    const german = dates(null);
    expect(JSON.stringify(german)).toContain("31. Dezember 2026");
    expect(german[1]).toBe("3. Dezember 2026");
    expect(dates("es-MX")[1]).toBe("3 de diciembre de 2026");
    expect(dates("it-IT")[1]).toBe("3 December 2026");
    updateSettings({ locale: "en-US", date_format: "YYYY-MM-DD" });
  });

  test("GET returns 404 for an unknown customer", async () => {
    const res = await authed("/api/v1/customers/nope/statement");
    expect(res.status).toBe(404);
  });
});
