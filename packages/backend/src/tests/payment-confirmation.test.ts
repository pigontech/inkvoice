// The email that tells a customer their payment arrived: what it says, who
// gets it, when it goes out by itself and when it is asked for. A payment gets
// one by itself at most, however often it is reported. Mail, Stripe and PayPal
// are mocked.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed, seedDemoData } from "../database/seed";
import { runPluginMigrations } from "../plugins/runner";
import { setPluginEnabled } from "../plugins/settings";
import { createCustomer } from "../services/customer.service";
import { DOCUMENT_WORDS } from "../services/document-words";
import {
  type OutgoingEmail,
  type SendEmailResult,
  setFallbackMailSender,
} from "../services/email.service";
import { PAYMENT_TEXTS } from "../services/email-templates";
import {
  type CreditNoteLine,
  createCreditNote,
  createInvoice,
  finaliseForSending,
  getInvoice,
} from "../services/invoice.service";
import { listPayments, type Payment, recordPayment } from "../services/payment.service";
import {
  confirmPayment,
  listConfirmations,
  sendPaymentConfirmation,
} from "../services/payment-confirmation.service";
import { paypalGateway } from "../services/payment-gateways/paypal.gateway";
import { updateSettings } from "../services/settings.service";
import { processStripeEvent, setStripeConfiguredChecker } from "../services/stripe.service";
import { backgroundDone } from "../utils/background";
import { resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";

const TEST_DB = "./data/test-payment-confirmation.db";
const PAYPAL_ENV = ["PAYPAL_CLIENT_ID", "PAYPAL_SECRET", "PAYPAL_WEBHOOK_ID"];
const previousSmtpHost = process.env.SMTP_HOST;
const realFetch = globalThis.fetch;
const MAIN = "ada@client.example";
const BOOKS = "books@client.example";
let app: Hono;
let token: string;
/** Somebody who may record payments and not send anything. */
let bookkeeper: string;
let sent: OutgoingEmail[] = [];
let emailAvailable = true;
/** What the mail server answers to the email, after waiting as long as it likes. */
let answer: (message: OutgoingEmail) => Promise<SendEmailResult | null>;

const OK: SendEmailResult = { success: true };
const REFUSED: SendEmailResult = { success: false, error: "550 No such user" };

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "confirmationpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  delete process.env.SMTP_HOST;
  for (const key of PAYPAL_ENV) process.env[key] = "pp_test";
  resetEnvCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  setStripeConfiguredChecker(() => true);
  runPluginMigrations();
  setPluginEnabled("camt-import", true);
  const login = await call("POST", "/auth/login", {
    username: "admin",
    password: "confirmationpass",
  });
  token = login.json.data.token;
  getDb().run(
    "INSERT INTO users (id, username, password_hash, is_admin, is_active, role) VALUES ('books', 'books', 'x', 0, 1, NULL)",
  );
  getDb().run(
    "INSERT INTO user_permissions (user_id, resource, action) VALUES ('books', 'invoices', 'update')",
  );
  bookkeeper = await signToken({ sub: "books", username: "books", is_admin: false });
  setFallbackMailSender({
    isAvailable: async () => emailAvailable,
    send: async (message) => {
      const result = await answer(message);
      if (result?.success) sent.push(message);
      return result;
    },
  });
});

beforeEach(() => {
  sent = [];
  emailAvailable = true;
  answer = async () => OK;
  updateSettings({
    company_name: "Acme",
    payment_confirmation_enabled: "true",
    payment_email_subject: "",
    payment_email_body: "",
    email_bcc: "",
    email_footer_text: "",
    public_url: "https://bill.example",
    locale: "en-US",
    date_format: "",
    number_format: "",
    stripe_enabled: "true",
  });
});

afterEach(async () => {
  await backgroundDone();
  globalThis.fetch = realFetch;
});

afterAll(() => {
  setFallbackMailSender(null);
  setStripeConfiguredChecker(null);
  for (const key of PAYPAL_ENV) delete process.env[key];
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
  if (previousSmtpHost === undefined) delete process.env.SMTP_HOST;
  else process.env.SMTP_HOST = previousSmtpHost;
  resetEnvCache();
});

