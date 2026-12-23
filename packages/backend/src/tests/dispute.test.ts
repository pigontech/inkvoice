// An invoice the customer contests. It stays owed and counts everywhere as
// before, but nothing goes out about it on its own until the mark is off.
// Stripe and the webhook's receiver are mocked.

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
import { attemptAutoBill, processAutoBillRetries } from "../services/auto-bill.service";
import { createCustomer, getCustomer } from "../services/customer.service";
import { saveMethod } from "../services/customer-payment-method.service";
import { getStats } from "../services/dashboard.service";
import { type OutgoingEmail, setFallbackMailSender } from "../services/email.service";
import {
  createCreditNote,
  createInvoice,
  finaliseForSending,
  getInvoice,
  markOverdueInvoices,
} from "../services/invoice.service";
import { applyLateFees } from "../services/late-fee.service";
import { createWebhook } from "../services/outgoing-webhooks.service";
import { recordPayment } from "../services/payment.service";
import { processAllReminders } from "../services/reminder.service";
import { getAgingReport } from "../services/report.service";
import { updateSettings } from "../services/settings.service";
import { buildStatementData } from "../services/statement.service";
import { statementScheduleStatus } from "../services/statement-schedule.service";
import { setStripeClientResolver, setStripeConfiguredChecker } from "../services/stripe.service";
import { backgroundDone } from "../utils/background";
import { todayIso } from "../utils/date";
import { resetEnvCache } from "../utils/env";
import { setAddressResolver } from "../utils/ssrf-protection";
import { listProfiles } from "../xml/profile-registry";

const TEST_DB = "./data/test-dispute.db";
const NOTE = "Hours of 12 March not agreed";
const previousSessionTtl = process.env.SESSION_TTL;
const realFetch = globalThis.fetch;
let app: Hono;
let token: string;
let customerId: string;
/** The bodies of the webhooks the receiver got. */
let hooks: string[] = [];
let mails: OutgoingEmail[] = [];
let charges = 0;
/** What Stripe answers to an automatic charge. */
let declined = false;

/** The clock, at noon UTC of a day. */
const on = (day: string) => setSystemTime(new Date(`${day}T12:00:00Z`));

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "disputetestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  process.env.SESSION_TTL = String(400 * 24 * 60 * 60);
  process.env.PUBLIC_BASE_URL = "https://bill.example";
  resetEnvCache();
  on("2026-03-20");
  initDatabase();
  runMigrations();
  await seed();
  setAddressResolver(async () => ["93.184.216.34"]);
  setStripeConfiguredChecker(() => true);
  setFallbackMailSender({
    isAvailable: async () => true,
    send: async (mail) => {
      mails.push(mail);
      return { success: true };
    },
  });
  updateSettings({
    stripe_enabled: "true",
    currency: "EUR",
    public_url: "https://bill.example",
    company_name: "Pigon",
    late_fee_enabled: "true",
    late_fee_type: "fixed",
    late_fee_value: "5",
    late_fee_grace_days: "3",
  });
  getDb().run(
    `INSERT INTO reminder_rules (id, name, days_offset, type, email_subject, email_body, is_active)
     VALUES ('two', 'Two days late', 2, 'after_due', 'Late', 'Please pay', 1),
            ('nine', 'Nine days late', 9, 'after_due', 'Very late', 'Please pay now', 1)`,
  );
  createWebhook({
    name: "Books",
    url: "https://hooks.example/events",
    events: ["invoice.paid", "invoice.overdue", "invoice.voided"],
  });
  app = createApp();
  const login = { username: "admin", password: "disputetestpass" };
  token = (await call("POST", "/auth/login", login)).data.token;
  customerId = newCustomer("Ada Ltd");
});

afterAll(() => {
  setSystemTime();
  setAddressResolver(null);
  setStripeConfiguredChecker(null);
  setFallbackMailSender(null);
  delete process.env.PUBLIC_BASE_URL;
  if (previousSessionTtl === undefined) delete process.env.SESSION_TTL;
  else process.env.SESSION_TTL = previousSessionTtl;
  resetEnvCache();
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

beforeEach(() => {
  on("2026-03-20");
  hooks = [];
  mails = [];
  charges = 0;
  declined = false;
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    hooks.push(String(init?.body));
    return new Response("ok");
  }) as typeof fetch;
  const create = async () => {
    charges++;
    if (declined) {
      throw Object.assign(new Error("Insufficient funds"), { code: "insufficient_funds" });
    }
    return { id: `pi_${crypto.randomUUID()}`, status: "succeeded" };
  };
  setStripeClientResolver(async () => ({ paymentIntents: { create } }) as any);
});

afterEach(async () => {
  await backgroundDone();
  setStripeClientResolver(null);
  globalThis.fetch = realFetch;
});

