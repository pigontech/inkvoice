// Reminders for quotes: which day a rule sends on, who gets it, that nobody
// gets the same one twice, and that quote rules and invoice rules stay apart.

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
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import {
  type OutgoingEmail,
  type SendEmailResult,
  setFallbackMailSender,
} from "../services/email.service";
import { createInvoice, markSent } from "../services/invoice.service";
import {
  acceptQuote,
  convertToInvoice,
  createQuote,
  deleteQuote,
  getQuote,
  publishQuote,
  recordQuoteSent,
  rejectQuote,
  sendQuote,
} from "../services/quote.service";
import { listQuoteReminders, processQuoteReminders } from "../services/quote-reminder.service";
import {
  createRule,
  deleteRule,
  processAllReminders,
  updateRule,
} from "../services/reminder.service";
import { runScheduledTasks } from "../services/scheduler";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";

const TEST_DB = "./data/test-quote-reminders.db";
const previousEnv = {
  SMTP_HOST: process.env.SMTP_HOST,
  SESSION_TTL: process.env.SESSION_TTL,
  PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL,
};
let app: Hono;
let token: string;
let sent: OutgoingEmail[] = [];
let emailAvailable = true;
/** What the mail server answers to an address; delivered when it returns nothing. */
let answer: (to: string) => SendEmailResult | undefined = () => undefined;

async function call(method: string, path: string, body?: unknown, auth = token) {
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${auth}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as any };
}

/** The clock, at noon UTC of a day. */
const on = (day: string) => setSystemTime(new Date(`${day}T12:00:00Z`));

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  process.env.PUBLIC_BASE_URL = "https://billing.business.example";
  // The tests move the clock by weeks.
  process.env.SESSION_TTL = String(400 * 86400);
  delete process.env.SMTP_HOST;
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  setFallbackMailSender({
    isAvailable: async () => emailAvailable,
    send: async (message) => {
      sent.push(message);
      return answer(message.to) ?? { success: true };
    },
  });
  on("2026-12-01");
  const login = await call("POST", "/auth/login", { username: "admin", password: "testpass123" });
  token = login.json.data.token;
});

beforeEach(() => {
  sent = [];
  emailAvailable = true;
  answer = () => undefined;
  on("2026-12-10");
});

afterEach(() => {
  const db = getDb();
  for (const table of ["reminder_log", "reminder_rules", "quotes", "invoices"]) {
    db.run(`DELETE FROM ${table}`);
  }
  updateSettings({ locale: "en-US", number_format: "", date_format: "", email_bcc: "" });
});