async function call(method: string, path: string, body?: unknown, auth = token) {
  const form = body instanceof FormData;
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${auth}`,
      ...(!form && { "Content-Type": "application/json" }),
    },
    body: form ? body : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as any };
}

interface InvoiceOptions {
  total?: number;
  currency?: string;
  /** The customer's language, and the invoice's own. */
  language?: string;
  locale?: string;
  email?: string;
  extra?: Record<string, unknown>;
}

function sentInvoice(opts: InvoiceOptions = {}) {
  const customer = createCustomer({
    name: "Ada Ltd",
    email: opts.email ?? MAIN,
    language: opts.language,
  });
  const invoice = createInvoice({
    customer_id: customer.id,
    issue_date: "2026-12-01",
    currency: opts.currency ?? "EUR",
    locale: opts.locale,
    items: [{ description: "Work", quantity: 1, unit_price: opts.total ?? 100 }],
    ...opts.extra,
  });
  return finaliseForSending(invoice.id)!;
}

/** Issues a credit note for the invoice, or for some of its lines. */
function credit(invoiceId: string, items?: CreditNoteLine[]) {
  const note = createCreditNote(invoiceId, { items });
  if (!note.success) throw new Error(note.error);
  return finaliseForSending(note.data.id)!;
}

const pay = (invoiceId: string, body: Record<string, unknown> = {}, auth = token) =>
  call(
    "POST",
    `/invoices/${invoiceId}/payments`,
    { amount: 100, payment_date: "2026-12-05", method: "bank_transfer", ...body },
    auth,
  );

/** Records a payment without anything that follows one. */
function silently(invoiceId: string, data: Partial<Payment> = {}): Payment {
  const result = recordPayment(invoiceId, {
    amount: 100,
    payment_date: "2026-12-05",
    ...data,
  } as Parameters<typeof recordPayment>[1]);
  if (!result.success) throw new Error(result.error);
  return result.data;
}

const confirmations = (invoiceId: string) => [...listConfirmations(invoiceId).values()];
const rowCount = () =>
  (getDb().query("SELECT COUNT(*) AS n FROM payment_confirmations").get() as { n: number }).n;

/** The label and value pairs of the plain text part. */
const rowsOf = (email: OutgoingEmail) =>
  (email.text ?? "")
    .split("\n\n")
    .find((part) => part.split("\n").length > 1)!
    .split("\n");

describe("what the email says", () => {
  test("a part payment: how much, when, how and what is still open", async () => {
    updateSettings({ email_bcc: "archive@business.example" });
    const invoice = sentInvoice();
    await pay(invoice.id, {
      amount: 40,
      reference: "SECRET-REF",
      notes: "internal note",
      send_confirmation: true,
    });
    const [email] = sent;
    expect(email).toMatchObject({ to: MAIN, cc: [], bcc: ["archive@business.example"] });
    expect(email.attachments ?? []).toEqual([]);
    expect(email.subject).toBe(`We received your payment for invoice ${invoice.invoice_number}`);
    expect(email.text).toStartWith(
      `Hi Ada Ltd,\n\nThank you. We received your payment for invoice ${invoice.invoice_number}.`,
    );
    expect(rowsOf(email)).toEqual([
      "Amount received: €40.00",
      "Date: Dec 5, 2026",
      "Method: Bank transfer",
      "Invoice total: €100.00",
      "Still open: €60.00",
    ]);
    for (const part of [email.html, email.text!]) {
      expect(part).toContain("€60.00");
      expect(part).not.toContain("paid in full");
      expect(part).not.toContain("SECRET-REF");
      expect(part).not.toContain("internal note");
      expect(part).toContain(`https://bill.example/public/invoice/${invoice.share_token}`);
    }
  });

  test("the last payment says the invoice is paid in full", async () => {
    const { id } = sentInvoice();
    await pay(id, { amount: 40, send_confirmation: false });
    await pay(id, { amount: 60, method: "other", send_confirmation: true });
    expect(rowsOf(sent[0])).toEqual([
      "Amount received: €60.00",
      "Date: Dec 5, 2026",
      "Invoice total: €100.00",
      "Received so far, this payment included: -€100.00",
      "Still open: €0.00",
    ]);
    expect(sent[0].text).toContain("The invoice is paid in full.");
    expect(sent[0].html).toContain("The invoice is paid in full.");

    await pay(sentInvoice().id, { send_confirmation: true });
    expect(rowsOf(sent[1]).at(-1)).toBe("Invoice total: €100.00");
    expect(sent[1].html).not.toContain("Still open");
  });

  test("an early-payment discount and an issued credit note count", async () => {
    const discounted = sentInvoice({
      extra: { cash_discount_type: "percentage", cash_discount_value: 2, cash_discount_days: 30 },
    });
    await pay(discounted.id, { amount: 98, apply_cash_discount: true, send_confirmation: true });
    expect(getInvoice(discounted.id)!.status).toBe("paid");
    expect(rowsOf(sent[0]).slice(-4)).toEqual([
      "Invoice total: €100.00",
      "Early payment discount: -€2.00",
      "Received so far, this payment included: -€98.00",
      "Still open: €0.00",
    ]);
    expect(sent[0].text).toContain("The invoice is paid in full.");

    const credited = sentInvoice({
      extra: { items: [{ description: "Days", quantity: 10, unit_price: 10 }] },
    });
    credit(credited.id, [{ item_id: credited.items[0].id, quantity: 3 }]);
    await pay(credited.id, { amount: 50, send_confirmation: true });
    const rows = (paid: string, open: string) => [
      "Invoice total: €100.00",
      "Credit notes: -€30.00",
      `Received so far, this payment included: -€${paid}`,
      `Still open: €${open}`,
    ];
    expect(rowsOf(sent[1]).slice(-4)).toEqual(rows("50.00", "20.00"));
    await pay(credited.id, { amount: 20, send_confirmation: true });
    expect(rowsOf(sent[2]).slice(-4)).toEqual(rows("70.00", "0.00"));
    expect(sent[2].text).toContain("The invoice is paid in full.");
  });

  test("no sum where the rows would not add up: more was paid than needed", async () => {
    const { id, items } = sentInvoice({
      extra: { items: [{ description: "Days", quantity: 10, unit_price: 10 }] },
    });
    await pay(id, { send_confirmation: false });
    credit(id, [{ item_id: items[0].id, quantity: 3 }]);
    const [payment] = listPayments(id);
    expect(await sendPaymentConfirmation(payment.id, { asked: true })).toEqual({ success: true });
    expect(rowsOf(sent[0]).slice(-2)).toEqual(["Invoice total: €100.00", "Credit notes: -€30.00"]);
    expect(sent[0].text).not.toContain("Still open");
  });

  test("a currency without decimals", async () => {
    const { id } = sentInvoice({ total: 12000, currency: "JPY" });
    await pay(id, { amount: 5000, send_confirmation: true });
    expect(rowsOf(sent[0])).toEqual([
      "Amount received: ¥5,000",
      "Date: Dec 5, 2026",
      "Method: Bank transfer",
      "Invoice total: ¥12,000",
      "Still open: ¥7,000",
    ]);
  });

  test("the language of the invoice, then the customer, then the workspace, then English", async () => {
    const heading = async (opts: InvoiceOptions, locale = "en-US") => {
      updateSettings({ locale });
      await pay(sentInvoice(opts).id, { send_confirmation: true });
      const { html } = sent.at(-1)!;
      return Object.keys(PAYMENT_TEXTS).find((lang) => html.includes(PAYMENT_TEXTS[lang].heading));
    };
    for (const lang of ["en-US", "tr-TR", "de-DE", "es-ES", "fr-FR"]) {
      expect(await heading({ locale: lang, language: "en-US" }, "tr-TR")).toBe(lang.slice(0, 2));
    }
    expect(await heading({ language: "de-DE" }, "tr-TR")).toBe("de");
    expect(await heading({}, "tr-TR")).toBe("tr");
    expect(await heading({}, "ja-JP")).toBe("en");
  });

  test("amounts and dates in the customer's language, or the workspace's formats", async () => {
    await pay(sentInvoice({ language: "de-DE" }).id, { send_confirmation: true });
    expect(rowsOf(sent[0])).toEqual([
      "Erhaltener Betrag: 100,00\u00a0€",
      "Datum: 5. Dez. 2026",
      "Zahlungsart: Überweisung",
      "Rechnungsbetrag: 100,00\u00a0€",
    ]);
    updateSettings({ date_format: "DD.MM.YYYY" });
    await pay(sentInvoice().id, { send_confirmation: true });
    expect(rowsOf(sent[1])[1]).toBe("Date: 05.12.2026");
  });

  test("every language has every text, and the app's own names for the methods", () => {
    const locales = join(import.meta.dir, "../../../frontend/src/i18n/locales");
    for (const [lang, texts] of Object.entries(PAYMENT_TEXTS)) {
      expect(Object.keys(texts)).toEqual(Object.keys(PAYMENT_TEXTS.en));
      const words = DOCUMENT_WORDS[lang as keyof typeof DOCUMENT_WORDS];
      const names = JSON.parse(readFileSync(join(locales, `${lang}.json`), "utf-8")).record_payment;
      const { credit, paypal, ...methods } = words.methods;
      expect(methods).toEqual({
        bank_transfer: names.method_bank,
        cash: names.method_cash,
        card: names.method_card,
        check: names.method_check,
        direct_debit: names.method_direct_debit,
        other: names.method_other,
      });
      expect(paypal).toBe("PayPal");
      // The app says "credit (credit note)", which means nothing to a customer.
      expect(credit).toBeTruthy();
      expect(credit).not.toBe(names.method_credit);
    }
  });

  test("no button for an unpublished invoice, or without a public address", async () => {
    const unpublished = sentInvoice();
    getDb().run("UPDATE invoices SET is_published = 0 WHERE id = ?", [unpublished.id]);
    await pay(unpublished.id, { send_confirmation: true });
    updateSettings({ public_url: "" });
    await pay(sentInvoice().id, { send_confirmation: true });
    expect(sent).toHaveLength(2);
    for (const { html, text } of sent) {
      expect(html).not.toContain("View invoice");
      expect(text).not.toContain("View invoice");
    }
  });

  test("a saved subject and body take its place, the subject on one line", async () => {
    updateSettings({
      payment_email_subject: "Paid:\r\nBcc: x@else.example {{invoice_number}}",
      payment_email_body:
        "{{customer_name}}: {{amount_paid}} on {{payment_date}} by {{payment_method}}, {{amount_due}} of {{total}} open. {{from_name}} {{currency}} {{public_url}} {{footer}}",
      email_footer_text: "Thanks!",
    });
    const invoice = sentInvoice();
    await pay(invoice.id, { amount: 40, send_confirmation: true });
    expect(sent[0].subject).toBe(`Paid: Bcc: x@else.example ${invoice.invoice_number}`);
    expect(sent[0].text).toMatch(
      /^Ada Ltd: €40\.00 on Dec 5, 2026 by Bank transfer, €60\.00 of €100\.00 open\. Acme EUR https:.+ Thanks!$/,
    );
  });

  test("the settings are checked on save", async () => {
    const save = (body: Record<string, string>) => call("PUT", "/settings", body);
    expect((await save({ payment_confirmation_enabled: "yes" })).status).toBe(400);
    expect((await save({ payment_confirmation_enabled: "false" })).status).toBe(200);
    expect((await save({ payment_email_body: "{{#open}}" })).status).toBe(400);
    expect((await save({ payment_email_body: "Paid {{total}}" })).status).toBe(200);
  });
});

