// A customer can have more addresses than the main one, such as its
// departments', and each invoice says which of them it goes to (#59). Every
// email about the invoice follows that: the send, reminders and the copies a
// recurring schedule makes. Nothing picked means the main address.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { type OutgoingEmail, setFallbackMailSender } from "../services/email.service";
import { markSent } from "../services/invoice.service";
import { createRecurring, generateInvoice } from "../services/recurring.service";
import { createRule, processAllReminders } from "../services/reminder.service";
import { todayIso } from "../utils/date";
import { invoiceRecipients } from "../utils/email-address";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-invoice-recipients.db";
const previousSmtpHost = process.env.SMTP_HOST;
const MAIN = "office@client.example";
const BOOKS = "accounting@client.example";
const EVENTS = "events@client.example";
let app: Hono;
let token: string;
let sent: OutgoingEmail[] = [];

async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as any };
}

async function newCustomer(extra_emails?: string | null, email: string | undefined = MAIN) {
  const res = await call("POST", "/customers", { name: "Client Ltd", email, extra_emails });
  expect(res.status).toBe(201);
  return res.json.data as { id: string; extra_emails: string | null };
}

function invoiceBody(customerId: string, extra: Record<string, unknown> = {}) {
  return {
    customer_id: customerId,
    issue_date: "2026-12-01",
    due_date: "2026-12-15",
    items: [{ description: "Work", quantity: 1, unit_price: 100 }],
    ...extra,
  };
}

async function newInvoice(customerId: string, email_to?: string | null) {
  const res = await call("POST", "/invoices", invoiceBody(customerId, { email_to }));
  expect(res.status).toBe(201);
  return res.json.data as { id: string; email_to: string | null; recipients: string[] };
}

/** To and CC of each captured email. */
function recipients() {
  return sent.map((m) => ({ to: m.to, cc: m.cc ?? [] }));
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  delete process.env.SMTP_HOST;
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  token = (await call("POST", "/auth/login", { username: "admin", password: "testpass123" })).json
    .data.token;
  setFallbackMailSender({
    isAvailable: async () => true,
    send: async (message) => {
      sent.push(message);
      return { success: true };
    },
  });
});

