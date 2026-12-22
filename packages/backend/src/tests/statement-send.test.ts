// Emailing a statement by hand: it reaches the addresses picked for it and the
// global BCC, carries the PDF when there is a renderer, and leaves a row in the
// send log.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import {
  type OutgoingEmail,
  type SendEmailResult,
  setFallbackMailSender,
} from "../services/email.service";
import { createInvoice, markSent, publishInvoice } from "../services/invoice.service";
import { updateSettings } from "../services/settings.service";
import { listSentStatements } from "../services/statement-send.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-statement-send.db";
const previousSmtpHost = process.env.SMTP_HOST;
const FAKE_PDF = new TextEncoder().encode("%PDF-1.7\n% fake statement\n%%EOF\n");
const PERIOD = { from: "2026-11-01", to: "2026-11-30" };
const MAIN = "office@client.example";
const BOOKS = "books@client.example";
const EVENTS = "events@client.example";
let app: Hono;
let token: string;
let sent: OutgoingEmail[] = [];
let emailAvailable = true;
/** What the mail server answers; null is a sender that cannot take the email. */
let reply: SendEmailResult | null = { success: true };
let renderer: ReturnType<typeof Bun.serve>;
let rendererWorks = true;

async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as any };
}

function useRenderer(url: string | null) {
  if (url === null) delete process.env.PDF_RENDERER_URL;
  else process.env.PDF_RENDERER_URL = url;
  resetEnvCache();
}

function newCustomer(data: Parameters<typeof createCustomer>[0] = {}) {
  const customer = createCustomer({ name: "Client Ltd", email: MAIN, ...data });
  const invoice = createInvoice({
    customer_id: customer.id,
    issue_date: "2026-11-10",
    due_date: "2026-11-24",
    currency: "USD",
    items: [{ description: "Work", quantity: 1, unit_price: 100 }],
  });
  markSent(invoice.id);
  return customer;
}

const send = (customerId: string, body: Record<string, unknown> = {}) =>
  call("POST", `/customers/${customerId}/statement/send`, { ...PERIOD, ...body });

beforeAll(async () => {
  renderer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () =>
      rendererWorks
        ? new Response(FAKE_PDF, { headers: { "Content-Type": "application/pdf" } })
        : new Response("Chromium went away", { status: 503 }),
  });
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  delete process.env.SMTP_HOST;
  useRenderer(null);
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  token = (await call("POST", "/auth/login", { username: "admin", password: "testpass123" })).json
    .data.token;
  setFallbackMailSender({
    isAvailable: async () => emailAvailable,
    send: async (message) => {
      if (reply?.success) sent.push(message);
      return reply;
    },
  });
});

afterEach(() => {
  sent = [];
  reply = { success: true };
  emailAvailable = true;
  rendererWorks = true;
  useRenderer(null);
  updateSettings({ email_bcc: "" });
});

