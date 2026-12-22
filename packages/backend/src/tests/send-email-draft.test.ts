// The send dialog starts from the email as it would go out: subject, text and
// the e-invoice file. Text edited there is sent as typed, with copies (CC) and
// hidden copies (BCC), the latter also from a global setting.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { type OutgoingEmail, setFallbackMailSender } from "../services/email.service";
import { plainTextEmailHtml, quoteDeliveryEmail } from "../services/email-templates";
import { createInvoice, finaliseForSending, getInvoice } from "../services/invoice.service";
import { createQuote, getQuote } from "../services/quote.service";
import { updateSettings } from "../services/settings.service";
import { parseAddressList, readBcc, readCc } from "../utils/email-address";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-send-email-draft.db";
const previousSmtpHost = process.env.SMTP_HOST;
const sent: OutgoingEmail[] = [];
let app: Hono;
let token: string;
let customerId: string;

async function authed(path: string, opts: RequestInit = {}) {
  return app.request(
    new Request(`http://localhost${path}`, {
      ...opts,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    }),
  );
}

const post = (path: string, body: unknown) =>
  authed(path, { method: "POST", body: JSON.stringify(body) });

const emailDraft = async (kind: "invoices" | "quotes", id: string) =>
  ((await (await post(`/api/v1/${kind}/${id}/email-draft`, {})).json()) as any).data;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "senddrafttestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  delete process.env.SMTP_HOST;
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "senddrafttestpass" }),
  });
  token = ((await res.json()) as any).data.token;

  customerId = crypto.randomBytes(16).toString("hex");
  getDb().run("INSERT INTO customers (id, name, email) VALUES (?, ?, ?)", [
    customerId,
    "Draft Co",
    "billing@draft.test",
  ]);
  // Links in the emails need a public address.
  updateSettings({ public_url: "https://billing.example.com" });
  setFallbackMailSender({
    isAvailable: async () => true,
    send: async (message) => {
      sent.push(message);
      return { success: true };
    },
  });
});

afterAll(() => {
  setFallbackMailSender(null);
  if (previousSmtpHost === undefined) delete process.env.SMTP_HOST;
  else process.env.SMTP_HOST = previousSmtpHost;
  resetEnvCache();
  closeDatabase();
  for (const s of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + s);
    } catch {}
  }
});

function newDraft() {
  return createInvoice({
    customer_id: customerId,
    issue_date: "2026-09-04",
    due_date: "2026-09-18",
    currency: "USD",
    items: [{ description: "Work", quantity: 1, unit_price: 100 }],
  });
}

test("an invoice in the trash gets no email and no link", async () => {
  const { id } = newDraft();
  getDb().run("UPDATE invoices SET deleted_at = datetime('now') WHERE id = ?", [id]);
  sent.length = 0;
  for (const action of ["email-draft", "send"]) {
    const res = await post(`/api/v1/invoices/${id}/${action}`, {});
    expect([action, res.status]).toEqual([action, 404]);
    expect(await res.json()).toMatchObject({ error: "Invoice not found" });
  }
  expect(sent).toEqual([]);
  expect(getInvoice(id)).toMatchObject({ status: "draft", share_token: null });
});

describe("CC addresses", () => {
  test("a typed list splits on commas, semicolons and spaces, without repeats", () => {
    expect(parseAddressList("a@x.com, b@y.org;c@z.net  A@x.com\nd@w.io")).toEqual([
      "a@x.com",
      "b@y.org",
      "c@z.net",
      "d@w.io",
    ]);
    expect(parseAddressList(" ")).toEqual([]);
    expect(parseAddressList("a@x.com, not-an-address")).toBeNull();
    expect(parseAddressList("Ann <a@x.com>")).toBeNull();
  });

  test("an address with an empty domain part or past 254 characters is refused", () => {
    expect(parseAddressList("a@mail.x.co.uk")).toEqual(["a@mail.x.co.uk"]);
    expect(parseAddressList("a@x..com")).toBeNull();
    expect(parseAddressList("a@x.com.")).toBeNull();
    expect(parseAddressList(`${"a".repeat(248)}@x.com`)).toHaveLength(1);
    expect(parseAddressList(`${"a".repeat(249)}@x.com`)).toBeNull();
    expect(parseAddressList(`a@${".".repeat(100_000)}`)).toBeNull();
  });

  test("a send takes at most ten", () => {
    const eleven = Array.from({ length: 11 }, (_, i) => `p${i}@x.com`).join(",");
    expect(readCc(eleven)).toEqual({ error: "Add at most 10 CC addresses" });
    expect(readCc(undefined)).toEqual({ cc: [] });
    expect(readCc(42)).toEqual({ error: "CC must be a list of email addresses" });
    expect(readBcc(eleven)).toEqual({ error: "Add at most 10 BCC addresses" });
    expect(readBcc(undefined)).toEqual({ bcc: [] });
    expect(readBcc(42)).toEqual({ error: "BCC must be a list of email addresses" });
  });
});

