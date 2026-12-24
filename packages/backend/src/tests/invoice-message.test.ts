// The messages between the business and a customer about an invoice: each side
// hears about the other's by email, and the business in the bell as well.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { resetRateLimitsForTesting } from "../middleware/rate-limiter";
import { listActivity } from "../services/activity.service";
import {
  createCustomer,
  customerPortalToken,
  disableCustomerPortal,
  enableCustomerPortal,
} from "../services/customer.service";
import {
  type OutgoingEmail,
  type SendEmailResult,
  setFallbackMailSender,
} from "../services/email.service";
import { createCreditNote, createInvoice, getInvoice, markSent } from "../services/invoice.service";
import { writeToCustomer } from "../services/invoice-message.service";
import { updateSettings } from "../services/settings.service";
import { backgroundDone } from "../utils/background";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-invoice-message.db";
const ORIGIN = "https://billing.business.example";
const previousEnv = {
  SMTP_HOST: process.env.SMTP_HOST,
  PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL,
  RATE_LIMIT_ENABLED: process.env.RATE_LIMIT_ENABLED,
};
let app: Hono;
let token: string;
let sent: OutgoingEmail[] = [];
let available = true;
let answer: () => Promise<SendEmailResult> = async () => ({ success: true });

async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json()) as any;
  await backgroundDone();
  return { status: res.status, json };
}

/** A sent invoice of a customer whose portal is on. */
function sentInvoice(
  customer: Partial<Parameters<typeof createCustomer>[0]> = {},
  locale?: string,
) {
  const { id: customerId } = createCustomer({
    name: "Ada",
    email: "ada@client.example",
    ...customer,
  });
  enableCustomerPortal(customerId);
  const { id } = createInvoice({
    customer_id: customerId,
    issue_date: "2026-12-01",
    currency: "EUR",
    locale,
    items: [{ description: "Work", quantity: 12, unit_price: 100 }],
  });
  markSent(id);
  return { id, customerId, number: getInvoice(id)!.invoice_number };
}

const write = (id: string, body = "Paid by Friday?") =>
  call("POST", `/invoices/${id}/comments`, { body });
const customerWrites = (customerId: string, id: string, body = "Which project is this?") =>
  call("POST", `/public/portal/${customerPortalToken(customerId)}/invoices/${id}/comments`, {
    body,
  });
const notice = async (id: string) => (await call("GET", `/invoices/${id}/comments`)).json.notice;
const entries = (id: string) =>
  listActivity({ resource_type: "invoice", page: 1, limit: 100 }).items.filter(
    (entry) => entry.resource_id === id,
  );

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  process.env.PUBLIC_BASE_URL = ORIGIN;
  delete process.env.SMTP_HOST;
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  setFallbackMailSender({
    isAvailable: async () => available,
    send: async (message) => {
      sent.push(message);
      return answer();
    },
  });
  const login = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "testpass123" }),
  });
  token = ((await login.json()) as { data: { token: string } }).data.token;
});

beforeEach(() => {
  sent = [];
  available = true;
  answer = async () => ({ success: true });
  updateSettings({
    company_name: "Business",
    company_email: "owner@business.example",
    locale: "en-US",
    email_bcc: "",
    notify_on_customer_message: "",
  });
});

afterAll(() => {
  setFallbackMailSender(null);
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetEnvCache();
});

const HOSTILE = '<img src=x onerror=alert(1)>\n"Tom" & <b>Jerry</b>';
const ESCAPED =
  "&lt;img src=x onerror=alert(1)&gt;<br>&quot;Tom&quot; &amp; &lt;b&gt;Jerry&lt;/b&gt;";

