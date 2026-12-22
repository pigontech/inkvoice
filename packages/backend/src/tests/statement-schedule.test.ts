// Statements that go out on their own: when a run is due and for which period,
// who gets one, and that nobody gets the same one twice.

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
import {
  createCreditNote,
  createInvoice,
  markSent,
  voidInvoice,
} from "../services/invoice.service";
import { recordPayment } from "../services/payment.service";
import { getSetting, updateSettings } from "../services/settings.service";
import { buildStatementData } from "../services/statement.service";
import {
  lastFullPeriod,
  latestRunDay,
  nextRunDay,
  processAllStatements,
} from "../services/statement-schedule.service";
import { listSentStatements, sendStatement } from "../services/statement-send.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-statement-schedule.db";
const previousSmtpHost = process.env.SMTP_HOST;
const previousSessionTtl = process.env.SESSION_TTL;
let app: Hono;
let token: string;
let sent: OutgoingEmail[] = [];
let emailAvailable = true;
/** What the mail server answers to an address; delivered when it returns nothing. */
let answer: (to: string) => SendEmailResult | null | undefined = () => undefined;

async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as any };
}

/** The clock, at noon UTC of a day. */
const on = (day: string) => setSystemTime(new Date(`${day}T12:00:00Z`));

function schedule(settings: Record<string, string> = {}) {
  updateSettings({
    statement_auto_enabled: "true",
    statement_auto_frequency: "monthly",
    statement_auto_day: "1",
    statement_auto_filter: "open",
    statement_next_run_date: "2026-12-01",
    ...settings,
  });
}

function customer(name: string, data: Parameters<typeof createCustomer>[0] = {}) {
  return createCustomer({ name, email: `${name.toLowerCase()}@client.example`, ...data });
}

function invoice(customerId: string, issue_date: string, amount = 100, extra = {}) {
  const inv = createInvoice({
    customer_id: customerId,
    issue_date,
    due_date: issue_date,
    currency: "USD",
    items: [{ description: "Work", quantity: 1, unit_price: amount }],
    ...extra,
  });
  markSent(inv.id);
  return inv;
}

/** An invoice of 100 settled in November with its discount of 2. */
function settleWithDiscount(customerId: string) {
  const inv = invoice(customerId, "2026-11-10", 100, {
    cash_discount_type: "amount",
    cash_discount_value: 2,
    cash_discount_days: 10,
  });
  const paid = recordPayment(inv.id, {
    amount: 98,
    payment_date: "2026-11-12",
    apply_cash_discount: true,
  });
  if (!paid.success) throw new Error(paid.error);
}

/** A customer with 100 open since 10 November. */
function owing(name: string, data: Parameters<typeof createCustomer>[0] = {}) {
  const c = customer(name, data);
  invoice(c.id, "2026-11-10");
  return c;
}

const reached = () => sent.map((m) => m.to.split("@")[0]).sort();
const nextRun = () => getSetting("statement_next_run_date");
const refuse = (error = "550 No such user"): SendEmailResult => ({ success: false, error });

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  // The tests move the clock by months.
  process.env.SESSION_TTL = String(400 * 86400);
  delete process.env.SMTP_HOST;
  resetEnvCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  setFallbackMailSender({
    isAvailable: async () => emailAvailable,
    send: async (message) => {
      const reply = answer(message.to);
      if (reply !== undefined) return reply;
      sent.push(message);
      return { success: true };
    },
  });
});

beforeEach(async () => {
  on("2026-12-01");
  token = (await call("POST", "/auth/login", { username: "admin", password: "testpass123" })).json
    .data.token;
});