afterAll(() => {
  setSystemTime();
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

const items = [{ description: "Work", quantity: 1, unit_price: 100 }];

function customer(name: string, data: Parameters<typeof createCustomer>[0] = {}) {
  return createCustomer({ name, email: `${name.toLowerCase()}@client.example`, ...data });
}

/** An open invoice due on a day. */
function invoiceDue(due_date: string) {
  const inv = createInvoice({
    customer_id: customer("Invoiced").id,
    issue_date: "2026-11-01",
    due_date,
    items,
  });
  markSent(inv.id);
  return inv.id;
}

type Rule = Parameters<typeof createRule>[0];

function quoteRule(type: "after_sent" | "before_expiry", days: number, data: Partial<Rule> = {}) {
  return createRule({
    name: `${type} ${days}`,
    target: "quote",
    type,
    days_offset: days,
    email_subject: "Quote {{quote_number}}",
    email_body: "Hi {{customer_name}}, {{total}} until {{valid_until}}.",
    is_active: true,
    ...data,
  });
}

interface Sent {
  to?: string[];
  valid_until?: string | null;
  customer?: Parameters<typeof createCustomer>[0];
  quote?: Partial<Parameters<typeof createQuote>[0]>;
}

/** A quote that went out on a day, published and waiting for an answer. */
function sentQuote(name: string, day: string, data: Sent = {}) {
  const { id } = createQuote({
    customer_id: customer(name, data.customer).id,
    issue_date: day,
    valid_until: data.valid_until ?? null,
    currency: "USD",
    items,
    ...data.quote,
  });
  sendQuote(id);
  publishQuote(id);
  recordQuoteSent(id, data.to ?? [`${name.toLowerCase()}@client.example`]);
  sentOn(id, day);
  return id;
}

/** SQLite does not follow the tests' clock, so the day a quote went out is set by hand. */
const sentOn = (id: string, day: string) =>
  getDb().run("UPDATE quotes SET sent_at = ? WHERE id = ?", [`${day} 09:00:00`, id]);

const reached = () => sent.map((m) => m.to.split("@")[0]).sort();
const refuse = (error = "550 No such user"): SendEmailResult => ({ success: false, error });

describe("quote rules and invoice rules stay apart", () => {
  test("a quote rule never writes to an invoice's customer", async () => {
    // Due today, 3 days ago and in 3 days: every day an unknown type could mean.
    for (const day of ["2026-12-10", "2026-12-07", "2026-12-13"]) invoiceDue(day);
    quoteRule("after_sent", 3);
    quoteRule("before_expiry", 3);
    expect(await processAllReminders()).toEqual({ sent: 0, errors: 0 });
    expect(sent).toEqual([]);
  });

  test("an invoice rule never writes to a quote's customer", async () => {
    sentQuote("Ada", "2026-12-07", { valid_until: "2026-12-13" });
    const text = { email_subject: "Invoice", email_body: "Body", is_active: true };
    for (const type of ["before_due", "on_due", "after_due"]) {
      createRule({ name: type, type, days_offset: type === "on_due" ? 0 : 3, ...text });
    }
    expect(await processQuoteReminders()).toEqual({ sent: 0, errors: 0 });
    expect(await processAllReminders()).toEqual({ sent: 0, errors: 0 });
  });

  test("a rule without a target is for invoices, as before", async () => {
    invoiceDue("2026-12-07");
    const { status, json } = await call("POST", "/reminder-rules", {
      name: "Overdue",
      type: "after_due",
      days_offset: 3,
      email_subject: "Invoice {{invoice_number}}",
      email_body: "Body",
      is_active: true,
    });
    expect(status).toBe(201);
    expect(json.data).toMatchObject({ target: "invoice", view_condition: "any" });
    expect(await processAllReminders()).toEqual({ sent: 1, errors: 0 });
  });
});

describe("the rules API", () => {
  const body = {
    name: "Follow up",
    target: "quote",
    type: "after_sent",
    days_offset: 5,
    email_subject: "Subject",
    email_body: "Body",
    is_active: true,
  };

  test("takes a rule for quotes and lists it with its target", async () => {
    const created = await call("POST", "/reminder-rules", body);
    expect(created.status).toBe(201);
    const { json } = await call("GET", "/reminder-rules");
    expect(json.data).toMatchObject([{ id: created.json.data.id, ...body, is_active: 1 }]);
  });

  test("refuses a timing, day or condition that does not go with the target", async () => {
    for (const wrong of [
      { type: "after_due" },
      { target: "invoice" },
      { target: undefined },
      { target: "receipt" },
      { days_offset: 0 },
      { days_offset: -2 },
      { view_condition: "viewed" },
    ]) {
      const res = await call("POST", "/reminder-rules", { ...body, ...wrong });
      expect({ wrong, status: res.status }).toEqual({ wrong, status: 400 });
    }
    expect((await call("GET", "/reminder-rules")).json.data).toEqual([]);
  });

  test("checks an edit together with what the rule already has", async () => {
    const quote = quoteRule("after_sent", 5).id;
    const invoice = createRule({
      name: "Due",
      type: "on_due",
      days_offset: 0,
      email_subject: "Subject",
      email_body: "Body",
    }).id;
    const put = async (id: string, change: object) =>
      (await call("PUT", `/reminder-rules/${id}`, change)).status;

    expect(await put(quote, { type: "on_due" })).toBe(400);
    expect(await put(quote, { days_offset: 0 })).toBe(400);
    expect(await put(quote, { view_condition: "not_viewed" })).toBe(400);
    expect(await put(quote, { target: "invoice", type: "after_due" })).toBe(400);
    expect(await put(invoice, { type: "before_expiry", days_offset: 3 })).toBe(400);
    expect(await put(invoice, { target: "quote", type: "after_sent", days_offset: 3 })).toBe(400);

    expect(await put(quote, { target: "quote", type: "before_expiry", days_offset: 2 })).toBe(200);
    expect(await put(invoice, { view_condition: "viewed" })).toBe(200);
    expect(await put(invoice, { is_active: 0 })).toBe(200);
  });
});

describe("the day a rule sends on", () => {
  test("days after the quote was sent, once", async () => {
    sentQuote("Early", "2026-12-06");
    sentQuote("Due", "2026-12-07");
    sentQuote("Late", "2026-12-08");
    quoteRule("after_sent", 3);
    expect(await processQuoteReminders()).toEqual({ sent: 1, errors: 0 });
    expect(await processQuoteReminders()).toEqual({ sent: 0, errors: 0 });
    expect(reached()).toEqual(["due"]);
  });

  test("again after the quote was sent again", async () => {
    const id = sentQuote("Ada", "2026-12-07");
    quoteRule("after_sent", 3);
    await processQuoteReminders();
    sentOn(id, "2026-12-11");
    on("2026-12-14");
    await processQuoteReminders();
    expect(reached()).toEqual(["ada", "ada"]);
    expect(listQuoteReminders(id).map((r) => r.for_date)).toEqual(["2026-12-14", "2026-12-10"]);
  });

  test("days before the last valid day, once for that day", async () => {
    const id = sentQuote("Due", "2026-12-01", { valid_until: "2026-12-13" });
    sentQuote("Later", "2026-12-01", { valid_until: "2026-12-14" });
    sentQuote("Open", "2026-12-01");
    quoteRule("before_expiry", 3);
    await processQuoteReminders();
    // Sent again without a new last day: the customer knows it already.
    sentOn(id, "2026-12-09");
    await processQuoteReminders();
    expect(reached()).toEqual(["due"]);
    expect(listQuoteReminders(id)).toMatchObject([
      { for_date: "2026-12-13", sent_to: "due@client.example", status: "sent", attempts: 1 },
    ]);
  });

  test("not on the day the quote itself went out", async () => {
    sentQuote("Today", "2026-12-10", { valid_until: "2026-12-13" });
    quoteRule("before_expiry", 3);
    await processQuoteReminders();
    expect(sent).toEqual([]);
  });

  test("a quote sent before the app wrote that down still hears about its last day", async () => {
    const id = sentQuote("Old", "2026-12-01", { valid_until: "2026-12-13" });
    getDb().run("UPDATE quotes SET sent_at = NULL, sent_to = NULL WHERE id = ?", [id]);
    quoteRule("after_sent", 3);
    quoteRule("before_expiry", 3);
    await processQuoteReminders();
    expect(sent.map((m) => m.to)).toEqual(["old@client.example"]);
  });

  test("a rule that is off sends nothing", async () => {
    sentQuote("Ada", "2026-12-07");
    quoteRule("after_sent", 3, { is_active: false });
    await processQuoteReminders();
    expect(sent).toEqual([]);
  });

  test("the scheduler sends them", async () => {
    sentQuote("Ada", "2026-12-07");
    quoteRule("after_sent", 3);
    await runScheduledTasks();
    expect(reached()).toEqual(["ada"]);
  });
});

describe("quotes that get no reminder", () => {
  test("answered, converted, expired, deleted, taken offline or never sent", async () => {
    const quote = (name: string) => sentQuote(name, "2026-12-07", { valid_until: "2026-12-20" });
    acceptQuote(quote("Accepted"));
    rejectQuote(quote("Rejected"));
    convertToInvoice(quote("Converted"));
    deleteQuote(quote("Deleted"));
    const set = (id: string, sql: string) =>
      getDb().run(`UPDATE quotes SET ${sql} WHERE id = ?`, [id]);
    set(quote("Expired"), "status = 'expired'");
    set(quote("Over"), "valid_until = '2026-12-08'");
    set(quote("Offline"), "is_published = 0");
    set(quote("Draft"), "status = 'draft'");
    quote("Open");
    quoteRule("after_sent", 3);
    await processQuoteReminders();
    expect(reached()).toEqual(["open"]);
  });

  test("answered while the run was sending", async () => {
    const ids = [sentQuote("Ada", "2026-12-07"), sentQuote("Bob", "2026-12-07")];
    quoteRule("after_sent", 3);
    answer = (to) => {
      acceptQuote(ids[to.startsWith("ada") ? 1 : 0]);
      return undefined;
    };
    expect(await processQuoteReminders()).toEqual({ sent: 1, errors: 0 });
  });
});

describe("who gets it", () => {
  test("the addresses the quote went to, with the global BCC", async () => {
    updateSettings({ email_bcc: "archive@business.example" });
    const id = sentQuote("Ada", "2026-12-07", {
      to: ["buyer@client.example", "boss@client.example"],
    });
    quoteRule("after_sent", 3);
    await processQuoteReminders();
    expect(sent).toMatchObject([
      {
        to: "buyer@client.example",
        cc: ["boss@client.example"],
        bcc: ["archive@business.example"],
      },
    ]);
    expect(listQuoteReminders(id)[0].sent_to).toBe("buyer@client.example, boss@client.example");
  });

  test("the customer's main address when that is not known, and nobody without one", async () => {
    sentQuote("Ada", "2026-12-07", {
      to: [],
      customer: { extra_emails: "books@client.example" },
    });
    sentQuote("Nomail", "2026-12-07", { to: [], customer: { email: "" } });
    quoteRule("after_sent", 3);
    expect(await processQuoteReminders()).toEqual({ sent: 1, errors: 0 });
    expect(sent).toMatchObject([{ to: "ada@client.example", cc: [] }]);
  });
});

describe("a reminder that does not go out", () => {
  test("is tried again on the next two runs, then no more", async () => {
    const id = sentQuote("Ada", "2026-12-07");
    quoteRule("after_sent", 3);
    answer = () => refuse();
    for (let run = 0; run < 5; run++) await processQuoteReminders();
    expect(sent).toHaveLength(3);
    expect(listQuoteReminders(id)).toMatchObject([
      { status: "failed", attempts: 3, error: "550 No such user", sent_at: null },
    ]);
  });

  test("goes out when a later try works", async () => {
    const id = sentQuote("Ada", "2026-12-07");
    quoteRule("after_sent", 3);
    answer = () => refuse();
    await processQuoteReminders();
    answer = () => undefined;
    await processQuoteReminders();
    await processQuoteReminders();
    expect(sent).toHaveLength(2);
    expect(listQuoteReminders(id)).toMatchObject([{ status: "sent", attempts: 2, error: null }]);
  });

  test("is not tried again on another day", async () => {
    sentQuote("Ada", "2026-12-07");
    quoteRule("after_sent", 3);
    answer = () => refuse();
    await processQuoteReminders();
    on("2026-12-11");
    await processQuoteReminders();
    expect(sent).toHaveLength(1);
  });

  test("is not repeated when a copy was delivered or the server stopped while sending", async () => {
    const copied = sentQuote("Ada", "2026-12-07");
    const { id: rule } = quoteRule("after_sent", 3);
    answer = () => ({ success: false, error: "550 No such user", cc_delivered: true });
    await processQuoteReminders();
    const stopped = sentQuote("Bob", "2026-12-07");
    getDb().run(
      `INSERT INTO quote_reminder_log (quote_id, rule_id, for_date, sent_to, status)
       VALUES (?, ?, '2026-12-10', 'bob@client.example', 'sending')`,
      [stopped, rule],
    );
    await processQuoteReminders();
    expect(reached()).toEqual(["ada"]);
    expect(listQuoteReminders(copied)).toMatchObject([{ status: "failed", attempts: 3 }]);
    expect(listQuoteReminders(stopped)).toMatchObject([{ status: "failed", error: "interrupted" }]);
  });

  test("three in a row stop the run, and those not tried come first on the next one", async () => {
    for (let i = 0; i < 5; i++) sentQuote(`C${i}`, "2026-12-07");
    quoteRule("after_sent", 3);
    answer = () => refuse("Connection refused");
    expect(await processQuoteReminders()).toEqual({ sent: 0, errors: 3 });
    const first = reached();
    sent = [];
    answer = () => undefined;
    expect(await processQuoteReminders()).toEqual({ sent: 5, errors: 0 });
    expect(sent.slice(0, 2).some((m) => first.includes(m.to.split("@")[0]))).toBe(false);
  });

  test("without a mail server nothing is tried and nothing is written down", async () => {
    const id = sentQuote("Ada", "2026-12-07");
    quoteRule("after_sent", 3);
    emailAvailable = false;
    expect(await processQuoteReminders()).toEqual({ sent: 0, errors: 0 });
    expect(listQuoteReminders(id)).toEqual([]);
    emailAvailable = true;
    expect(await processQuoteReminders()).toEqual({ sent: 1, errors: 0 });
  });

  test("a run stops at 100 emails or when its time is up", async () => {
    for (let i = 0; i < 101; i++) sentQuote(`C${i}`, "2026-12-07");
    quoteRule("after_sent", 3);
    expect(await processQuoteReminders(0)).toEqual({ sent: 0, errors: 0 });
    expect(await processQuoteReminders()).toEqual({ sent: 100, errors: 0 });
    expect(await processQuoteReminders()).toEqual({ sent: 1, errors: 0 });
    expect(new Set(reached()).size).toBe(101);
  });
});

describe("the email", () => {
  const remind = async (data: Sent = {}, rule: Partial<Rule> = {}) => {
    const id = sentQuote("Ada", "2026-12-07", { valid_until: "2026-12-31", ...data });
    quoteRule("after_sent", 3, rule);
    await processQuoteReminders();
    return { quote: getQuote(id)!, email: sent[0] };
  };

  test("has the rule's words, the total, the last day and a button to the quote", async () => {
    const { quote, email } = await remind();
    const link = `https://billing.business.example/public/quote/${quote.share_token}`;
    expect(email.subject).toBe(`Quote ${quote.quote_number}`);
    expect(email.text).toBe(
      `Hi Ada, $100.00 until Dec 31, 2026.\n\nTotal: $100.00\nValid until: Dec 31, 2026\n\nView quote: ${link}`,
    );
    expect(email.html).toContain(`href="${link}"`);
  });

  test("leaves the last day out for a quote without one", async () => {
    const { email } = await remind({ valid_until: null });
    expect(email.text).toContain("Total: $100.00");
    expect(email.text).not.toContain("Valid until");
    expect(email.html).not.toContain("Valid until");
  });

  test("labels follow the quote, then the customer, then the workspace, then English", async () => {
    const button = async (data: Sent, workspace: string) => {
      getDb().run("DELETE FROM quotes");
      getDb().run("DELETE FROM reminder_rules");
      sent = [];
      updateSettings({ locale: workspace });
      return (await remind(data)).email.text?.match(/\n(.+): https:/)?.[1];
    };
    const customer = { language: "tr-TR" };
    expect(await button({ customer, quote: { locale: "de-DE" } }, "fr-FR")).toBe("Angebot ansehen");
    expect(await button({ customer }, "fr-FR")).toBe("Teklifi görüntüle");
    expect(await button({}, "fr-FR")).toBe("Voir le devis");
    expect(await button({}, "es-ES")).toBe("Ver presupuesto");
    expect(await button({}, "ja-JP")).toBe("View quote");
  });

  test("writes the total and the date in the workspace's formats", async () => {
    updateSettings({ date_format: "DD.MM.YYYY", number_format: "1.000,00" });
    const { email } = await remind();
    expect(email.text).toContain("until 31.12.2026.");
    expect(email.text).toContain("100,00");
  });

  test("names the month in the language of its labels", async () => {
    updateSettings({ locale: "fr-FR", date_format: "D MMMM YYYY" });
    const { email } = await remind();
    expect(email.text).toContain("until 31 décembre 2026.");
  });

  test("a customer's name is text: no placeholder, no HTML, no second subject line", async () => {
    const { email } = await remind(
      { customer: { name: "A $& {{total}} <b>B</b>" } },
      { email_subject: "For {{customer_name}}\r\nBcc: x@evil.example" },
    );
    expect(email.subject).toBe("For A $& {{total}} <b>B</b> Bcc: x@evil.example");
    expect(email.text).toStartWith("Hi A $& {{total}} <b>B</b>, $100.00");
    expect(email.html).not.toContain("<b>B</b>");
  });
});

describe("the reminders of a quote", () => {
  test("are read with the permission for invoices, and go with their rule", async () => {
    const id = sentQuote("Ada", "2026-12-07");
    const rule = quoteRule("after_sent", 3, { name: "Follow up" });
    await processQuoteReminders();

    const db = getDb();
    db.run(
      "INSERT INTO users (id, username, password_hash, is_admin, is_active, role) VALUES ('viewer', 'viewer', 'x', 0, 1, 'Viewer'), ('nobody', 'nobody', 'x', 0, 1, NULL)",
    );
    const as = (user: string) => signToken({ sub: user, username: user, is_admin: false });
    const path = `/quotes/${id}/reminders`;
    expect((await call("GET", path, undefined, await as("nobody"))).status).toBe(403);
    const seen = await call("GET", path, undefined, await as("viewer"));
    expect(seen.json.data).toMatchObject([
      { rule_id: rule.id, rule_name: "Follow up", sent_to: "ada@client.example", status: "sent" },
    ]);

    updateRule(rule.id, { name: "Renamed" });
    expect(listQuoteReminders(id)[0].rule_name).toBe("Renamed");
    expect(deleteRule(rule.id)).toBe(true);
    expect(listQuoteReminders(id)).toEqual([]);
  });
});
