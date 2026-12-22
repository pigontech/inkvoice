// A quote knows when and to whom it last went out, which it only does once the
// email was delivered, and it expires when its last day has ended for a
// customer in any time zone, whether or not somebody opens the quote list.

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { seedDemoData } from "../database/demo-data";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { type SendEmailResult, setFallbackMailSender } from "../services/email.service";
import { createInvoice } from "../services/invoice.service";
import { buildQuoteContext } from "../services/pdf.service";
import {
  autoExpireQuotes,
  createQuote,
  createQuoteFromInvoice,
  duplicateQuote,
  getQuote,
  isQuoteOver,
  publishQuote,
  sendQuote,
} from "../services/quote.service";
import { runScheduledTasks } from "../services/scheduler";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-quote-sent-expiry.db";
const previousSmtpHost = process.env.SMTP_HOST;
let app: Hono;
let token: string;
let emailAvailable = true;
let answer: SendEmailResult = { success: true };

async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as any };
}

const items = [{ description: "Work", quantity: 1, unit_price: 100 }];

function quote(valid_until: string | null = null, email = "ada@client.example") {
  const customer = createCustomer({ name: "Ada", email });
  return createQuote({ customer_id: customer.id, issue_date: "2026-12-01", valid_until, items });
}

/** A quote its customer can answer on the public page. */
function openQuote(valid_until: string | null) {
  const { id } = quote(valid_until);
  sendQuote(id);
  return { id, link: `/public/quotes/${publishQuote(id)!.share_token}` };
}

/** What the quote remembers of its last email. */
function sentRow(id: string) {
  const { sent_at, sent_to } = getQuote(id)!;
  return { sent: sent_at !== null, sent_to };
}

const forgetWhen = (id: string) =>
  getDb().run("UPDATE quotes SET sent_at = '2026-01-01 08:00:00' WHERE id = ?", [id]);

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
  setFallbackMailSender({
    isAvailable: async () => emailAvailable,
    send: async () => answer,
  });
  const login = await call("POST", "/auth/login", { username: "admin", password: "testpass123" });
  token = login.json.data.token;
});

beforeEach(() => {
  emailAvailable = true;
  answer = { success: true };
});