afterEach(() => {
  sent = [];
  answer = () => undefined;
  emailAvailable = true;
  const db = getDb();
  for (const table of ["statement_log", "payments", "invoices", "customers", "activity_log"]) {
    db.run(`DELETE FROM ${table}`);
  }
  db.run("DELETE FROM settings WHERE key LIKE 'statement_%'");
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
  if (previousSmtpHost === undefined) delete process.env.SMTP_HOST;
  else process.env.SMTP_HOST = previousSmtpHost;
  if (previousSessionTtl === undefined) delete process.env.SESSION_TTL;
  else process.env.SESSION_TTL = previousSessionTtl;
  resetEnvCache();
});

describe("the days a schedule runs on", () => {
  test("weekly, on a weekday from Monday to Sunday", () => {
    // 22 December 2026 is a Tuesday.
    const week = (day: number) => {
      const s = { frequency: "weekly", day } as const;
      return [latestRunDay(s, "2026-12-22"), nextRunDay(s, "2026-12-22")];
    };
    expect(week(1)).toEqual(["2026-12-21", "2026-12-28"]);
    expect(week(2)).toEqual(["2026-12-22", "2026-12-29"]);
    expect(week(7)).toEqual(["2026-12-20", "2026-12-27"]);
  });

  test("monthly and quarterly, on a day of the month", () => {
    const run = (frequency: "monthly" | "quarterly", day: number, today: string) => {
      const s = { frequency, day };
      return [latestRunDay(s, today), nextRunDay(s, today)];
    };
    expect(run("monthly", 5, "2026-12-22")).toEqual(["2026-12-05", "2027-01-05"]);
    expect(run("monthly", 22, "2026-12-22")).toEqual(["2026-12-22", "2027-01-22"]);
    expect(run("monthly", 28, "2027-01-10")).toEqual(["2026-12-28", "2027-01-28"]);
    expect(run("quarterly", 10, "2026-12-22")).toEqual(["2026-10-10", "2027-01-10"]);
    expect(run("quarterly", 10, "2027-01-09")).toEqual(["2026-10-10", "2027-01-10"]);
    expect(run("quarterly", 10, "2027-01-10")).toEqual(["2027-01-10", "2027-04-10"]);
  });

  test("the period is the last full week, month or quarter before", () => {
    const period = (frequency: "weekly" | "monthly" | "quarterly", day: string) => {
      const { from, to } = lastFullPeriod(frequency, day);
      return `${from} ${to}`;
    };
    // Monday to Sunday; a Sunday is not over yet.
    expect(period("weekly", "2026-12-21")).toBe("2026-12-14 2026-12-20");
    expect(period("weekly", "2026-12-20")).toBe("2026-12-07 2026-12-13");
    expect(period("weekly", "2027-01-01")).toBe("2026-12-21 2026-12-27");
    expect(period("monthly", "2027-02-01")).toBe("2027-01-01 2027-01-31");
    expect(period("monthly", "2027-03-01")).toBe("2027-02-01 2027-02-28");
    expect(period("monthly", "2028-03-28")).toBe("2028-02-01 2028-02-29");
    expect(period("monthly", "2027-01-15")).toBe("2026-12-01 2026-12-31");
    expect(period("quarterly", "2027-01-05")).toBe("2026-10-01 2026-12-31");
    expect(period("quarterly", "2027-04-01")).toBe("2027-01-01 2027-03-31");
  });
});