afterEach(() => {
  sent = [];
  getDb().run("DELETE FROM reminder_log");
  getDb().run("DELETE FROM reminder_rules");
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

describe("a customer's extra addresses", () => {
  test("are stored once each, without the main one", async () => {
    const customer = await newCustomer(`${BOOKS}; ${EVENTS}\n${BOOKS.toUpperCase()} ${MAIN}`);
    expect(customer.extra_emails).toBe(`${BOOKS}, ${EVENTS}`);
  });

  test("stay on an update that leaves them out, and an empty string clears them", async () => {
    const { id } = await newCustomer(BOOKS);
    const kept = await call("PUT", `/customers/${id}`, { name: "Client Ltd", email: MAIN });
    expect(kept.json.data.extra_emails).toBe(BOOKS);
    const cleared = await call("PUT", `/customers/${id}`, {
      name: "Client Ltd",
      email: MAIN,
      extra_emails: "",
    });
    expect(cleared.json.data.extra_emails).toBeNull();
  });

  test("are refused when one is no address or there are too many", async () => {
    const eleven = Array.from({ length: 11 }, (_, i) => `dept${i}@client.example`).join(", ");
    for (const extra_emails of [`${BOOKS}, accounting`, eleven]) {
      const res = await call("POST", "/customers", { name: "Client Ltd", extra_emails });
      expect(res.status).toBe(400);
      expect(res.json.code).toBe("VALIDATION_FAILED");
    }
  });

  test("come along in the CSV export and import, and find the customer", async () => {
    const csv = `name,email,extra_emails\nCSV Client,csv@client.example,"hr@client.example, it@client.example"\nBad Client,,nope\n`;
    const res = await call("POST", "/customers/import", {
      csv,
      mapping: { "0": "name", "1": "email", "2": "extra_emails" },
    });
    expect(res.json.data.created).toBe(1);
    expect(res.json.data.errors).toEqual([{ row: 3, reason: "Invalid extra emails: nope" }]);

    const found = await call("GET", "/customers?search=it@client.example");
    expect(found.json.data.items.map((c: { name: string }) => c.name)).toEqual(["CSV Client"]);

    const exported = await app.request("/api/v1/customers/export/csv?search=CSV", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(await exported.text()).toContain('"hr@client.example, it@client.example"');
  });
});

describe("who an invoice goes to", () => {
  const customer = { email: MAIN, extra_emails: `${BOOKS}, ${EVENTS}` };

  test("the main address when nothing is picked, else the picked ones, main first", () => {
    expect(invoiceRecipients(customer, null)).toEqual([MAIN]);
    expect(invoiceRecipients(customer, BOOKS)).toEqual([BOOKS]);
    expect(invoiceRecipients(customer, `${EVENTS}, ${MAIN.toUpperCase()}`)).toEqual([MAIN, EVENTS]);
  });

  test("an address the customer no longer has gives way to the main one", () => {
    expect(invoiceRecipients(customer, "left@client.example")).toEqual([MAIN]);
    expect(invoiceRecipients(customer, `left@client.example, ${BOOKS}`)).toEqual([MAIN, BOOKS]);
    // The same when the main address itself was corrected.
    expect(invoiceRecipients({ ...customer, email: "new@client.example" }, MAIN)).toEqual([
      "new@client.example",
    ]);
  });

  test("a customer without a main address has only the picked ones", () => {
    const noMain = { ...customer, email: null };
    expect(invoiceRecipients(noMain, null)).toEqual([]);
    expect(invoiceRecipients(noMain, BOOKS)).toEqual([BOOKS]);
  });

  test("is kept on an update that leaves it out, and null goes back to the main one", async () => {
    const { id } = await newCustomer(BOOKS);
    const invoice = await newInvoice(id, BOOKS);
    expect(invoice.recipients).toEqual([BOOKS]);

    const kept = await call("PUT", `/invoices/${invoice.id}`, invoiceBody(id));
    expect(kept.json.data.recipients).toEqual([BOOKS]);
    const reset = await call("PUT", `/invoices/${invoice.id}`, invoiceBody(id, { email_to: null }));
    expect(reset.json.data).toMatchObject({ email_to: null, recipients: [MAIN] });
  });

  test("must be a list of addresses", async () => {
    const { id } = await newCustomer(BOOKS);
    const res = await call("POST", "/invoices", invoiceBody(id, { email_to: "accounting" }));
    expect(res.status).toBe(400);
  });

  test("is not on the public link", async () => {
    const { id } = await newCustomer(BOOKS);
    const invoice = await newInvoice(id, `${MAIN}, ${BOOKS}`);
    await call("POST", `/invoices/${invoice.id}/send`, {});
    const share = getDb()
      .query("SELECT share_token FROM invoices WHERE id = ?")
      .get(invoice.id) as { share_token: string };

    const res = await app.request(`/api/v1/public/invoices/${share.share_token}`);
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain(BOOKS);
  });
});

describe("emails about the invoice", () => {
  test("a send without a recipient, as the mobile apps make it, reaches everyone picked", async () => {
    const { id } = await newCustomer(`${BOOKS}, ${EVENTS}`);
    const invoice = await newInvoice(id, `${MAIN}, ${BOOKS}, ${EVENTS}`);
    await call("POST", `/invoices/${invoice.id}/send`, {});
    expect(recipients()).toEqual([{ to: MAIN, cc: [BOOKS, EVENTS] }]);
  });

  test("a recipient in the request takes their place", async () => {
    const { id } = await newCustomer(BOOKS);
    const invoice = await newInvoice(id, `${MAIN}, ${BOOKS}`);
    await call("POST", `/invoices/${invoice.id}/send`, { to: EVENTS });
    expect(recipients()).toEqual([{ to: EVENTS, cc: [] }]);
  });

  test("a CC in the request comes on top, once each", async () => {
    const { id } = await newCustomer(BOOKS);
    const invoice = await newInvoice(id, `${MAIN}, ${BOOKS}`);
    await call("POST", `/invoices/${invoice.id}/send`, { cc: `${BOOKS}, ${EVENTS}` });
    expect(recipients()).toEqual([{ to: MAIN, cc: [BOOKS, EVENTS] }]);
  });

  test("a reminder goes to the same addresses, also without a main one", async () => {
    const withMain = await newCustomer(BOOKS);
    const withoutMain = await newCustomer(EVENTS, "");
    for (const [customerId, emailTo] of [
      [withMain.id, `${MAIN}, ${BOOKS}`],
      [withoutMain.id, EVENTS],
    ]) {
      const invoice = await newInvoice(customerId, emailTo);
      getDb().run("UPDATE invoices SET due_date = ? WHERE id = ?", [todayIso(), invoice.id]);
      markSent(invoice.id);
    }
    createRule({
      name: "On the day",
      days_offset: 0,
      type: "after_due",
      email_subject: "Invoice {{invoice_number}}",
      email_body: "Due today.",
      is_active: true,
    });

    expect(await processAllReminders()).toEqual({ sent: 2, errors: 0 });
    expect(recipients()).toEqual([
      { to: MAIN, cc: [BOOKS] },
      { to: EVENTS, cc: [] },
    ]);
  });

  test("a recurring invoice takes them from the invoice it copies", async () => {
    const { id } = await newCustomer(BOOKS);
    const template = await newInvoice(id, BOOKS);
    const schedule = createRecurring({
      customer_id: id,
      template_invoice_id: template.id,
      frequency: "monthly",
      interval_value: 1,
      next_run_date: todayIso(),
      auto_send: true,
    });
    await generateInvoice(schedule.id);
    expect(recipients()).toEqual([{ to: BOOKS, cc: [] }]);
  });
});

describe("copies of an invoice", () => {
  test("a duplicate and a credit note keep the recipients", async () => {
    const { id } = await newCustomer(BOOKS);
    const invoice = await newInvoice(id, BOOKS);
    const duplicate = await call("POST", `/invoices/${invoice.id}/duplicate`);
    expect(duplicate.json.data.recipients).toEqual([BOOKS]);

    markSent(invoice.id);
    const creditNote = await call("POST", `/invoices/${invoice.id}/credit-note`, {});
    expect(creditNote.json.data.recipients).toEqual([BOOKS]);
  });

  test("merged drafts go to everyone who was to get one of them", async () => {
    const { id } = await newCustomer(`${BOOKS}, ${EVENTS}`);
    const merge = async (...picks: (string | null)[]) => {
      const invoice_ids: string[] = [];
      for (const pick of picks) invoice_ids.push((await newInvoice(id, pick)).id);
      const res = await call("POST", "/invoices/consolidate", { customer_id: id, invoice_ids });
      expect(res.status).toBe(201);
      return res.json.data;
    };
    expect((await merge(BOOKS, null)).recipients).toEqual([MAIN, BOOKS]);
    expect((await merge(null, null)).email_to).toBeNull();
  });
});