describe("BCC addresses", () => {
  test("a send carries them as hidden copies", async () => {
    const inv = newDraft();
    sent.length = 0;
    const res = await post(`/api/v1/invoices/${inv.id}/send`, {
      to: "billing@draft.test",
      bcc: "archive@draft.test",
    });
    expect(res.status).toBe(200);
    expect(sent[0].bcc).toEqual(["archive@draft.test"]);
  });

  test("bad BCC addresses send nothing", async () => {
    const inv = newDraft();
    sent.length = 0;
    const res = await post(`/api/v1/invoices/${inv.id}/send`, { bcc: "archive@draft" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toBe(
      "Check the BCC addresses and separate them with commas",
    );
    expect(sent.length).toBe(0);
  });

  test("the global setting joins every send, without repeats", async () => {
    const inv = newDraft();
    updateSettings({ email_bcc: "archive@draft.test, boss@draft.test" });
    try {
      sent.length = 0;
      const res = await post(`/api/v1/invoices/${inv.id}/send`, {
        to: "billing@draft.test",
        bcc: "Archive@Draft.test, extra@draft.test",
      });
      expect(res.status).toBe(200);
      // The send's own spelling wins over the global one's.
      expect(sent[0].bcc).toEqual(["Archive@Draft.test", "extra@draft.test", "boss@draft.test"]);
    } finally {
      updateSettings({ email_bcc: "" });
    }
  });

  test("saving the global setting refuses a list with a typo or too many addresses", async () => {
    const save = (email_bcc: string) =>
      app.request(
        new Request("http://localhost/api/v1/settings", {
          method: "PUT",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ email_bcc }),
        }),
      );
    const typo = await save("archive@draft.test, boss@draft");
    expect(typo.status).toBe(400);
    expect(((await typo.json()) as any).error).toBe(
      "Check the BCC addresses and separate them with commas",
    );
    const eleven = Array.from({ length: 11 }, (_, i) => `p${i}@x.com`).join(",");
    expect((await save(eleven)).status).toBe(400);
    expect((await save("archive@draft.test, boss@draft.test")).status).toBe(200);
    expect((await save("")).status).toBe(200);
  });

  test("a bad part stored in the global setting costs only itself", async () => {
    const inv = newDraft();
    updateSettings({ email_bcc: "archive@draft.test, not-an-address" });
    try {
      expect((await emailDraft("invoices", inv.id)).global_bcc).toEqual(["archive@draft.test"]);
      sent.length = 0;
      expect((await post(`/api/v1/invoices/${inv.id}/send`, {})).status).toBe(200);
      expect(sent[0].bcc).toEqual(["archive@draft.test"]);
    } finally {
      updateSettings({ email_bcc: "" });
    }
  });
});

describe("plainTextEmailHtml", () => {
  test("escapes the text, keeps line breaks and links web addresses", () => {
    const html = plainTextEmailHtml(
      "Hi <Ann> & co,\nPay at https://x.test/p/1?a=1&b=2.\nNot javascript:alert(1)",
    );
    expect(html).toContain("Hi &lt;Ann&gt; &amp; co,<br>");
    expect(html).toContain(
      '<a href="https://x.test/p/1?a=1&amp;b=2">https://x.test/p/1?a=1&amp;b=2</a>.<br>',
    );
    expect(html).not.toContain('href="javascript');
  });
});