describe("the settings", () => {
  const save = (body: Record<string, string>) => call("PUT", "/settings", body);

  test("are off on an existing install, which sends nothing", async () => {
    owing("Quiet");
    on("2027-01-01");
    expect(await processAllStatements()).toEqual({ sent: 0, errors: 0 });
    expect((await save({ company_name: "Same as before" })).status).toBe(200);
    expect(await processAllStatements()).toEqual({ sent: 0, errors: 0 });
    expect(sent).toEqual([]);
    expect(nextRun()).toBeNull();
  });

  test("turning the schedule on picks the next day after today and sends nothing today", async () => {
    owing("Later");
    const res = await save({ statement_auto_enabled: "true" });
    expect(res.status).toBe(200);
    // Monthly on the 1st by default, and today is one.
    expect(res.json.data.statement_next_run_date).toBe("2027-01-01");
    await processAllStatements();
    expect(sent).toEqual([]);
  });

  test("a new day or frequency moves the next run, anything else keeps it", async () => {
    await save({ statement_auto_enabled: "true", statement_auto_day: "5" });
    expect(nextRun()).toBe("2026-12-05");
    on("2026-12-05");
    await save({ statement_auto_filter: "overdue", statement_auto_day: "5" });
    expect(nextRun()).toBe("2026-12-05");
    await save({ statement_auto_day: "4" });
    expect(nextRun()).toBe("2027-01-04");
    await save({ statement_auto_frequency: "quarterly" });
    expect(nextRun()).toBe("2027-01-04");
    await save({ statement_auto_frequency: "weekly", statement_auto_day: "1" });
    expect(nextRun()).toBe("2026-12-07");
    await save({ statement_auto_enabled: "false" });
    expect(nextRun()).toBe("");
  });

  test("the next run date and the last run are the server's own", async () => {
    const res = await save({
      statement_auto_enabled: "true",
      statement_next_run_date: "2026-01-01",
      statement_last_run: "{}",
    });
    expect(res.json.data.statement_next_run_date).toBe("2027-01-01");
    expect(res.json.data.statement_last_run).toBeUndefined();
    expect(getSetting("statement_last_run")).toBeNull();
    await save({ statement_auto_enabled: "true", statement_next_run_date: "" });
    expect(nextRun()).toBe("2027-01-01");
  });

  test("are refused when they make no sense", async () => {
    const refused: Record<string, string>[] = [
      { statement_auto_enabled: "yes" },
      { statement_auto_frequency: "daily" },
      { statement_auto_filter: "everyone" },
      { statement_auto_day: "29" },
      { statement_auto_day: "0" },
      { statement_auto_day: "1.5" },
      { statement_auto_frequency: "weekly", statement_auto_day: "8" },
    ];
    for (const body of refused) {
      expect((await save(body)).status).toBe(400);
    }
    // The stored day has to fit the new frequency too.
    await save({ statement_auto_day: "15" });
    const res = await save({ statement_auto_frequency: "weekly" });
    expect(res.status).toBe(400);
    expect(res.json.error).toContain("weekday from 1 (Monday) to 7 (Sunday)");
  });
});

