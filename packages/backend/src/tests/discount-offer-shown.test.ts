// Where a customer reads of the early-payment discount an invoice offers: the
// paper, the link, the emails and the e-invoice, all from what was stored when
// the invoice was issued.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { BUILTIN_TEMPLATES } from "../services/builtin-templates";
import { createCustomer } from "../services/customer.service";
import { type OutgoingEmail, setFallbackMailSender } from "../services/email.service";
import { createInvoice, markSent } from "../services/invoice.service";
import { sendInvoiceEmail } from "../services/invoice-send.service";
import { recordPayment } from "../services/payment.service";
import { buildInvoiceContext, renderInvoiceHtml } from "../services/pdf.service";
import { createRule, processAllReminders } from "../services/reminder.service";
import { updateSettings } from "../services/settings.service";
import { addDays } from "../utils/cash-discount";
import { formatDateStr, todayIso } from "../utils/date";
import { resetEnvCache } from "../utils/env";
import { buildXmlInvoiceData } from "../xml/build-data";

const TEST_DB = "./data/test-discount-offer-shown.db";
const TODAY = todayIso();
const UNTIL = addDays(TODAY, 10);
const previousSmtpHost = process.env.SMTP_HOST;
const mails: OutgoingEmail[] = [];
let app: Hono;

const templateId = (name: string) =>
  (getDb().query("SELECT id FROM templates WHERE name = ?").get(name) as { id: string }).id;

function draft(language = "en-GB", extra = {}): string {
  const { id: customer_id } = createCustomer({ name: "Zz", email: "ann@zz.test", language });
  return createInvoice({
    customer_id,
    issue_date: TODAY,
    due_date: addDays(TODAY, 30),
    currency: "EUR",
    items: [{ description: "Work", quantity: 1, unit_price: 1000 }],
    cash_discount_type: "percentage",
    cash_discount_value: 2,
    cash_discount_days: 10,
    ...extra,
  }).id;
}
function issued(language?: string, extra = {}): string {
  const id = draft(language, extra);
  markSent(id);
  return id;
}
/** The same words with plain spaces. */
const plain = (text: string | null | undefined) =>
  (text ?? "").replaceAll("&nbsp;", " ").replace(/\s+/g, " ").trim();

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "offertestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  delete process.env.SMTP_HOST;
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  setFallbackMailSender({
    isAvailable: async () => true,
    send: async (message) => {
      mails.push(message);
      return { success: true };
    },
  });
});

beforeEach(() => {
  mails.length = 0;
  getDb().run("UPDATE reminder_rules SET is_active = 0");
  updateSettings({
    company_name: "Acme",
    company_country: "DE",
    public_url: "https://billing.example.com",
    locale: "en-GB",
    date_format: "",
    number_format: "",
    invoice_email_body: "",
  });
});

