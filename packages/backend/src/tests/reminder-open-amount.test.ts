// Reminders and late fees go by what is still open on an invoice, so a credit
// note counts, and they speak the invoice's language, then the customer's,
// then the workspace's.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { type OutgoingEmail, setFallbackMailSender } from "../services/email.service";
import {
  createCreditNote,
  createInvoice,
  finaliseForSending,
  getInvoice,
  markOverdueInvoices,
  voidInvoice,
} from "../services/invoice.service";
import { applyLateFees } from "../services/late-fee.service";
import { recordPayment } from "../services/payment.service";
import { createRule, processAllReminders } from "../services/reminder.service";
import { updateSettings } from "../services/settings.service";
import { toIsoDate } from "../utils/date";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-reminder-open-amount.db";
const previousSmtpHost = process.env.SMTP_HOST;
let sent: OutgoingEmail[] = [];

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  delete process.env.SMTP_HOST;
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  setFallbackMailSender({
    isAvailable: async () => true,
    send: async (message) => {
      sent.push(message);
      return { success: true };
    },
  });
});

beforeEach(() => {
  sent = [];
  updateSettings({
    locale: "en-US",
    number_format: "1,000.00",
    date_format: "YYYY-MM-DD",
    public_url: "https://bill.example",
  });
});

afterEach(() => {
  updateSettings({ late_fee_enabled: "false" });
  for (const table of ["reminder_log", "reminder_rules"]) getDb().run(`DELETE FROM ${table}`);
  // The next test starts without anything that is due.
  getDb().run("UPDATE invoices SET due_date = NULL");
});

afterAll(() => {
  setFallbackMailSender(null);
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
  if (previousSmtpHost === undefined) delete process.env.SMTP_HOST;
  else process.env.SMTP_HOST = previousSmtpHost;
  resetEnvCache();
});

function daysAgo(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return toIsoDate(d);
}

/** Ten times 100, a week past its due date. */
function dueInvoice(
  opts: { name?: string; language?: string; locale?: string; currency?: string } = {},
) {
  const customer = createCustomer({
    name: opts.name ?? "Ada Ltd",
    email: "ada@client.example",
    language: opts.language,
  });
  const invoice = createInvoice({
    customer_id: customer.id,
    issue_date: daysAgo(21),
    due_date: daysAgo(7),
    currency: opts.currency ?? "EUR",
    locale: opts.locale,
    items: [{ description: "Work", quantity: 10, unit_price: 100 }],
  });
  return finaliseForSending(invoice.id)!.id;
}

function credit(invoiceId: string, quantity: number, issue = true) {
  const [item] = getInvoice(invoiceId)!.items;
  const note = createCreditNote(invoiceId, { items: [{ item_id: item.id, quantity }] });
  if (!note.success) throw new Error(note.error);
  if (issue) finaliseForSending(note.data.id);
  return note.data.id;
}

const pay = (invoiceId: string, amount: number) =>
  recordPayment(invoiceId, { amount, payment_date: daysAgo(3) });

/** Runs a rule for a week after the due date and returns the texts that went out. */
async function remind(body = "{{amount_due}} of {{total}}, due {{due_date}}") {
  createRule({
    name: "A week late",
    days_offset: 7,
    type: "after_due",
    email_subject: "Invoice {{invoice_number}}",
    email_body: body,
    is_active: true,
  });
  await processAllReminders();
  return sent.map((m) => m.text ?? "");
}