describe("who gets it", () => {
  test("the invoice's own addresses, the first as To and the others as CC", async () => {
    const customer = createCustomer({ name: "Two", email: MAIN, extra_emails: BOOKS });
    const invoice = createInvoice({
      customer_id: customer.id,
      issue_date: "2026-12-01",
      currency: "EUR",
      email_to: `${MAIN}, ${BOOKS}`,
      items: [{ description: "Work", quantity: 1, unit_price: 100 }],
    });
    finaliseForSending(invoice.id);
    const { json } = await pay(invoice.id, { send_confirmation: true });
    expect(sent[0]).toMatchObject({ to: MAIN, cc: [BOOKS] });
    expect(json.confirmation).toMatchObject({
      status: "sent",
      sent_to: `${MAIN}, ${BOOKS}`,
      error: null,
    });
    expect(json.confirmation.sent_at).toBeTruthy();
  });

  test("nobody, without a trace, when there is no address or no mail server", async () => {
    const before = rowCount();
    await pay(sentInvoice({ email: "" }).id);
    emailAvailable = false;
    await pay(sentInvoice().id);
    // The server went away between the check and the send.
    emailAvailable = true;
    answer = async () => null;
    await pay(sentInvoice().id);
    await backgroundDone();
    expect(sent).toHaveLength(0);
    expect(rowCount()).toBe(before);
  });

  test("the reason, when somebody asked for it", async () => {
    const none = await pay(sentInvoice({ email: "" }).id, { send_confirmation: true });
    expect(none.status).toBe(201);
    expect(none.json.confirmation).toEqual({
      status: "failed",
      sent_to: null,
      error: "No recipient email address",
      sent_at: null,
    });
    emailAvailable = false;
    const off = await pay(sentInvoice().id, { send_confirmation: true });
    expect(off.json.confirmation.error).toBe("Email is not configured");
  });

  test("never for a credit note", async () => {
    const note = credit(sentInvoice().id);
    getDb().run(
      "INSERT INTO payments (id, invoice_id, amount, payment_date) VALUES ('on-a-note', ?, 100, '2026-12-05')",
      [note.id],
    );
    const result = await sendPaymentConfirmation("on-a-note", { asked: true });
    expect(result).toMatchObject({ success: false, status: 400 });
    expect(confirmations(note.id)).toEqual([]);
  });
});