afterAll(() => {
  setFallbackMailSender(null);
  if (previousSmtpHost === undefined) delete process.env.SMTP_HOST;
  else process.env.SMTP_HOST = previousSmtpHost;
  resetEnvCache();
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

describe("the paper", () => {
  const sentence = (language: string, extra = {}) => {
    const id = issued(language, extra);
    getDb().run("UPDATE invoices SET discount_offer_until = '2027-01-10' WHERE id = ?", [id]);
    return plain(buildInvoiceContext(id)!.early_payment_offer);
  };

  test("says it in the customer's language, with the percentage or the amount", () => {
    expect(sentence("en-GB")).toBe(
      "2% discount if you pay by 10 Jan 2027: €980.00 instead of €1,000.00",
    );
    expect(sentence("de-DE")).toBe(
      "2 % Skonto, wenn Sie bis zum 10. Jan. 2027 zahlen: 980,00 € statt 1.000,00 €",
    );
    expect(sentence("fr-FR", { cash_discount_value: 2.5 })).toBe(
      "Escompte de 2,5 % si vous payez au plus tard le 10 janv. 2027 : 975,00 € au lieu de 1 000,00 €",
    );
    expect(sentence("es-ES")).toMatch(
      /^Descuento por pronto pago del 2 % si paga a más tardar el 10 ene 2027: 980,00 € en lugar de 1\.?000,00 €$/,
    );
    expect(sentence("tr-TR", { currency: "TRY" })).toMatch(
      /^En geç 10 Oca 2027 tarihinde öderseniz %2 erken ödeme indirimi: ₺1\.000,00 yerine ₺980,00$/,
    );
    const fixed = { cash_discount_type: "amount", cash_discount_value: 20 };
    expect(sentence("de-DE", fixed)).toStartWith("20,00 € Skonto, wenn Sie bis zum");
    expect(sentence("en-GB", fixed)).toStartWith("€20.00 discount if you pay by");
  });

  test("a date with hyphens doesn't break over two lines", () => {
    updateSettings({ date_format: "YYYY-MM-DD" });
    expect(sentence("en-GB")).toStartWith(
      "2% discount if you pay by 2027-\u206001-\u206010: €980.00",
    );
  });

  test.each(BUILTIN_TEMPLATES)("$name has it once, before and after the payment", ({ name }) => {
    const id = issued("en-GB", { template_id: templateId(name) });
    const offer = "2% discount if you pay by";
    const count = () => plain(renderInvoiceHtml(id)).split(offer).length - 1;
    expect(count()).toBe(1);
    recordPayment(id, { amount: 980, payment_date: TODAY });
    getDb().run("UPDATE invoices SET discount_offer_until = '2026-01-10' WHERE id = ?", [id]);
    expect(count()).toBe(1);
    const without = issued("en-GB", { template_id: templateId(name), cash_discount_days: 0 });
    expect(renderInvoiceHtml(without)).not.toMatch(/class="[\w-]*offer"/);
  });

  test("never switches on the old row of an edited template", () => {
    const { has_cash_discount, cash_discount_deadline } = buildInvoiceContext(issued())!;
    expect({ has_cash_discount, cash_discount_deadline }).toEqual({
      has_cash_discount: false,
      cash_discount_deadline: null,
    });
  });
});

describe("the e-invoice", () => {
  test("has the sentence under the payment terms, and the offer as data", () => {
    const id = issued("de-DE", { payment_terms: "Net 30" });
    const { payment_terms, early_payment, total } = buildXmlInvoiceData(id);
    const sentence = buildInvoiceContext(id)!.early_payment_offer!;
    expect(payment_terms).toBe(`Zahlbar innerhalb von 30 Tagen ohne Abzug\n${sentence}`);
    expect(early_payment).toEqual({
      text: sentence,
      days: 10,
      until: UNTIL,
      percentage: 2,
      full_amount: 1000,
      reduced_amount: 980,
    });
    expect(total).toBe(1000);
    // It stays what it was when the invoice went out.
    recordPayment(id, { amount: 980, payment_date: TODAY });
    expect(buildXmlInvoiceData(id).early_payment).toEqual(early_payment);
  });

  test("has nothing of a discount that is not offered", () => {
    updateSettings({ company_country: "BE" });
    const data = buildXmlInvoiceData(issued("de-DE", { payment_terms: "Net 30" }));
    expect(data.payment_terms).toBe("Zahlbar innerhalb von 30 Tagen ohne Abzug");
    expect(data.early_payment).toBeNull();
    expect(buildXmlInvoiceData(issued()).payment_terms).toBeNull();
  });
});

describe("the emails", () => {
  const until = formatDateStr(UNTIL, undefined, "en-GB");
  const offer = `2% discount if you pay by ${until}: €980.00 instead of €1,000.00`;
  const remind = async (body: string) => {
    createRule({
      name: "Before",
      type: "before_due",
      days_offset: 30,
      email_subject: "Reminder",
      email_body: body,
      is_active: true,
    });
    await processAllReminders();
    return mails.at(-1)!;
  };

  test("the invoice email has it while it runs", async () => {
    const id = draft();
    await sendInvoiceEmail(id, {});
    expect(mails[0].text).toContain(`\n\n${offer}\n\n`);
    expect(mails[0].html).toContain(offer);

    recordPayment(id, { amount: 500, payment_date: TODAY });
    await sendInvoiceEmail(id, {});
    expect(mails[1].text).toContain(
      `\n\nEarly payment discount: €480.00 until ${until}, then €500.00\n\n`,
    );

    getDb().run("UPDATE invoices SET discount_offer_until = '2026-01-10' WHERE id = ?", [id]);
    await sendInvoiceEmail(id, {});
    expect(mails[2].text).not.toMatch(/discount/i);
  });

  test("a saved text has it where it names it, and no gap without one", async () => {
    updateSettings({
      invoice_email_body: "Total {{total}}\n\n{{early_payment_offer}}\n\nThanks",
    });
    await sendInvoiceEmail(issued(), {});
    expect(mails[0].text).toBe(`Total €1,000.00\n\n${offer}\n\nThanks`);
    await sendInvoiceEmail(issued("en-GB", { cash_discount_days: 0 }), {});
    expect(mails[1].text).toBe("Total €1,000.00\n\nThanks");
  });

  test("a reminder has it under the amount, or where the rule names it", async () => {
    getDb().run("UPDATE invoices SET due_date = NULL");
    issued();
    expect((await remind("Hello")).text).toMatch(
      new RegExp(`^Hello\\n\\nAmount due: €1,000.00\\n.*\\n\\n${offer}$`),
    );
    getDb().run("UPDATE reminder_rules SET is_active = 0");
    const { text } = await remind("Hello, {{early_payment_offer}}!");
    expect(text).toStartWith(`Hello, ${offer}!\n\nAmount due`);
    expect(text!.split(offer)).toHaveLength(2);
  });
});