describe("a reminder", () => {
  test("prints a customer's name as it is, whatever is in it", async () => {
    dueInvoice({ name: "A $& B {{due_date}} $$" });
    const [text] = await remind("Hi {{customer_name}}, due {{due_date}}. {{unknown}}");
    expect(text).toContain(`Hi A $& B {{due_date}} $$, due ${daysAgo(7)}. {{unknown}}`);
  });

  test("does not go out when nothing is open, and leaves no trace", async () => {
    credit(dueInvoice(), 10);
    const settled = dueInvoice();
    credit(settled, 6);
    pay(settled, 400);
    // Stays partially paid in a workspace where this happened before the update.
    getDb().run("UPDATE invoices SET status = 'partially_paid' WHERE id = ?", [settled]);
    expect(await remind()).toEqual([]);
    expect(getDb().query("SELECT COUNT(*) AS n FROM reminder_log").get()).toEqual({ n: 0 });
  });

  test("asks for what is open after credit notes and payments", async () => {
    const id = dueInvoice();
    credit(id, 6);
    pay(id, 150);
    const [text] = await remind();
    expect(text).toContain("€250.00 of €1,000.00");
    expect(text).toContain("Amount due: €250.00");
    expect(sent[0].html).toContain("€250.00");
  });

  test("asks for everything while the credit note is a draft or voided", async () => {
    credit(dueInvoice(), 6, false);
    voidInvoice(credit(dueInvoice(), 6));
    for (const text of await remind()) expect(text).toContain("€1,000.00 of €1,000.00");
    expect(sent).toHaveLength(2);
  });

  test("is in the workspace's language when invoice and customer have none", async () => {
    updateSettings({ locale: "tr-TR", number_format: "", date_format: "" });
    dueInvoice({ currency: "TRY" });
    const [text] = await remind("{{amount_due}}, {{due_date}}");
    expect(text).toStartWith("₺1.000,00, ");
    expect(text).toContain("Ödenecek tutar: ₺1.000,00");
    const day = new Date(`${daysAgo(7)}T00:00:00`).toLocaleDateString("tr-TR", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
    expect(text).toContain(`Son ödeme tarihi: ${day}`);
    expect(sent[0].html).toContain("Faturayı görüntüle");
    expect(sent[0].html).toContain('<html lang="tr"');
  });

  test("keeps the number format from Settings, as the invoice prints it", async () => {
    updateSettings({ locale: "en-US", number_format: "1.000,00" });
    dueInvoice();
    const [text] = await remind();
    expect(text).toContain("Amount due: 1.000,00\u00a0€");
  });

  test("takes the customer's language before the workspace's, and the invoice's before both", async () => {
    updateSettings({ locale: "tr-TR" });
    dueInvoice({ language: "de-DE" });
    dueInvoice({ language: "de-DE", locale: "fr-FR" });
    const texts = await remind();
    expect(texts.filter((t) => t.includes("Offener Betrag: 1.000,00\u00a0€"))).toHaveLength(1);
    expect(texts.filter((t) => t.includes("Montant dû: 1\u202f000,00\u00a0€"))).toHaveLength(1);
  });
});

describe("a late fee", () => {
  function charge(type: "percentage" | "fixed", value: string) {
    updateSettings({
      late_fee_enabled: "true",
      late_fee_type: type,
      late_fee_value: value,
      late_fee_grace_days: "0",
      late_fee_frequency: "once",
    });
    markOverdueInvoices();
    applyLateFees();
  }
  /** The fee lines of an invoice. */
  const fees = (id: string) =>
    getInvoice(id)!
      .items.slice(1)
      .map((i) => [i.description, i.line_total]);

  for (const type of ["percentage", "fixed"] as const) {
    test(`${type}: none when nothing is open`, () => {
      const id = dueInvoice();
      const overdue = dueInvoice();
      markOverdueInvoices();
      credit(id, 10);
      credit(overdue, 10);
      charge(type, "5");
      for (const each of [id, overdue]) {
        expect(fees(each)).toEqual([]);
        expect(getInvoice(each)).toMatchObject({ total: 1000, open_amount: 0 });
      }
    });
  }

  test("a percentage is taken from the total less credit notes, not less payments", () => {
    const id = dueInvoice();
    credit(id, 6);
    pay(id, 150);
    const drafted = dueInvoice();
    credit(drafted, 6, false);
    charge("percentage", "5");
    expect(fees(id)).toEqual([["Late payment fee", 20]]);
    expect(getInvoice(id)).toMatchObject({ total: 1020, open_amount: 270 });
    expect(fees(drafted)).toEqual([["Late payment fee", 50]]);
  });

  test("a fixed one stays what it is", () => {
    const id = dueInvoice();
    credit(id, 6);
    charge("fixed", "15");
    expect(fees(id)).toEqual([["Late payment fee", 15]]);
  });

  test("its line is in the invoice's, the customer's or the workspace's language", () => {
    updateSettings({ locale: "tr-TR" });
    const cases: Array<[Parameters<typeof dueInvoice>[0], string]> = [
      [{}, "Gecikme ücreti"],
      [{ language: "de-DE" }, "Verzugsgebühr"],
      [{ language: "de-DE", locale: "es-ES" }, "Recargo por demora"],
      [{ language: "fr-FR" }, "Pénalité de retard"],
      [{ language: "nl-NL" }, "Late payment fee"],
    ];
    const ids = cases.map(([opts]) => dueInvoice(opts));
    charge("fixed", "15");
    expect(ids.map((id) => fees(id)[0][0])).toEqual(cases.map(([, text]) => text));
  });
});