describe("a customer writes in the portal", () => {
  test("the business gets one entry in the bell and one email with the whole message", async () => {
    const { id, customerId, number } = sentInvoice();
    const body = `First line\n${"word ".repeat(100)}end`;
    expect((await customerWrites(customerId, id, body)).status).toBe(201);

    const [entry] = entries(id).filter((e) => e.action === "portal_comment");
    expect(entry).toMatchObject({ user_id: null, user_name: "Ada" });
    expect(JSON.parse(entry.metadata!)).toEqual({
      invoice_number: number,
      preview: body.slice(0, 100),
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: "owner@business.example",
      subject: `Ada wrote about invoice ${number}`,
    });
    expect(sent[0].text).toContain(body);
    for (const part of [sent[0].text, sent[0].html]) {
      expect(part).toContain(`${ORIGIN}/invoices/${id}#messages`);
    }
  });

  test("in the language of the business, not of the customer", async () => {
    updateSettings({ locale: "de-DE" });
    const { id, customerId, number } = sentInvoice({ language: "fr" });
    await customerWrites(customerId, id);
    expect(sent[0].subject).toBe(`Ada hat zu Rechnung ${number} geschrieben`);
  });

  test("no email when it is turned off or there is no company address", async () => {
    const { id, customerId } = sentInvoice();
    updateSettings({ notify_on_customer_message: "false" });
    await customerWrites(customerId, id);
    updateSettings({ notify_on_customer_message: "true", company_email: "" });
    await customerWrites(customerId, id);
    expect(sent).toEqual([]);
    expect(entries(id).filter((e) => e.action === "portal_comment")).toHaveLength(2);
  });

  test("the message counts when the email fails", async () => {
    answer = async () => ({ success: false, error: "down" });
    const { id, customerId } = sentInvoice();
    expect((await customerWrites(customerId, id)).status).toBe(201);
    expect((await call("GET", `/invoices/${id}/comments`)).json.data).toHaveLength(1);
  });

  test("the switch is a setting an owner can save", async () => {
    const saved = await call("PUT", "/settings", { notify_on_customer_message: "false" });
    expect(saved.json.data.notify_on_customer_message).toBe("false");
  });

  test("not about a draft, which the portal doesn't show", async () => {
    const { customerId } = sentInvoice();
    const draft = createInvoice({
      customer_id: customerId,
      issue_date: "2026-12-01",
      items: [{ description: "Work", quantity: 1, unit_price: 100 }],
    });
    const path = `/public/portal/${customerPortalToken(customerId)}/invoices/${draft.id}/comments`;
    expect((await call("GET", path)).status).toBe(404);
    expect((await call("POST", path, { body: "Hello" })).status).toBe(404);
  });

  test("a portal link can only send a few messages in a row", async () => {
    process.env.RATE_LIMIT_ENABLED = "true";
    resetEnvCache();
    resetRateLimitsForTesting();
    try {
      const { id, customerId } = sentInvoice();
      const answers: number[] = [];
      for (let i = 0; i < 11; i++) answers.push((await customerWrites(customerId, id)).status);
      expect(answers).toEqual([...Array(10).fill(201), 429]);
    } finally {
      process.env.RATE_LIMIT_ENABLED = "false";
      resetEnvCache();
      resetRateLimitsForTesting();
    }
  });
});