describe("the setting and the request", () => {
  test("left out, the setting decides, in the background", async () => {
    const on = sentInvoice();
    const res = await pay(on.id, { amount: 40 });
    expect(res.json).not.toHaveProperty("confirmation");
    await backgroundDone();
    expect(sent).toHaveLength(1);
    expect(sent[0].html).toContain(`https://bill.example/public/invoice/${on.share_token}`);

    for (const value of ["false", null]) {
      if (value) updateSettings({ payment_confirmation_enabled: value });
      else getDb().run("DELETE FROM settings WHERE key = 'payment_confirmation_enabled'");
      const { id } = sentInvoice();
      await pay(id, { amount: 40 });
      await call("POST", `/invoices/${id}/mark-paid`);
      await backgroundDone();
      expect(confirmations(id)).toEqual([]);
    }
    expect(sent).toHaveLength(1);
  });

  test("true and false win over the setting; anything else is refused", async () => {
    const { id } = sentInvoice();
    await pay(id, { amount: 10, send_confirmation: false });
    await backgroundDone();
    expect(sent).toHaveLength(0);
    updateSettings({ payment_confirmation_enabled: "false" });
    await pay(id, { amount: 10, send_confirmation: true });
    expect(sent).toHaveLength(1);

    for (const send_confirmation of ["true", 1, null]) {
      expect((await pay(id, { amount: 10, send_confirmation })).status).toBe(400);
      const marked = await call("POST", `/invoices/${id}/mark-paid`, { send_confirmation });
      expect(marked.status).toBe(400);
      const batch = { ids: [id], action: "mark-paid", send_confirmation };
      expect((await call("POST", "/invoices/batch", batch)).status).toBe(400);
    }
    expect(getInvoice(id)!.amount_paid).toBe(20);
  });

  test("customer credit used up sends nothing unless asked for", async () => {
    const { id } = sentInvoice();
    await pay(id, { amount: 40, method: "credit" });
    await backgroundDone();
    expect(sent).toHaveLength(0);
    await pay(id, { amount: 40, method: "credit", send_confirmation: true });
    expect(rowsOf(sent[0])).toContain("Method: Customer credit");
  });

  test("asking for it needs the right to send, before anything is recorded", async () => {
    const { id } = sentInvoice();
    const send_confirmation = true;
    const form = new FormData();
    form.append("file", new File([statement([id])], "statement.xml"));
    form.append("send_confirmation", "true");
    for (const res of [
      await pay(id, { send_confirmation }, bookkeeper),
      await call("POST", `/invoices/${id}/mark-paid`, { send_confirmation }, bookkeeper),
      await call(
        "POST",
        "/invoices/batch",
        { ids: [id], action: "mark-paid", send_confirmation },
        bookkeeper,
      ),
      await call("POST", "/plugins/camt-import/import", form, bookkeeper),
    ]) {
      expect(res.status).toBe(403);
    }
    expect(getInvoice(id)!.amount_paid).toBe(0);

    // The workspace's own setting is no request of theirs.
    const recorded = await pay(id, { amount: 40 }, bookkeeper);
    expect(recorded.status).toBe(201);
    await backgroundDone();
    expect(sent).toHaveLength(1);
    const again = `/invoices/${id}/payments/${recorded.json.data.id}/send-confirmation`;
    expect((await call("POST", again, undefined, bookkeeper)).status).toBe(403);
  });

  test("mark as paid confirms what was still open, and nothing when nothing was", async () => {
    const { id } = sentInvoice();
    await pay(id, { amount: 40, send_confirmation: false });
    const marked = await call("POST", `/invoices/${id}/mark-paid`, { send_confirmation: true });
    expect(marked.json.data.status).toBe("paid");
    expect(marked.json.confirmation.status).toBe("sent");
    expect(rowsOf(sent[0])[0]).toBe("Amount received: €60.00");

    const free = sentInvoice({ total: 0 });
    const res = await call("POST", `/invoices/${free.id}/mark-paid`, { send_confirmation: true });
    expect(res.json).toMatchObject({ success: true, confirmation: null });
    expect(sent).toHaveLength(1);
  });
});