afterAll(() => {
  renderer.stop(true);
  setFallbackMailSender(null);
  useRenderer(null);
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

describe("who a statement goes to", () => {
  const save = async (id: string, body: Record<string, unknown>) => {
    const res = await call("PUT", `/customers/${id}`, { name: "Client Ltd", email: MAIN, ...body });
    expect(res.status).toBe(200);
    return (await call("GET", `/customers/${id}`)).json.data;
  };

  test("the main address, or the ones picked for it", async () => {
    const extra_emails = `${BOOKS}, ${EVENTS}`;
    const { id } = newCustomer({ extra_emails });
    expect((await call("GET", `/customers/${id}`)).json.data).toMatchObject({
      statement_to: null,
      statement_recipients: [MAIN],
    });
    const books = await save(id, { extra_emails, statement_to: BOOKS });
    expect(books.statement_recipients).toEqual([BOOKS]);
    await send(id);
    expect(sent.map((m) => [m.to, m.cc])).toEqual([[BOOKS, []]]);
    const both = await save(id, { extra_emails, statement_to: `${EVENTS}, ${MAIN}` });
    expect(both.statement_recipients).toEqual([MAIN, EVENTS]);
  });

  test("the main one again once a picked address is removed", async () => {
    const { id } = newCustomer({ extra_emails: `${BOOKS}, ${EVENTS}`, statement_to: BOOKS });
    expect((await save(id, { extra_emails: EVENTS })).statement_recipients).toEqual([MAIN]);
    await send(id);
    expect(sent[0].to).toBe(MAIN);
  });

  test("a client that does not send the field keeps it, null and an empty text clear it", async () => {
    const { id } = newCustomer({ extra_emails: BOOKS, statement_to: BOOKS });
    expect((await save(id, {})).statement_to).toBe(BOOKS);
    expect((await save(id, { statement_to: null })).statement_to).toBeNull();
    await save(id, { statement_to: BOOKS });
    expect((await save(id, { statement_to: "" })).statement_to).toBeNull();
    const bad = await call("PUT", `/customers/${id}`, {
      name: "Client Ltd",
      statement_to: "books",
    });
    expect(bad.status).toBe(400);
  });

  test("is not on the public link or in the customer portal", async () => {
    const { id } = newCustomer({ extra_emails: BOOKS, statement_to: BOOKS });
    const invoice = getDb().query("SELECT id FROM invoices WHERE customer_id = ?").get(id) as {
      id: string;
    };
    const share_token = publishInvoice(invoice.id)?.share_token;
    const portal = await call("POST", `/customers/${id}/portal`);
    for (const path of [`invoices/${share_token}`, `portal/${portal.json.data.token}`]) {
      const res = await app.request(`/api/v1/public/${path}`);
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).not.toContain("statement_");
      expect(body).not.toContain(BOOKS);
    }
  });
});

describe("sending a statement by hand", () => {
  test("reaches the picked addresses and the global BCC", async () => {
    updateSettings({ email_bcc: "archive@business.example" });
    const { id } = newCustomer({ extra_emails: BOOKS, statement_to: `${MAIN}, ${BOOKS}` });
    const res = await send(id);
    expect(res.status).toBe(200);
    expect(res.json.data.message).toBe("Statement sent");

    expect(sent.length).toBe(1);
    expect(sent[0].to).toBe(MAIN);
    expect(sent[0].cc).toEqual([BOOKS]);
    expect(sent[0].bcc).toEqual(["archive@business.example"]);
    expect(sent[0].attachments).toEqual([]);
    expect(sent[0].html).toContain("$100.00");
  });

  test("an address in the request takes the place of the customer's", async () => {
    const { id } = newCustomer({ extra_emails: BOOKS, statement_to: `${MAIN}, ${BOOKS}` });
    expect((await send(id, { to_email: "accountant@else.example" })).status).toBe(200);
    expect(sent[0].to).toBe("accountant@else.example");
    expect(sent[0].cc).toEqual([]);
  });

  test("a subject stays on one line", async () => {
    const { id } = newCustomer();
    await send(id, { subject: "Your statement\r\nBcc: someone@else.example" });
    expect(sent[0].subject).toBe("Your statement Bcc: someone@else.example");
  });

  test("carries the PDF when there is a renderer, and goes out without it when that fails", async () => {
    useRenderer(`http://127.0.0.1:${renderer.port}`);
    const { id } = newCustomer({ language: "de-DE" });
    expect((await send(id)).status).toBe(200);
    const [pdf] = sent[0].attachments ?? [];
    expect(pdf.filename).toBe("Kontoauszug 2026-11-01 2026-11-30.pdf");
    expect(pdf.contentType).toBe("application/pdf");
    expect(Buffer.from(pdf.content).equals(Buffer.from(FAKE_PDF))).toBe(true);

    rendererWorks = false;
    expect((await send(id)).status).toBe(200);
    expect(sent[1].attachments).toEqual([]);
  });

  test("keeps its answers for an unknown customer, no address, no email setup and a refusal", async () => {
    expect((await send("nope")).status).toBe(404);

    const none = newCustomer({ email: "" });
    const noAddress = await send(none.id);
    expect(noAddress.status).toBe(400);
    expect(noAddress.json.error).toBe("No recipient email address");

    const { id } = newCustomer();
    emailAvailable = false;
    const off = await send(id);
    expect(off.status).toBe(400);
    expect(off.json.error).toBe("Email is not configured");

    emailAvailable = true;
    reply = null;
    expect((await send(id)).status).toBe(400);
    // None of these reached a mail server.
    expect(listSentStatements(id)).toEqual([]);

    reply = { success: false, error: "550 No such user" };
    const refused = await send(id);
    expect(refused.status).toBe(502);
    expect(refused.json.error).toBe("550 No such user");
  });
});

describe("the send log", () => {
  test("lists what was sent and what failed, newest first", async () => {
    const { id } = newCustomer({ extra_emails: BOOKS, statement_to: `${MAIN}, ${BOOKS}` });
    reply = { success: false, error: "550 No such user" };
    await send(id);
    reply = { success: true };
    await send(id);

    const res = await call("GET", `/customers/${id}/statements`);
    expect(res.status).toBe(200);
    expect(res.json.data).toMatchObject([
      {
        kind: "manual",
        period_from: PERIOD.from,
        period_to: PERIOD.to,
        sent_to: `${MAIN}, ${BOOKS}`,
        status: "sent",
        error: null,
      },
      { kind: "manual", status: "failed", error: "550 No such user", sent_at: null },
    ]);
    expect(res.json.data[0].sent_at).toBeTruthy();
    expect((await call("GET", "/customers/nope/statements")).status).toBe(404);
  });

  test("a sent statement shows in the activity log, with who sent it", async () => {
    const { id } = newCustomer();
    await send(id);
    const entry = getDb()
      .query("SELECT * FROM activity_log WHERE action = 'statement_sent' AND resource_id = ?")
      .get(id) as { user_name: string; resource_type: string; metadata: string };
    expect(entry.user_name).toBe("admin");
    expect(entry.resource_type).toBe("customer");
    expect(JSON.parse(entry.metadata)).toEqual({
      customer_name: "Client Ltd",
      period_from: PERIOD.from,
      period_to: PERIOD.to,
      kind: "manual",
    });
  });

  test("goes when the customer goes", async () => {
    const customer = createCustomer({ name: "Gone Ltd", email: "gone@client.example" });
    expect((await send(customer.id)).status).toBe(200);
    expect((await call("DELETE", `/customers/${customer.id}`)).status).toBe(200);
    expect(listSentStatements(customer.id)).toEqual([]);
  });
});