describe("the business writes to the customer", () => {
  test("an email with the message and a link that opens the portal, to the main address and nobody else", async () => {
    updateSettings({ email_bcc: "archive@business.example" });
    const { id, customerId, number } = sentInvoice({
      extra_emails: "accounts@client.example",
    });
    expect(await notice(id)).toEqual({ status: "email", to: "ada@client.example" });
    const { status, json } = await write(id);
    expect(status).toBe(201);
    expect(json.data).toMatchObject({
      author_type: "staff",
      author_name: "admin",
      body: "Paid by Friday?",
      email: { status: "sent", error: null },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: "ada@client.example",
      subject: `Message from Business about invoice ${number}`,
    });
    expect(sent[0].cc).toBeUndefined();
    expect(sent[0].bcc).toBeUndefined();
    const link = `${ORIGIN}/portal/${customerPortalToken(customerId)}?invoice=${id}`;
    expect(sent[0].text).toContain(link);
    expect(sent[0].html).toContain(link);
    const portal = await call("GET", `/public${new URL(link).pathname}`);
    expect(portal.json.data.invoices[0]).toMatchObject({ id, message_count: 1 });
    // The customer reads the name of the business, not who of its team is signed in.
    const thread = await call("GET", `/public${new URL(link).pathname}/invoices/${id}/comments`);
    expect(thread.json.data).toMatchObject([{ author_type: "staff", author_name: "Business" }]);

    const [entry] = entries(id).filter((e) => e.action === "message_sent");
    expect(entry.user_name).toBe("admin");
    expect(JSON.parse(entry.metadata!)).toEqual({
      invoice_number: number,
      preview: "Paid by Friday?",
    });
  });

  test("in the language of the invoice, else the customer, else the workspace", async () => {
    updateSettings({ locale: "tr-TR" });
    await write(sentInvoice({ language: "fr" }, "es-ES").id);
    await write(sentInvoice({ language: "fr" }).id);
    await write(sentInvoice().id);
    expect(sent.map((mail) => mail.text!.split(/[\s,]/)[0])).toEqual([
      "Hola",
      "Bonjour",
      "Merhaba",
    ]);
  });

  test("a credit note is called one", async () => {
    const { id } = sentInvoice({ language: "de" });
    const note = createCreditNote(id);
    if (!note.success) throw new Error(note.error);
    markSent(note.data.id);
    await write(note.data.id);
    expect(sent[0].subject).toBe(
      `Nachricht von Business zu Rechnungskorrektur ${getInvoice(note.data.id)!.invoice_number}`,
    );
  });

  test("no email, and the reason beforehand, when it would not reach anybody", async () => {
    const reasons: Array<[string, string]> = [];
    const off = sentInvoice();
    disableCustomerPortal(off.customerId);
    reasons.push([off.id, "no_portal"]);

    // A link that has run out doesn't open the portal any more.
    const expired = sentInvoice();
    getDb().run(
      "UPDATE portal_tokens SET expires_at = datetime('now', '-1 day') WHERE customer_id = ?",
      [expired.customerId],
    );
    reasons.push([expired.id, "no_portal"]);
    reasons.push([sentInvoice({ email: undefined }).id, "no_address"]);

    const draft = createInvoice({
      customer_id: sentInvoice().customerId,
      issue_date: "2026-12-01",
      items: [{ description: "Work", quantity: 1, unit_price: 100 }],
    });
    reasons.push([draft.id, "draft"]);

    for (const [id, status] of reasons) {
      expect((await notice(id)).status).toBe(status);
      expect((await write(id)).json.data.email).toEqual({ status: "none", error: null });
    }
    available = false;
    const { id } = sentInvoice();
    expect((await notice(id)).status).toBe("not_configured");
    expect((await write(id)).status).toBe(201);
    expect(sent).toEqual([]);
  });

  test("when the email fails the message counts, and the answer says so", async () => {
    answer = async () => ({ success: false, error: "The mail server refused ada@client.example" });
    const { id } = sentInvoice();
    const { status, json } = await write(id);
    expect(status).toBe(201);
    expect(json.data.email).toEqual({
      status: "failed",
      error: "The mail server refused ada@client.example",
    });
    expect((await call("GET", `/invoices/${id}/comments`)).json.data).toHaveLength(1);

    answer = async () => {
      throw new Error("crash");
    };
    expect((await write(id)).json.data.email).toEqual({
      status: "failed",
      error: "Email could not be delivered",
    });
  });

  test("without a public address there is no link, so no email", async () => {
    const { id } = sentInvoice();
    const message = await writeToCustomer(getInvoice(id)!, { name: "admin" }, "Hello", "");
    expect(message.email).toEqual({ status: "failed", error: "The public address is not set" });
    expect(sent).toEqual([]);
  });

  test("a slow mail server doesn't hold up the answer", async () => {
    answer = async () => {
      await Bun.sleep(80);
      return { success: true };
    };
    const { id } = sentInvoice();
    const message = await writeToCustomer(getInvoice(id)!, { name: "admin" }, "Hello", ORIGIN, 10);
    expect(message.email).toEqual({ status: "sending", error: null });
    await backgroundDone();
    expect(sent).toHaveLength(1);
  });
});

test("HTML in a message, a name or the company stays text in both emails", async () => {
  updateSettings({ company_name: "<i>Business</i>" });
  const { id, customerId } = sentInvoice({ name: "<u>Ada</u>" });
  await write(id, HOSTILE);
  await customerWrites(customerId, id, HOSTILE);
  expect(sent).toHaveLength(2);
  for (const { html, text } of sent) {
    expect(html).toContain(ESCAPED);
    expect(html).not.toMatch(/<img src=x|<b>Jerry|<i>Business|<u>Ada/);
    expect(text).toContain(HOSTILE);
  }
});

test("messages of the same second stay in the order they were written", async () => {
  const { id, customerId } = sentInvoice();
  for (let i = 0; i < 3; i++) {
    await customerWrites(customerId, id, `question ${i}`);
    await write(id, `answer ${i}`);
  }
  const { json } = await call("GET", `/invoices/${id}/comments`);
  expect(json.data.map((m: any) => m.body)).toEqual(
    [0, 1, 2].flatMap((i) => [`question ${i}`, `answer ${i}`]),
  );
});