afterEach(() => {
  setSystemTime();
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

describe("when and to whom a quote was sent", () => {
  test("is written down with the To and CC addresses, without the BCC", async () => {
    const { id } = quote();
    expect(sentRow(id)).toEqual({ sent: false, sent_to: null });
    const res = await call("POST", `/quotes/${id}/send`, {
      cc: "boss@client.example",
      bcc: "archive@business.example",
    });
    expect(res.status).toBe(200);
    expect(res.json.data.sent_to).toBe("ada@client.example, boss@client.example");
    expect(sentRow(id).sent).toBe(true);
  });

  test("moves when the quote is sent again", async () => {
    const { id } = quote();
    await call("POST", `/quotes/${id}/send`, {});
    forgetWhen(id);
    await call("POST", `/quotes/${id}/send`, { to: "new@client.example" });
    const { sent_at, sent_to } = getQuote(id)!;
    expect(sent_to).toBe("new@client.example");
    expect(sent_at! > "2026-01-01 08:00:00").toBe(true);
  });

  test("stays as it was when the email fails", async () => {
    const { id } = quote();
    answer = { success: false, error: "550 No such user" };
    expect((await call("POST", `/quotes/${id}/send`, {})).status).toBe(502);
    expect(getQuote(id)!.status).toBe("sent");
    expect(sentRow(id)).toEqual({ sent: false, sent_to: null });

    answer = { success: true };
    await call("POST", `/quotes/${id}/send`, {});
    forgetWhen(id);
    answer = { success: false, error: "550 No such user" };
    await call("POST", `/quotes/${id}/send`, { to: "typo@client.example" });
    expect(getQuote(id)).toMatchObject({
      sent_at: "2026-01-01 08:00:00",
      sent_to: "ada@client.example",
    });
  });

  test("is only a date for a quote marked as sent without an address", async () => {
    const { id } = quote(null, "");
    expect((await call("POST", `/quotes/${id}/send`, {})).status).toBe(200);
    expect(sentRow(id)).toEqual({ sent: true, sent_to: null });
  });

  test("is not copied, neither to a duplicate nor to a quote made from an invoice", async () => {
    const original = quote();
    await call("POST", `/quotes/${original.id}/send`, {});
    expect(sentRow(duplicateQuote(original.id)!.id)).toEqual({ sent: false, sent_to: null });
    const invoice = createInvoice({
      customer_id: original.customer_id,
      issue_date: "2026-12-01",
      items,
    });
    const copy = createQuoteFromInvoice(invoice.id);
    if (!copy.success) throw new Error(copy.error);
    expect(sentRow(copy.data.id)).toEqual({ sent: false, sent_to: null });
  });

  test("the customer never sees to whom", async () => {
    const { id } = quote();
    await call("POST", `/quotes/${id}/send`, { cc: "boss@client.example" });
    const { json } = await call("GET", `/public/quotes/${getQuote(id)!.share_token}`);
    expect(json.data.quote.quote_number).toBe(getQuote(id)!.quote_number);
    expect(json.data.quote).not.toHaveProperty("sent_to");
    expect(JSON.stringify(json)).not.toContain("boss@client.example");
    expect(JSON.stringify(buildQuoteContext(id))).not.toContain("boss@client.example");
  });
});

describe("the last day of a quote", () => {
  test("ends when it is over in every time zone", () => {
    const over = (now: string) => isQuoteOver({ valid_until: "2026-12-22" }, new Date(now));
    expect(over("2026-12-22T00:00:00Z")).toBe(false);
    // 23:30 in New York.
    expect(over("2026-12-23T04:30:00Z")).toBe(false);
    expect(over("2026-12-23T11:59:59Z")).toBe(false);
    expect(over("2026-12-23T12:00:00Z")).toBe(true);
    expect(isQuoteOver({ valid_until: null }, new Date("2099-01-01T00:00:00Z"))).toBe(false);
  });

  test("open quotes expire after it, others keep their status", () => {
    const sent = openQuote("2026-12-22");
    const draft = quote("2026-12-22");
    const later = openQuote("2026-12-23");
    const accepted = openQuote("2026-12-22");
    getDb().run("UPDATE quotes SET status = 'accepted' WHERE id = ?", [accepted.id]);

    expect(autoExpireQuotes(new Date("2026-12-23T11:00:00Z"))).toBe(0);
    expect(autoExpireQuotes(new Date("2026-12-23T12:00:00Z"))).toBe(2);
    const statuses = [sent, draft, later, accepted].map(({ id }) => getQuote(id)!.status);
    expect(statuses).toEqual(["expired", "expired", "sent", "accepted"]);
  });

  test("the scheduler expires a quote nobody looks at", async () => {
    const { id } = openQuote("2020-01-31");
    await runScheduledTasks();
    expect(getQuote(id)!.status).toBe("expired");
  });

  test("the customer can still accept at 23:30 in New York, and two days later cannot", async () => {
    const [accepted, late, rejectedLate] = ["", "", ""].map(() => openQuote("2026-12-22"));
    setSystemTime(new Date("2026-12-23T04:30:00Z"));
    expect((await call("POST", `${accepted.link}/accept`)).json.data.status).toBe("accepted");

    setSystemTime(new Date("2026-12-24T12:00:00Z"));
    for (const [link, answer] of [
      [late.link, "accept"],
      [rejectedLate.link, "reject"],
    ]) {
      const res = await call("POST", `${link}/${answer}`);
      expect(res.status).toBe(400);
      expect(res.json).toMatchObject({ success: false, code: "QUOTE_EXPIRED" });
    }
    expect(getQuote(late.id)!.status).toBe("expired");
    expect(getQuote(rejectedLate.id)!.status).toBe("expired");
    // An answer given in time stays, and its page keeps showing it.
    expect((await call("POST", `${accepted.link}/accept`)).json.data.status).toBe("accepted");
  });

  test("the public page says so once it is over, before the scheduler ran", async () => {
    const { link } = openQuote("2026-12-22");
    setSystemTime(new Date("2026-12-22T12:00:00Z"));
    expect((await call("GET", link)).json.data.quote.status).toBe("sent");
    setSystemTime(new Date("2026-12-24T12:00:00Z"));
    expect((await call("GET", link)).json.data.quote).toMatchObject({
      status: "expired",
      valid_until: "2026-12-22",
    });
  });
});

test("the sample data says when its quotes were sent", () => {
  const db = getDb();
  db.run("DELETE FROM quotes");
  seedDemoData();
  const rows = db.query("SELECT status, sent_at, issue_date FROM quotes").all() as {
    status: string;
    sent_at: string | null;
    issue_date: string;
  }[];
  expect(rows.some((q) => q.status === "sent")).toBe(true);
  for (const q of rows) {
    expect(q.sent_at?.slice(0, 10) ?? null).toBe(q.status === "draft" ? null : q.issue_date);
  }
});