describe("who gets a statement", () => {
  test("customers who owe something, with an address, who did not opt out", async () => {
    schedule();
    owing("Owes", { extra_emails: "books@client.example" });
    owing("Nowhere", { email: "" });
    owing("Nonepicked", { email: "", extra_emails: "books@none.example" });
    owing("Optedout", { statement_auto: 0 });
    customer("Empty");
    const settled = owing("Settled");
    recordPayment(
      (getDb().query("SELECT id FROM invoices WHERE customer_id = ?").get(settled.id) as any).id,
      { amount: 100, payment_date: "2026-11-20" },
    );
    const drafts = customer("Drafts");
    createInvoice({
      customer_id: drafts.id,
      issue_date: "2026-11-10",
      items: [{ description: "Work", quantity: 1, unit_price: 100 }],
    });

    updateSettings({ email_bcc: "archive@business.example" });
    try {
      expect(await processAllStatements()).toEqual({ sent: 1, errors: 0 });
    } finally {
      updateSettings({ email_bcc: "" });
    }
    expect(sent[0].to).toBe("owes@client.example");
    expect(sent[0].cc).toEqual([]);
    expect(sent[0].bcc).toEqual(["archive@business.example"]);
    expect(sent[0].subject).toContain("2026-11-01 to 2026-11-30");
    expect(nextRun()).toBe("2027-01-01");
  });

  test("at the addresses picked for statements, also without a main one", async () => {
    schedule();
    const extra_emails = "books@client.example, events@client.example";
    owing("Picked", { extra_emails, statement_to: "books@client.example" });
    owing("Nomain", { email: "", extra_emails, statement_to: "events@client.example" });
    await processAllStatements();
    expect(reached()).toEqual(["books", "events"]);
    expect(sent.flatMap((m) => m.cc)).toEqual([]);
  });

  test("open: not when everything on the statement has been paid since", async () => {
    schedule();
    on("2026-12-04");
    const paidSince = customer("Paidsince");
    const inv = invoice(paidSince.id, "2026-11-10");
    recordPayment(inv.id, { amount: 100, payment_date: "2026-12-02" });
    invoice(paidSince.id, "2026-12-03", 40);
    const credited = customer("Credited");
    const creditedInvoice = invoice(credited.id, "2026-11-10");
    const note = createCreditNote(creditedInvoice.id);
    if (!note.success) throw new Error(note.error);
    markSent(note.data.id);
    owing("Owes");

    await processAllStatements();
    expect(reached()).toEqual(["owes"]);
  });

  test("open: not when the rest was the early-payment discount", async () => {
    schedule();
    settleWithDiscount(customer("Discounted").id);
    await processAllStatements();
    expect(sent).toEqual([]);
    expect(nextRun()).toBe("2027-01-01");
  });

  test("overdue: only with an invoice past its due date today", async () => {
    schedule({ statement_auto_filter: "overdue" });
    owing("Late");
    const later = customer("Notyet");
    invoice(later.id, "2026-11-10", 100, { due_date: "2026-12-01" });
    await processAllStatements();
    expect(reached()).toEqual(["late"]);
  });

  test("activity: anyone with a line in the period, also when nothing is owed", async () => {
    schedule({ statement_auto_filter: "activity" });
    const settled = customer("Settled");
    recordPayment(invoice(settled.id, "2026-10-05").id, {
      amount: 100,
      payment_date: "2026-11-02",
    });
    owing("Owes");
    const old = customer("Oldinvoice");
    invoice(old.id, "2026-10-05");
    const voided = customer("Voided");
    voidInvoice(invoice(voided.id, "2026-11-05").id);
    await processAllStatements();
    expect(reached()).toEqual(["owes", "settled"]);
  });

  test("the balance a filter goes by is the statement's closing balance", async () => {
    schedule();
    const euro = customer("Euro");
    const euroInvoice = invoice(euro.id, "2026-11-10", 100, {
      currency: "EUR",
      exchange_rate: 1.2,
    });
    recordPayment(euroInvoice.id, { amount: 40, payment_date: "2026-11-15" });
    const overpaid = customer("Overpaid");
    invoice(overpaid.id, "2026-11-10", 30);
    recordPayment(invoice(overpaid.id, "2026-11-11", 50).id, {
      amount: 90,
      payment_date: "2026-11-12",
    });
    // Only the discount makes this balance zero: the open invoice is made up for
    // by a credit note that names no invoice.
    const discounted = customer("Discounted");
    settleWithDiscount(discounted.id);
    invoice(discounted.id, "2026-11-11", 30);
    invoice(discounted.id, "2026-11-12", -30, { type: "credit_note" });
    await processAllStatements();
    for (const c of [euro, overpaid, discounted]) {
      const closing = buildStatementData(c.id, "2026-11-01", "2026-11-30")?.closing_balance_raw;
      expect(listSentStatements(c.id).length).toBe((closing ?? 0) > 0 ? 1 : 0);
    }
    expect(reached()).toEqual(["euro"]);
  });

  test("the opt-out is kept by a client that does not send it", async () => {
    const created = await call("POST", "/customers", { name: "Opt Ltd", statement_auto: false });
    const { id } = created.json.data;
    expect(created.json.data.statement_auto).toBe(0);
    const put = async (body: Record<string, unknown>) =>
      (await call("PUT", `/customers/${id}`, { name: "Opt Ltd", ...body })).json.data
        .statement_auto;
    expect(await put({})).toBe(0);
    expect(await put({ statement_auto: true })).toBe(1);
    expect(await put({})).toBe(1);
    expect(await put({ statement_auto: 0 })).toBe(0);
    const plain = await call("POST", "/customers", { name: "Plain Ltd" });
    expect(plain.json.data.statement_auto).toBe(1);
  });
});