describe("invoice email draft", () => {
  test("a draft shows the number and link sending gives it, and stays a draft", async () => {
    const inv = newDraft();
    const res = await post(`/api/v1/invoices/${inv.id}/email-draft`, {});
    expect(res.status).toBe(200);
    const draft = ((await res.json()) as any).data;
    expect(draft.number.startsWith("DRAFT-")).toBe(false);
    expect(draft.subject).toBe(`Invoice ${draft.number} from My Company`);
    expect(draft.body).toContain("Dear Draft Co,");
    expect(draft.einvoice_file).toBeNull();

    const unsent = getInvoice(inv.id)!;
    expect(unsent.status).toBe("draft");
    expect(unsent.is_published).toBe(0);
    expect(draft.body).toContain(`/public/invoice/${unsent.share_token}`);

    const finalised = finaliseForSending(inv.id)!;
    expect(finalised.invoice_number).toBe(draft.number);
    expect(finalised.share_token).toBe(unsent.share_token);
  });

  test("names the e-invoice file the email attaches", async () => {
    updateSettings({ einvoice_enabled: "true" });
    try {
      const inv = newDraft();
      const draft = await emailDraft("invoices", inv.id);
      expect(draft.einvoice_file).toEqual({ name: `${draft.number}-zugferd.pdf`, type: "pdf" });
    } finally {
      updateSettings({ einvoice_enabled: "false" });
    }
  });

  test("the draft reveals the global BCC the send will add", async () => {
    const inv = newDraft();
    expect((await emailDraft("invoices", inv.id)).global_bcc).toEqual([]);
    updateSettings({ email_bcc: "archive@draft.test, boss@draft.test" });
    try {
      expect((await emailDraft("invoices", inv.id)).global_bcc).toEqual([
        "archive@draft.test",
        "boss@draft.test",
      ]);
      // An unreadable list stays hidden rather than showing junk.
      updateSettings({ email_bcc: "not-an-address" });
      expect((await emailDraft("invoices", inv.id)).global_bcc).toEqual([]);
    } finally {
      updateSettings({ email_bcc: "" });
    }
  });

  test("404s for a missing invoice", async () => {
    expect((await post("/api/v1/invoices/nope/email-draft", {})).status).toBe(404);
  });
});

