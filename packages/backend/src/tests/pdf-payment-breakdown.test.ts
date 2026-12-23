import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { BUILTIN_TEMPLATES } from "../services/builtin-templates";
import { createCustomer } from "../services/customer.service";
import {
  createCreditNote,
  createInvoice,
  finaliseForSending,
  getInvoice,
  markSent,
} from "../services/invoice.service";
import { recordPayment } from "../services/payment.service";
import { buildInvoiceContext, renderInvoiceHtml } from "../services/pdf.service";
import { createTemplate } from "../services/template.service";
import { writeOffInvoice } from "../services/write-off.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-pdf-payment-breakdown.db";

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

describe("PDF payment breakdown", () => {
  test("buildInvoiceContext exposes payments, amount paid, and balance due", () => {
    const customer = createCustomer({ name: "Acme" });
    const inv = createInvoice({
      customer_id: customer.id,
      issue_date: "2026-01-01",
      items: [{ description: "Work", quantity: 1, unit_price: 100 }],
    });
    markSent(inv.id);

    recordPayment(inv.id, { amount: 30, payment_date: "2026-01-05", method: "bank_transfer" });
    recordPayment(inv.id, { amount: 50, payment_date: "2026-01-20", method: "card" });

    const ctx = buildInvoiceContext(inv.id)!;
    expect(ctx.has_payments).toBe(true);
    expect(ctx.payments).toHaveLength(2);
    expect(ctx.payments[0].formatted_amount).toContain("50");
    expect(ctx.formatted_amount_paid).toContain("80");
    expect(ctx.formatted_balance_due).toContain("20");
  });

  test("default template renders the payments section only when payments exist", () => {
    const customer = createCustomer({ name: "Beta" });
    const inv = createInvoice({
      customer_id: customer.id,
      issue_date: "2026-02-01",
      items: [{ description: "Work", quantity: 1, unit_price: 200 }],
    });
    markSent(inv.id);

    // No payments yet: section must be hidden.
    const emptyHtml = renderInvoiceHtml(inv.id)!;
    expect(emptyHtml).not.toContain("Payments received");

    recordPayment(inv.id, { amount: 75, payment_date: "2026-02-10", method: "cash" });

    const html = renderInvoiceHtml(inv.id)!;
    expect(html).toContain("Payments received");
    expect(html).toContain("Balance Due");
    expect(html).toContain("cash");
    expect(html).toContain("75");
  });
});

describe("what is still open, on paper", () => {
  /** A sent invoice of 1,000 in ten hours of 100. */
  function sent(extra = {}) {
    const customer = createCustomer({ name: "Gamma", country: "US" });
    const { id } = createInvoice({
      customer_id: customer.id,
      issue_date: "2026-12-01",
      currency: "USD",
      items: [{ description: "Work", quantity: 10, unit_price: 100 }],
      ...extra,
    });
    markSent(id);
    return id;
  }

  const pay = (id: string, amount: number, extra = {}) =>
    recordPayment(id, { amount, payment_date: "2026-12-05", ...extra });

  function credit(id: string, quantity: number, issue = true) {
    const [item] = getInvoice(id)!.items;
    const note = createCreditNote(id, { items: [{ item_id: item.id, quantity }] });
    if (!note.success) throw new Error(note.error);
    if (issue) finaliseForSending(note.data.id);
  }

  /** The rows of the totals from the total on, as label and amount. */
  function rows(id: string) {
    const text = renderInvoiceHtml(id)!
      .replace(/<style[\s\S]*?<\/style>/g, "")
      .replace(/&minus;|−/g, "-")
      .replace(/<[^>]+>/g, "\n")
      .replace(/&nbsp;|\u00a0/g, " ")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const isAmount = (line = "") => /^-?\$[\d,.]+$/.test(line);
    const total = text.findLastIndex((line, i) => line === "$1,000.00" && !isAmount(text[i - 1]));
    const found: [string, string][] = [];
    for (let i = total - 1; isAmount(text[i + 1]); i += 2) {
      found.push([text[i], text[i + 1].replace("$", "")]);
    }
    return found;
  }

  for (const { slug, name } of BUILTIN_TEMPLATES) {
    test(`${name} takes payments, credit notes and a small difference off the total`, () => {
      const german = slug === "din5008";
      const label = german
        ? { paid: "Bezahlter Betrag", credited: "Rechnungskorrekturen", open: "Offener Betrag" }
        : { paid: "Amount Paid", credited: "Credit notes", open: "Balance Due" };
      const small = german ? "Ausgleich Restbetrag" : "Balance adjustment";

      const template = getDb().query("SELECT id FROM templates WHERE name = ?").get(name);
      const id = sent({ template_id: (template as { id: string }).id });
      expect(rows(id).slice(1)).toEqual([]);

      // A credit note alone, before any payment; a draft one changes nothing.
      credit(id, 1, false);
      expect(rows(id).slice(1)).toEqual([]);
      credit(id, 1);
      expect(rows(id).slice(1)).toEqual([
        [label.credited, "-100.00"],
        [label.open, "900.00"],
      ]);
      expect(renderInvoiceHtml(id)).not.toMatch(/Payments received|Erhaltene Zahlungen/);

      pay(id, 899.5);
      writeOffInvoice(id, { kind: "small_difference" }, { name: "Test" });
      expect(rows(id).slice(1)).toEqual([
        [label.paid, "-899.50"],
        [label.credited, "-100.00"],
        [small, "-0.50"],
        [label.open, "0.00"],
      ]);
    });
  }

  test("a credit note after the money came is not a deduction", () => {
    const id = sent();
    pay(id, 1000);
    const before = renderInvoiceHtml(id);
    credit(id, 3);
    expect(renderInvoiceHtml(id)).toBe(before);
  });

  test("a bad debt is still asked for", () => {
    const id = sent();
    pay(id, 400);
    const before = rows(id);
    writeOffInvoice(id, { kind: "bad_debt" }, { name: "Test" });
    expect(rows(id)).toEqual(before);
    expect(before.at(-1)).toEqual(["Balance Due", "600.00"]);
  });

  test("a template without the new rows keeps figures that add up", () => {
    const old = createTemplate({
      name: "Edited",
      html_content: `<table><tr><td>Total</td><td>{{formatted_total}}</td></tr>{{#has_payments}}
        <tr><td>Amount Paid</td><td>&minus;{{formatted_amount_paid}}</td></tr>
        <tr><td>Balance Due</td><td>{{formatted_balance_due}}</td></tr>{{/has_payments}}</table>`,
    });
    const id = sent({ template_id: old.id });
    pay(id, 400);
    credit(id, 1);
    expect(getInvoice(id)!.open_amount).toBe(500);
    expect(rows(id)).toEqual([
      ["Total", "1,000.00"],
      ["Amount Paid", "-400.00"],
      ["Balance Due", "600.00"],
    ]);
  });
});