async function call(method: string, path: string, body?: unknown, as = token) {
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${as}` },
    body: JSON.stringify(body),
  });
  return { status: res.status, ...((await res.json()) as any) };
}

const newCustomer = (name: string) =>
  createCustomer({ name, email: `${name.split(" ")[0].toLowerCase()}@client.example` }).id;

/** Ten times 100, issued on 1 March and due on 18 March: overdue on the 20th. */
function sentInvoice(extra: Partial<Parameters<typeof createInvoice>[0]> = {}) {
  const invoice = createInvoice({
    customer_id: customerId,
    issue_date: "2026-03-01",
    due_date: "2026-03-18",
    currency: "EUR",
    items: [{ description: "Work", quantity: 10, unit_price: 100 }],
    ...extra,
  });
  return finaliseForSending(invoice.id)!;
}

function pay(id: string, amount: number) {
  const paid = recordPayment(id, { amount, payment_date: todayIso() });
  if (!paid.success) throw new Error(paid.error);
}

const dispute = (id: string, note?: string) =>
  call("POST", `/invoices/${id}/dispute`, note === undefined ? undefined : { note });
const settle = (id: string) => call("DELETE", `/invoices/${id}/dispute`);
const mark = (id: string) => {
  const { disputed_at, dispute_note } = getInvoice(id)!;
  return [disputed_at, dispute_note];
};
const logged = (id: string) =>
  (
    getDb()
      .query(
        `SELECT action, user_name FROM activity_log
         WHERE resource_id = ? AND action LIKE 'disput%' ORDER BY rowid`,
      )
      .all(id) as { action: string; user_name: string }[]
  ).map((row) => `${row.action} by ${row.user_name}`);

describe("the mark", () => {
  test("goes on a sent, partially paid or overdue invoice, and leaves its status", async () => {
    const later = { due_date: "2026-04-30" };
    const [sent, partly, overdue] = [
      sentInvoice(later).id,
      sentInvoice(later).id,
      sentInvoice().id,
    ];
    pay(partly, 100);
    markOverdueInvoices();
    for (const [id, status] of [
      [sent, "sent"],
      [partly, "partially_paid"],
      [overdue, "overdue"],
    ]) {
      const marked = await dispute(id, ` ${NOTE} `);
      expect(marked.status).toBe(200);
      const fields = { status, disputed_at: "2026-03-20", dispute_note: NOTE };
      expect(marked.data).toMatchObject(fields);

      // A second time it changes the note, not the day.
      on("2026-03-25");
      expect((await dispute(id, "Only the travel costs")).data).toMatchObject({
        ...fields,
        dispute_note: "Only the travel costs",
      });
      expect((await dispute(id)).data.dispute_note).toBeNull();

      expect((await settle(id)).data).toMatchObject({
        status,
        disputed_at: null,
        dispute_note: null,
      });
      expect((await settle(id)).status).toBe(400);
      expect(logged(id)).toEqual([
        "disputed by admin",
        "dispute_note_changed by admin",
        "dispute_note_changed by admin",
        "dispute_removed by admin",
      ]);
      on("2026-03-20");
    }
  });

  test("goes on nothing else", async () => {
    const draft = createInvoice({
      customer_id: customerId,
      issue_date: "2026-03-01",
      items: [{ description: "Work", quantity: 1, unit_price: 10 }],
    }).id;
    const [paid, voided, writtenOff, trashed, open] = Array.from(
      { length: 5 },
      () => sentInvoice().id,
    );
    pay(paid, 1000);
    await call("POST", `/invoices/${voided}/void`);
    await call("POST", `/invoices/${writtenOff}/write-off`, { kind: "bad_debt" });
    await call("DELETE", `/invoices/${trashed}`);
    const note = createCreditNote(open);
    if (!note.success) throw new Error(note.error);
    finaliseForSending(note.data.id);
    // Credited in full, it is still sent, with nothing left to contest.
    expect(getInvoice(open)).toMatchObject({ status: "sent", open_amount: 0 });
    for (const [id, status] of [
      [open, 400],
      [draft, 400],
      [paid, 400],
      [voided, 400],
      [writtenOff, 400],
      [note.data.id, 400],
      [trashed, 404],
      ["unknown", 404],
    ] as const) {
      expect((await dispute(id)).status).toBe(status);
    }
    expect((await dispute(sentInvoice().id, "x".repeat(501))).status).toBe(400);
  });

  test("goes when the invoice is paid in full, credited in full, voided or written off", async () => {
    const [paid, small, credited, voided, lost] = Array.from({ length: 5 }, () => sentInvoice().id);
    pay(small, 999);
    for (const id of [paid, small, credited, voided, lost]) await dispute(id, NOTE);
    pay(paid, 400);
    expect(mark(paid)).toEqual(["2026-03-20", NOTE]);
    pay(paid, 600);
    await call("POST", `/invoices/${small}/write-off`, { kind: "small_difference" });
    const note = createCreditNote(credited);
    if (!note.success) throw new Error(note.error);
    expect(mark(credited)).toEqual(["2026-03-20", NOTE]);
    finaliseForSending(note.data.id);
    await call("POST", `/invoices/${voided}/void`);
    await call("POST", `/invoices/${lost}/write-off`, { kind: "bad_debt" });
    for (const id of [paid, small, credited, voided, lost]) expect(mark(id)).toEqual([null, null]);
    await call("DELETE", `/invoices/${lost}/write-off`);
    expect(mark(lost)).toEqual([null, null]);
  });

  test("needs the permission to update", async () => {
    const as = async (name: string, actions: string[]) => {
      const login = { username: name, password: "Passw0rd!long" };
      const { data } = await call("POST", "/users", login);
      await call("PUT", `/users/${data.id}/permissions`, {
        permissions: actions.map((action) => ({ resource: "invoices", action })),
      });
      return (await call("POST", "/auth/login", login)).data.token as string;
    };
    const { id } = sentInvoice();
    const [reader, editor] = [await as("reader", ["read"]), await as("editor", ["read", "update"])];
    for (const [who, status] of [
      [reader, 403],
      [editor, 200],
    ] as const) {
      expect((await call("POST", `/invoices/${id}/dispute`, {}, who)).status).toBe(status);
      expect((await call("DELETE", `/invoices/${id}/dispute`, undefined, who)).status).toBe(status);
    }
  });

  test("is a filter of the list, its counts and the export", async () => {
    const own = newCustomer("Filtered GmbH");
    const [contested, other, lost] = Array.from(
      { length: 3 },
      () => sentInvoice({ customer_id: own }).id,
    );
    await dispute(contested, NOTE);
    await call("POST", `/invoices/${lost}/write-off`, { kind: "bad_debt" });
    const query = `customer_id=${own}`;
    const ids = async (extra: string) =>
      (await call("GET", `/invoices?${query}${extra}`)).data.items.map((i: any) => i.id).sort();
    expect(await ids("&disputed=true")).toEqual([contested]);
    expect(await ids("")).toEqual([contested, other, lost].sort());
    const counts = await call("GET", `/invoices/counts?${query}&disputed=true`);
    expect(counts.data.by_status).toMatchObject({ overdue: 1, written_off: 0 });

    const csv = async (extra: string) => {
      const headers = { Authorization: `Bearer ${token}` };
      const res = await app.request(`/api/v1/invoices/export/csv?${query}${extra}`, { headers });
      const [head, ...rows] = (await res.text()).trim().split(/\r?\n/);
      expect(head.endsWith(",Created,Disputed Since,Written Off")).toBe(true);
      return rows.map((row) => row.split(",").slice(-2).join(",")).sort();
    };
    expect(await csv("&disputed=true")).toEqual(["2026-03-20,"]);
    expect(await csv("")).toEqual([",", ",1000", "2026-03-20,"].sort());
  });
});

describe("while an invoice is in dispute", () => {
  test("no reminder goes out, and one whose day has passed is not sent late", async () => {
    const own = newCustomer("Reminded Inc");
    const { id } = sentInvoice({ customer_id: own });
    const reminded = () =>
      mails.filter((m) => m.to === "reminded@client.example").map((m) => m.subject);
    await dispute(id);
    await processAllReminders();
    expect(reminded()).toEqual([]);
    await settle(id);
    on("2026-03-21");
    await processAllReminders();
    expect(reminded()).toEqual([]);
    on("2026-03-27");
    await processAllReminders();
    expect(reminded()).toEqual(["Very late"]);
  });

  test("no late fee is charged, and the grace period starts again afterwards", async () => {
    const [contested, monthly] = [sentInvoice().id, sentInvoice().id];
    const total = (id: string) => getInvoice(id)!.total;
    const feesOn = (day: string) => {
      on(day);
      markOverdueInvoices();
      applyLateFees();
    };
    for (const id of [contested, monthly]) await dispute(id);
    // The next monthly fee may be further away than the grace period.
    getDb().run("UPDATE invoices SET late_fee_next_date = '2026-04-20' WHERE id = ?", [monthly]);
    feesOn("2026-04-10");
    expect([total(contested), total(monthly)]).toEqual([1000, 1000]);
    for (const id of [contested, monthly]) await settle(id);
    feesOn("2026-04-12");
    expect([total(contested), total(monthly)]).toEqual([1000, 1000]);
    feesOn("2026-04-13");
    expect([total(contested), total(monthly)]).toEqual([1005, 1000]);
    feesOn("2026-04-20");
    expect([total(contested), total(monthly)]).toEqual([1005, 1005]);

    // Without grace days it is the day after.
    updateSettings({ late_fee_grace_days: "0" });
    const { id } = sentInvoice();
    await dispute(id);
    feesOn("2026-04-21");
    await settle(id);
    applyLateFees();
    expect(total(id)).toBe(1000);
    feesOn("2026-04-22");
    expect(total(id)).toBe(1005);
    updateSettings({ late_fee_grace_days: "3" });
  });

  test("the card is not charged, and a retry that is due waits for the end", async () => {
    const own = newCustomer("Charged SARL");
    saveMethod({
      customerId: own,
      gatewayCustomerId: "cus_1",
      gatewayMethodId: "pm_1",
      last4: "1",
    });
    const { id } = sentInvoice({ customer_id: own });
    await dispute(id);
    expect(await attemptAutoBill(id)).toEqual({
      status: "skipped",
      errorCode: "invoice_disputed",
      emailedPaymentLink: false,
    });
    expect([charges, mails.length]).toEqual([0, 0]);
    await settle(id);

    declined = true;
    expect((await attemptAutoBill(id)).status).toBe("soft_failed");
    await dispute(id);
    declined = false;
    const attempts = () =>
      getDb()
        .query(
          "SELECT attempt_no, status, next_retry_at FROM auto_bill_attempts WHERE invoice_id = ?",
        )
        .all(id);
    const waiting = attempts();
    on("2026-04-05");
    expect(await processAutoBillRetries()).toEqual({ retried: 0, succeeded: 0 });
    expect(attempts()).toEqual(waiting);
    await settle(id);
    expect(await processAutoBillRetries()).toEqual({ retried: 1, succeeded: 1 });
    expect(getInvoice(id)!.status).toBe("paid");
  });

  test("it is no reason for a statement, but stands on one that goes out for another", async () => {
    const reached = () =>
      ["open", "overdue", "activity"].map(
        (statement_auto_filter) =>
          statementScheduleStatus({
            statement_auto_filter,
            statement_auto_frequency: "monthly",
            statement_auto_day: "1",
          }).preview.customers,
      );
    on("2026-04-02");
    const before = reached();
    const one = before.map((n) => n + 1);
    const own = newCustomer("Listed Oy");
    const { id, invoice_number } = sentInvoice({ customer_id: own });
    recordPayment(id, { amount: 100, payment_date: "2026-03-20" });
    expect(reached()).toEqual(one);
    await dispute(id, NOTE);
    expect(reached()).toEqual(before);

    const unmarked = () => {
      const { lines, closing_balance_raw } = buildStatementData(own, "2026-03-01", "2026-03-31")!;
      return { lines, closing_balance_raw };
    };
    const second = sentInvoice({ customer_id: own }).id;
    expect(reached()).toEqual(one);
    const statement = unmarked();
    expect(JSON.stringify(statement)).toContain(invoice_number);
    expect(statement.closing_balance_raw).toBe(1900);
    await settle(id);
    expect(unmarked()).toEqual(statement);
    expect(reached()).toEqual(one);
    for (const each of [id, second]) await call("DELETE", `/invoices/${each}`);
  });

  test("it is owed and counts as before", async () => {
    const own = newCustomer("Owing AB");
    const { id } = sentInvoice({ customer_id: own });
    markOverdueInvoices();
    const counted = () => [
      getStats(),
      getAgingReport(),
      getCustomer(own)!.outstanding,
      getInvoice(id)!.open_amount,
    ];
    const before = counted();
    await dispute(id, NOTE);
    expect(counted()).toEqual(before);
  });

  test("nothing that reaches the customer or a webhook says so", async () => {
    const own = newCustomer("Unaware BV");
    const { id, share_token } = sentInvoice({ customer_id: own });
    const { token: portal } = (await call("POST", `/customers/${own}/portal`)).data;
    await dispute(id, NOTE);
    markOverdueInvoices();
    const text = async (path: string) => {
      const res = await app.request(`/api/v1/public${path}`);
      expect([path, res.status]).toEqual([path, 200]);
      return res.text();
    };
    mails = [];
    expect((await call("POST", `/invoices/${id}/send`, {})).status).toBe(200);
    const link = `/invoices/${share_token}`;
    const seen = [
      await text(link),
      await text(`${link}/preview`),
      await text(`/portal/${portal}`),
      ...(await Promise.all(listProfiles().map((p) => text(`${link}/xml/${p.id}`)))),
      JSON.stringify(mails),
    ];
    pay(id, 1000);
    await call("POST", `/invoices/${id}/payments`, { amount: 1, payment_date: "2026-03-20" });
    await call("POST", `/invoices/${id}/void`);
    await backgroundDone();
    while (!hooks.some((body) => body.includes("invoice.voided"))) await Bun.sleep(1);
    for (const answer of [...seen, ...hooks]) {
      expect(answer).not.toMatch(/disput|12 March/i);
    }
  });
});