describe("one statement per customer and period", () => {
  test("a second run the same day sends nothing", async () => {
    schedule();
    const { id } = owing("Once");
    await processAllStatements();
    updateSettings({ statement_next_run_date: "2026-12-01" });
    await processAllStatements();
    expect(sent.length).toBe(1);
    expect(listSentStatements(id)).toMatchObject([
      { kind: "auto", period_from: "2026-11-01", period_to: "2026-11-30", status: "sent" },
    ]);
    const entry = getDb()
      .query("SELECT user_name, metadata FROM activity_log WHERE action = 'statement_sent'")
      .all() as { user_name: string; metadata: string }[];
    expect(entry.length).toBe(1);
    expect(entry[0].user_name).toBe("System");
    expect(JSON.parse(entry[0].metadata).kind).toBe("auto");
  });

  test("two runs at the same time send each one once", async () => {
    schedule();
    for (const name of ["Ada", "Bob", "Cem"]) owing(name);
    await Promise.all([processAllStatements(), processAllStatements()]);
    expect(reached()).toEqual(["ada", "bob", "cem"]);
  });

  test("one the server stopped in the middle of is marked failed and not sent again", async () => {
    schedule();
    const { id } = owing("Halfway");
    owing("Waiting");
    getDb().run(
      `INSERT INTO statement_log (customer_id, kind, period_from, period_to, sent_to, status)
       VALUES (?, 'auto', '2026-11-01', '2026-11-30', 'halfway@client.example', 'sending')`,
      [id],
    );
    await processAllStatements();
    expect(reached()).toEqual(["waiting"]);
    expect(listSentStatements(id)).toMatchObject([{ status: "failed", error: "interrupted" }]);
    expect(nextRun()).toBe("2027-01-01");
    // By hand it goes out.
    const again = await sendStatement(id, { from: "2026-11-01", to: "2026-11-30" });
    expect(again.success).toBe(true);
  });

  test("one sent by hand for the same period counts, one for another period does not", async () => {
    schedule();
    const had = owing("Had");
    const other = owing("Other");
    await sendStatement(had.id, { from: "2026-11-01", to: "2026-11-30" });
    await sendStatement(other.id, { from: "2026-01-01", to: "2026-11-30" });
    sent = [];
    await processAllStatements();
    expect(reached()).toEqual(["other"]);
  });
});