describe("sending edited text", () => {
  test("the edited body and subject go out as typed, with copies", async () => {
    const inv = newDraft();
    const draft = await emailDraft("invoices", inv.id);
    sent.length = 0;
    const res = await post(`/api/v1/invoices/${inv.id}/send`, {
      to: "billing@draft.test",
      cc: "boss@draft.test, books@draft.test",
      subject: `Your invoice ${draft.number}\r\nBcc: evil@x.test`,
      body: `Hello,\n\nHere it is: ${draft.body.match(/https?:\/\/\S+/)?.[0]}\n\nThanks`,
      preview_number: draft.number,
    });
    expect(res.status).toBe(200);
    expect(sent.length).toBe(1);
    expect(sent[0].cc).toEqual(["boss@draft.test", "books@draft.test"]);
    expect(sent[0].subject).toBe(`Your invoice ${draft.number} Bcc: evil@x.test`);
    expect(sent[0].text?.startsWith("Hello,\n\nHere it is: ")).toBe(true);
    expect(sent[0].html).toContain('<a href="https://billing.example.com/public/invoice/');
  });

  test("text typed around an expected number gets the number the invoice really has", async () => {
    const inv = newDraft();
    const draft = await emailDraft("invoices", inv.id);
    // Another invoice takes the number the dialog showed.
    const other = finaliseForSending(newDraft().id)!;
    expect(other.invoice_number).toBe(draft.number);

    sent.length = 0;
    const res = await post(`/api/v1/invoices/${inv.id}/send`, {
      subject: `Invoice ${draft.number} for March`,
      body: `Invoice ${draft.number} is due.\nRef ${draft.number}-A stays.`,
      preview_number: draft.number,
    });
    expect(res.status).toBe(200);
    const real = getInvoice(inv.id)!.invoice_number;
    expect(real).not.toBe(draft.number);
    expect(sent[0].subject).toBe(`Invoice ${real} for March`);
    expect(sent[0].text).toBe(`Invoice ${real} is due.\nRef ${draft.number}-A stays.`);
  });

  test("an unchanged email uses the template", async () => {
    const inv = newDraft();
    sent.length = 0;
    expect((await post(`/api/v1/invoices/${inv.id}/send`, {})).status).toBe(200);
    expect(sent[0].cc).toEqual([]);
    expect(sent[0].html).toContain("View invoice");
  });

  test("bad CC addresses send nothing and leave the draft alone", async () => {
    const inv = newDraft();
    sent.length = 0;
    const res = await post(`/api/v1/invoices/${inv.id}/send`, { cc: "boss@draft" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toBe(
      "Check the CC addresses and separate them with commas",
    );
    expect(sent.length).toBe(0);
    expect(getInvoice(inv.id)!.status).toBe("draft");
  });
});

describe("quote email", () => {
  function newQuote() {
    return createQuote({
      customer_id: customerId,
      issue_date: "2026-09-04",
      valid_until: "2026-10-04",
      currency: "USD",
      items: [{ description: "Plan", quantity: 2, unit_price: 50 }],
    });
  }

  test("the bundled quote email names the quote, total and validity", () => {
    const email = quoteDeliveryEmail({
      company_name: "Acme",
      customer_name: "Ann",
      quote_number: "QT-1",
      total: "$100.00",
      currency: "USD",
      valid_until: "2026-10-04",
      public_url: "https://x.test/public/quote/t",
      custom_message: "Thanks for asking",
    });
    expect(email.subject).toBe("Quote QT-1 from Acme");
    expect(email.text).toContain("Thanks for asking\n\nDear Ann,");
    expect(email.text).toContain("- Valid Until: 2026-10-04");
    expect(email.text).toContain("View quote: https://x.test/public/quote/t");
    expect(email.html).toContain("View quote");
  });

  test("the draft carries the link, and the first send does too", async () => {
    const quote = newQuote();
    const draft = await emailDraft("quotes", quote.id);
    expect(draft.number).toBe(quote.quote_number);
    expect(draft.subject).toBe(`Quote ${quote.quote_number} from My Company`);
    const tokenNow = getQuote(quote.id)!.share_token;
    expect(draft.body).toContain(`/public/quote/${tokenNow}`);
    expect(getQuote(quote.id)!.is_published).toBe(0);

    sent.length = 0;
    const res = await post(`/api/v1/quotes/${quote.id}/send`, { cc: "boss@draft.test" });
    expect(res.status).toBe(200);
    expect(sent[0].cc).toEqual(["boss@draft.test"]);
    expect(sent[0].text).toContain(`/public/quote/${tokenNow}`);
    expect(getQuote(quote.id)!.is_published).toBe(1);
  });

  test("a quote that never had a link gets one in its first email", async () => {
    const quote = newQuote();
    sent.length = 0;
    expect((await post(`/api/v1/quotes/${quote.id}/send`, {})).status).toBe(200);
    expect(sent[0].text).toContain(`/public/quote/${getQuote(quote.id)!.share_token}`);
  });

  test("a quote send carries BCC, per send and from the global setting", async () => {
    const quote = newQuote();
    updateSettings({ email_bcc: "archive@draft.test" });
    try {
      expect((await emailDraft("quotes", quote.id)).global_bcc).toEqual(["archive@draft.test"]);
      sent.length = 0;
      const res = await post(`/api/v1/quotes/${quote.id}/send`, { bcc: "boss@draft.test" });
      expect(res.status).toBe(200);
      expect(sent[0].bcc).toEqual(["boss@draft.test", "archive@draft.test"]);
    } finally {
      updateSettings({ email_bcc: "" });
    }
  });

  test("edited text goes out as typed", async () => {
    const quote = newQuote();
    sent.length = 0;
    const res = await post(`/api/v1/quotes/${quote.id}/send`, {
      subject: "Our offer",
      body: "Hi Ann,\n\nSee the offer.",
    });
    expect(res.status).toBe(200);
    expect(sent[0].subject).toBe("Our offer");
    expect(sent[0].text).toBe("Hi Ann,\n\nSee the offer.");
    expect(sent[0].html).toContain("Hi Ann,<br><br>See the offer.");
  });
});