describe("a failed or slow email", () => {
  test("does not undo the payment, and can be sent by hand", async () => {
    answer = async () => REFUSED;
    const { id } = sentInvoice();
    const recorded = await pay(id, { send_confirmation: true });
    expect(recorded.status).toBe(201);
    expect(recorded.json.confirmation).toMatchObject({
      status: "failed",
      sent_to: MAIN,
      error: "550 No such user",
    });
    expect(getInvoice(id)!.status).toBe("paid");

    const path = `/invoices/${id}/payments/${recorded.json.data.id}/send-confirmation`;
    const failed = await call("POST", path);
    expect(failed.status).toBe(502);
    expect(failed.json).toEqual({ success: false, error: "550 No such user" });

    answer = async () => OK;
    for (const times of [1, 2]) {
      expect((await call("POST", path)).status).toBe(200);
      expect(sent).toHaveLength(times);
    }
    const list = await call("GET", `/invoices/${id}/payments`);
    expect(list.json.data[0].confirmation).toMatchObject({ status: "sent", error: null });

    // By itself it never goes out again.
    expect(await sendPaymentConfirmation(recorded.json.data.id)).toMatchObject({ status: 409 });
    expect(sent).toHaveLength(2);
  });

  test("the send route needs a payment of that invoice", async () => {
    const one = sentInvoice();
    const other = sentInvoice();
    const payment = silently(one.id);
    for (const path of [
      `/invoices/${other.id}/payments/${payment.id}`,
      `/invoices/${one.id}/payments/nope`,
      `/invoices/nope/payments/${payment.id}`,
    ]) {
      expect((await call("POST", `${path}/send-confirmation`)).status).toBe(404);
    }
    emailAvailable = false;
    const off = await call("POST", `/invoices/${one.id}/payments/${payment.id}/send-confirmation`);
    expect(off.status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  test("a payment without one lists null", async () => {
    const { id } = sentInvoice();
    silently(id);
    const list = await call("GET", `/invoices/${id}/payments`);
    expect(list.json.data[0].confirmation).toBeNull();
  });

  test("one that takes too long is still on its way, and only one at a time", async () => {
    let arrive = () => {};
    answer = async () => {
      await new Promise<void>((resolve) => {
        arrive = resolve;
      });
      return OK;
    };
    const { id } = sentInvoice();
    const payment = silently(id);
    expect(await confirmPayment(payment, undefined, 5)).toMatchObject({
      status: "sending",
      sent_to: MAIN,
      sent_at: null,
    });
    const second = await call("POST", `/invoices/${id}/payments/${payment.id}/send-confirmation`);
    expect(second.status).toBe(409);
    arrive();
    await backgroundDone();
    expect(sent).toHaveLength(1);
    expect(confirmations(id)).toMatchObject([{ status: "sent" }]);
  });

  test("one the server stopped in the middle of counts as failed and waits for a person", async () => {
    const { id } = sentInvoice();
    const payment = silently(id);
    getDb().run(
      `INSERT INTO payment_confirmations (payment_id, status, sent_to, created_at)
       VALUES (?, 'sending', ?, datetime('now', '-11 minutes'))`,
      [payment.id, MAIN],
    );
    expect(confirmations(id)).toMatchObject([{ status: "failed", error: "interrupted" }]);
    expect(await sendPaymentConfirmation(payment.id)).toMatchObject({ status: 409 });
    expect(sent).toHaveLength(0);
    expect(await sendPaymentConfirmation(payment.id, { asked: true })).toEqual({ success: true });
    expect(confirmations(id)).toMatchObject([{ status: "sent", error: null }]);
  });

  test("goes when the payment goes", async () => {
    const { id } = sentInvoice();
    const { json } = await pay(id, { send_confirmation: true });
    const before = rowCount();
    await call("DELETE", `/invoices/${id}/payments/${json.data.id}`);
    expect(rowCount()).toBe(before - 1);
  });
});

describe("online payments", () => {
  const stripeEvent = (type: string, object: unknown) => ({ type, data: { object } }) as any;
  const checkout = (invoiceId: string, reference: string, status = "paid") =>
    stripeEvent("checkout.session.completed", {
      id: `cs_${reference}`,
      payment_status: status,
      payment_intent: reference,
      amount_total: 10000,
      currency: "eur",
      metadata: { invoice_id: invoiceId },
    });

  test("a Stripe checkout twice, and twice at the same time, sends one email", async () => {
    const { id } = sentInvoice();
    await processStripeEvent(checkout(id, "pi_c1"));
    await processStripeEvent(checkout(id, "pi_c1"));
    await backgroundDone();
    expect(sent).toHaveLength(1);
    expect(rowsOf(sent[0])).toContain("Method: Card");

    const event = checkout(sentInvoice().id, "pi_c2");
    await Promise.all([processStripeEvent(event), processStripeEvent(event)]);
    await backgroundDone();
    expect(sent).toHaveLength(2);
  });

  test("a SEPA debit sends it when the money arrives, once", async () => {
    const { id } = sentInvoice();
    await processStripeEvent(checkout(id, "pi_debit", "unpaid"));
    await backgroundDone();
    expect(sent).toHaveLength(0);
    const settled = stripeEvent("payment_intent.succeeded", {
      id: "pi_debit",
      amount: 10000,
      currency: "eur",
      metadata: { invoice_id: id },
    });
    await Promise.all([processStripeEvent(settled), processStripeEvent(settled)]);
    await processStripeEvent(settled);
    await backgroundDone();
    expect(sent).toHaveLength(1);
    expect(rowsOf(sent[0])).toContain("Method: Direct debit");
  });

  test("PayPal sends one and calls it PayPal", async () => {
    globalThis.fetch = (async () =>
      Response.json({
        access_token: "pp_token",
        verification_status: "SUCCESS",
        purchase_units: [
          { payments: { captures: [{ id: "CAPTURE-C", amount: { value: "100.00" } }] } },
        ],
      })) as unknown as typeof fetch;
    const { id } = sentInvoice();
    const request = {
      rawBody: JSON.stringify({
        event_type: "CHECKOUT.ORDER.APPROVED",
        resource: { id: "ORDER-C", purchase_units: [{ reference_id: id }] },
      }),
      headers: {},
    };
    await Promise.all([paypalGateway.handleWebhook(request), paypalGateway.handleWebhook(request)]);
    await backgroundDone();
    expect(sent).toHaveLength(1);
    expect(rowsOf(sent[0])).toContain("Method: PayPal");
  });

  test("the webhook does not wait for the email", async () => {
    let arrive = () => {};
    answer = async () => {
      await new Promise<void>((resolve) => {
        arrive = resolve;
      });
      return OK;
    };
    const { id } = sentInvoice();
    await processStripeEvent(checkout(id, "pi_c3"));
    expect(getInvoice(id)!.status).toBe("paid");
    expect(sent).toHaveLength(0);
    // The email gets as far as the mail server before it can arrive.
    await Bun.sleep(5);
    arrive();
    await backgroundDone();
    expect(sent).toHaveLength(1);
  });

  test("nothing with the setting off", async () => {
    updateSettings({ payment_confirmation_enabled: "false" });
    const { id } = sentInvoice();
    await processStripeEvent(checkout(id, "pi_c4"));
    await backgroundDone();
    expect(confirmations(id)).toEqual([]);
    expect(sent).toHaveLength(0);
  });
});

/** A bank statement that pays each invoice in full. */
function statement(invoiceIds: string[]): string {
  const entries = invoiceIds.map((id) => {
    const { invoice_number, total } = getInvoice(id)!;
    return `<Ntry><Amt Ccy="EUR">${total.toFixed(2)}</Amt><CdtDbtInd>CRDT</CdtDbtInd>
      <ValDt><Dt>2026-12-05</Dt></ValDt><NtryDtls><TxDtls><Refs><EndToEndId>${id}</EndToEndId></Refs>
      <RmtInf><Ustrd>${invoice_number}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`;
  });
  return `<Document><BkToCstmrStmt><Stmt>${entries.join("")}</Stmt></BkToCstmrStmt></Document>`;
}

describe("many at once", () => {
  const newInvoices = (n: number) => Array.from({ length: n }, () => sentInvoice().id);

  const bulk = (ids: string[], send_confirmation?: boolean) =>
    call("POST", "/invoices/batch", { ids, action: "mark-paid", send_confirmation });

  function camt(ids: string[], send_confirmation?: string) {
    const form = new FormData();
    form.append("file", new File([statement(ids)], "statement.xml"));
    if (send_confirmation) form.append("send_confirmation", send_confirmation);
    return call("POST", "/plugins/camt-import/import", form);
  }

  test("bulk and the bank statement: one after the other, by the setting or the request", async () => {
    let open = 0;
    let most = 0;
    answer = async () => {
      most = Math.max(most, ++open);
      await Bun.sleep(1);
      open--;
      return OK;
    };
    expect((await bulk(newInvoices(3))).json.data.succeeded).toBe(3);
    expect((await camt(newInvoices(3))).json.data.paid).toBe(3);
    await backgroundDone();
    expect(sent).toHaveLength(6);

    await bulk(newInvoices(2), false);
    await camt(newInvoices(2), "false");
    await backgroundDone();
    expect(sent).toHaveLength(6);

    updateSettings({ payment_confirmation_enabled: "false" });
    await bulk(newInvoices(2), true);
    await backgroundDone();
    await camt(newInvoices(2), "true");
    await backgroundDone();
    expect(sent).toHaveLength(10);

    const { status, json } = await camt(newInvoices(1), "yes");
    expect(status).toBe(400);
    expect(json.error).toContain("send_confirmation");
    // Two runs may overlap; one run never sends two at a time.
    expect(most).toBeLessThanOrEqual(2);
  });

  test("three failures in a row end it, and the rest can be sent by hand", async () => {
    for (const run of [bulk, camt]) {
      const ids = newInvoices(6);
      const replies = [REFUSED, REFUSED, OK, REFUSED, REFUSED, REFUSED];
      answer = async () => replies.shift() ?? OK;
      await run(ids);
      await backgroundDone();
      expect(ids.map((id) => confirmations(id)[0]?.status)).toEqual([
        "failed",
        "failed",
        "sent",
        "failed",
        "failed",
        "failed",
      ]);

      const more = newInvoices(5);
      answer = async () => REFUSED;
      await run(more);
      await backgroundDone();
      expect(more.map((id) => confirmations(id).length)).toEqual([1, 1, 1, 0, 0]);
      expect(more.every((id) => getInvoice(id)!.status === "paid")).toBe(true);

      answer = async () => OK;
      const { json } = await call("GET", `/invoices/${more[4]}/payments`);
      const path = `/invoices/${more[4]}/payments/${json.data[0].id}/send-confirmation`;
      expect((await call("POST", path)).status).toBe(200);
    }
  });

  test("a customer without an address does not count as a failure", async () => {
    const ids = [1, 2, 3, 4].map(() => sentInvoice({ email: "" }).id);
    const last = sentInvoice().id;
    await bulk([...ids, last], true);
    await backgroundDone();
    expect(confirmations(ids[0])).toMatchObject([
      { status: "failed", error: "No recipient email address" },
    ]);
    expect(confirmations(last)).toMatchObject([{ status: "sent" }]);
  });
});

test("imports and demo data stay silent", async () => {
  const before = rowCount();
  const payments = () =>
    (getDb().query("SELECT COUNT(*) AS n FROM payments").get() as { n: number }).n;
  const start = payments();
  const csv = await call("POST", "/invoices/import", {
    csv: `Customer,Email,Number,Date,Total,Paid\nImported Ltd,${MAIN},OLD-1,2026-11-01,50,50`,
    mapping: {
      0: "customer_name",
      1: "customer_email",
      2: "invoice_number",
      3: "issue_date",
      4: "total",
      5: "amount_paid",
    },
    dry_run: false,
  });
  expect(csv.status).toBe(200);
  const afterCsv = payments();
  expect(afterCsv).toBeGreaterThan(start);

  const zip = readFileSync(
    join(import.meta.dir, "fixtures/backup-import/crater-6.0.6-mysql-full.zip"),
  );
  const form = new FormData();
  form.append("backup", new File([zip], "backup.zip", { type: "application/zip" }));
  form.append("company_id", "1");
  expect((await call("POST", "/invoices/import/backup", form)).status).toBe(200);
  const afterBackup = payments();
  expect(afterBackup).toBeGreaterThan(afterCsv);

  seedDemoData();
  expect(payments()).toBeGreaterThan(afterBackup);

  await backgroundDone();
  expect(sent).toHaveLength(0);
  expect(rowCount()).toBe(before);
});

test("nothing of it on the public page or in the portal", async () => {
  const invoice = sentInvoice();
  await pay(invoice.id, { amount: 40, send_confirmation: true });
  const portal = await call("POST", `/customers/${invoice.customer_id}/portal`);
  for (const path of [
    `/public/invoices/${invoice.share_token}`,
    `/public/portal/${portal.json.data.token}`,
  ]) {
    const res = await app.request(`/api/v1${path}`);
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain("confirmation");
  }
});