describe("catching up", () => {
  test("a missed day runs on the next occasion, for the period it was due for", async () => {
    schedule({ statement_auto_day: "28", statement_next_run_date: "2027-01-28" });
    const { id } = owing("Missed");
    on("2027-02-02");
    await processAllStatements();
    expect(listSentStatements(id)).toMatchObject([
      { period_from: "2026-12-01", period_to: "2026-12-31" },
    ]);
    expect(nextRun()).toBe("2027-02-28");
    on("2027-02-28");
    await processAllStatements();
    expect(listSentStatements(id).map((s) => s.period_to)).toContain("2027-01-31");
    expect(nextRun()).toBe("2027-03-28");
  });

  test("after months without a run only the latest period goes out", async () => {
    schedule({ statement_next_run_date: "2026-12-01" });
    const { id } = owing("Months");
    on("2027-05-20");
    await processAllStatements();
    await processAllStatements();
    expect(listSentStatements(id)).toMatchObject([
      { period_from: "2027-04-01", period_to: "2027-04-30" },
    ]);
    expect(nextRun()).toBe("2027-06-01");
  });

  test("a run that goes on past midnight stays with its period", async () => {
    // Sunday's run sends the week before; on Monday that week is still the one.
    schedule({
      statement_auto_frequency: "weekly",
      statement_auto_day: "7",
      statement_next_run_date: "2026-12-06",
    });
    const { id } = owing("Sunday");
    on("2026-12-06");
    answer = () => refuse("421 Try again later");
    await processAllStatements();
    on("2026-12-07");
    answer = () => undefined;
    await processAllStatements();
    expect(listSentStatements(id)).toMatchObject([
      { period_from: "2026-11-23", period_to: "2026-11-29", status: "sent", attempts: 2 },
    ]);
    expect(nextRun()).toBe("2026-12-13");
  });

  test("the figures are those of the end of the period", async () => {
    schedule();
    const c = customer("Figures");
    const inv = invoice(c.id, "2026-11-10");
    on("2026-12-09");
    recordPayment(inv.id, { amount: 25, payment_date: "2026-12-03" });
    invoice(c.id, "2026-12-08", 900);
    await processAllStatements();
    expect(sent[0].text).toContain("$100.00");
    expect(sent[0].html).not.toContain("$900.00");
  });
});

describe("when sending fails", () => {
  test("a failed one is tried again on the next two runs, then left alone", async () => {
    schedule();
    const { id } = owing("Broken");
    owing("Fine");
    answer = (to) => (to.startsWith("broken") ? refuse() : undefined);
    expect(await processAllStatements()).toEqual({ sent: 1, errors: 1 });
    expect(nextRun()).toBe("2026-12-01");
    expect(await processAllStatements()).toEqual({ sent: 0, errors: 1 });
    expect(await processAllStatements()).toEqual({ sent: 0, errors: 1 });
    expect(nextRun()).toBe("2027-01-01");
    expect(await processAllStatements()).toEqual({ sent: 0, errors: 0 });
    expect(listSentStatements(id)).toMatchObject([
      { status: "failed", attempts: 3, error: "550 No such user" },
    ]);
    expect(reached()).toEqual(["fine"]);
  });

  test("one that reached the customer's other addresses is not sent to them again", async () => {
    schedule();
    const { id } = owing("Half", {
      extra_emails: "books@client.example",
      statement_to: "half@client.example, books@client.example",
    });
    answer = () => ({ success: false, error: "The mail server refused", cc_delivered: true });
    expect(await processAllStatements()).toEqual({ sent: 0, errors: 1 });
    expect(nextRun()).toBe("2027-01-01");
    answer = () => undefined;
    updateSettings({ statement_next_run_date: "2026-12-01" });
    expect(await processAllStatements()).toEqual({ sent: 0, errors: 0 });
    expect(listSentStatements(id)).toMatchObject([{ status: "failed" }]);
  });

  test("three failures in a row end the run, and the others get their turn first", async () => {
    schedule();
    for (const name of ["Bad1", "Bad2", "Bad3", "Good"]) owing(name);
    answer = (to) => (to.startsWith("bad") ? refuse() : undefined);
    getDb().run("UPDATE customers SET created_at = '2025-01-01' WHERE name LIKE 'Bad%'");
    expect(await processAllStatements()).toEqual({ sent: 0, errors: 3 });
    expect(nextRun()).toBe("2026-12-01");
    expect(await processAllStatements()).toEqual({ sent: 1, errors: 3 });
    expect(reached()).toEqual(["good"]);
  });

  test("without email set up the run waits, and no try is used up", async () => {
    schedule();
    const { id } = owing("Patient");
    emailAvailable = false;
    expect(await processAllStatements()).toEqual({ sent: 0, errors: 0 });
    // Set up, but the sender turns the email down as if it were not.
    emailAvailable = true;
    answer = () => null;
    expect(await processAllStatements()).toEqual({ sent: 0, errors: 0 });
    expect(listSentStatements(id)).toEqual([]);
    expect(nextRun()).toBe("2026-12-01");
    answer = () => undefined;
    expect(await processAllStatements()).toEqual({ sent: 1, errors: 0 });
  });

  test("a failed one is not tried again once the customer has paid", async () => {
    schedule();
    const c = customer("Paidnow");
    const inv = invoice(c.id, "2026-11-10");
    answer = () => refuse();
    await processAllStatements();
    recordPayment(inv.id, { amount: 100, payment_date: "2026-12-01" });
    answer = () => undefined;
    expect(await processAllStatements()).toEqual({ sent: 0, errors: 0 });
    expect(nextRun()).toBe("2027-01-01");
  });
});

describe("a long list", () => {
  test("goes out a hundred at a time", async () => {
    schedule();
    for (let i = 0; i < 103; i++) owing(`Customer${i}`);
    expect(await processAllStatements()).toEqual({ sent: 100, errors: 0 });
    expect(nextRun()).toBe("2026-12-01");
    expect(await processAllStatements()).toEqual({ sent: 3, errors: 0 });
    expect(nextRun()).toBe("2027-01-01");
    expect(new Set(reached()).size).toBe(103);
  });

  test("stops when the time is up, and when the schedule is turned off", async () => {
    schedule();
    for (const name of ["Ada", "Bob"]) owing(name);
    expect(await processAllStatements(0)).toEqual({ sent: 0, errors: 0 });
    expect(nextRun()).toBe("2026-12-01");
    answer = () => {
      updateSettings({ statement_auto_enabled: "false", statement_next_run_date: "" });
      return undefined;
    };
    expect(await processAllStatements()).toEqual({ sent: 1, errors: 0 });
    expect(nextRun()).toBe("");
  });
});

describe("what Settings shows", () => {
  const status = async (query = "") =>
    (await call("GET", `/settings/statement-schedule${query}`)).json.data;

  test("how many customers the choices would reach, and how many have no address to send to", async () => {
    owing("Late");
    owing("Nowhere", { email: "" });
    owing("Unpicked", { email: "", extra_emails: "office@unpicked.test" });
    owing("Optedout", { statement_auto: 0 });
    const notYet = customer("Notyet");
    invoice(notYet.id, "2026-11-10", 100, { due_date: "2026-12-24" });
    expect(await status()).toEqual({
      preview: { from: "2026-11-01", to: "2026-11-30", customers: 2, without_email: 2 },
      next_run: "2027-01-01",
      last_run: null,
    });
    expect((await status("?filter=overdue")).preview.customers).toBe(1);
    const weekly = await status("?frequency=weekly&day=5");
    expect(weekly.preview).toMatchObject({ from: "2026-11-23", to: "2026-11-29" });
    expect(weekly.next_run).toBe("2026-12-04");
    expect((await call("GET", "/settings/statement-schedule?day=31")).status).toBe(400);
  });

  test("the date a run is due on, also while it is still going", async () => {
    schedule();
    expect((await status()).next_run).toBe("2026-12-01");
    expect((await status("?filter=overdue")).next_run).toBe("2026-12-01");
    expect((await status("?day=2")).next_run).toBe("2026-12-02");
  });

  test("how the last run went, until a failed one is sent by hand", async () => {
    schedule();
    owing("Fine");
    const broken = owing("Broken");
    answer = (to) => (to.startsWith("broken") ? refuse() : undefined);
    await processAllStatements();
    expect((await status()).last_run).toEqual({
      date: "2026-12-01",
      from: "2026-11-01",
      to: "2026-11-30",
      sent: 1,
      failed: 1,
      failed_customers: [{ id: broken.id, name: "Broken" }],
    });
    answer = () => undefined;
    await call("POST", `/customers/${broken.id}/statement/send`, {
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect((await status()).last_run).toMatchObject({ sent: 1, failed: 0, failed_customers: [] });
  });
});
