// Writing off what is open on an invoice. A small difference settles it, a bad
// debt is still owed: money that arrives later is recorded, the share link and
// its checkout stay, and the customer is never told. Stripe and the webhook's
// receiver are mocked.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { runPluginMigrations } from "../plugins/runner";
import { setPluginEnabled } from "../plugins/settings";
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
import { updateSettings } from "../services/settings.service";
import { buildStatementData } from "../services/statement.service";
import { statementScheduleStatus } from "../services/statement-schedule.service";
import {
  processStripeEvent,
  setStripeClientResolver,
  setStripeConfiguredChecker,
} from "../services/stripe.service";
import { backgroundDone } from "../utils/background";
import { todayIso, toIsoDate } from "../utils/date";
import { resetEnvCache } from "../utils/env";
import { setAddressResolver } from "../utils/ssrf-protection";
import { listProfiles } from "../xml/profile-registry";

const TEST_DB = "./data/test-write-off.db";
const NOTE = "Insolvenz, Aktenzeichen 77";
const realFetch = globalThis.fetch;
let app: Hono;
let token: string;
let customerId: string;
/** The webhooks the receiver got, oldest first. */
let events: Array<{ event: string; data: { invoice_id: string } }> = [];
let mails: OutgoingEmail[] = [];

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "writeofftestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  process.env.PUBLIC_BASE_URL = "https://bill.example";
  resetEnvCache();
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
    payment_confirmation_enabled: "true",
  });
  runPluginMigrations();
  setPluginEnabled("camt-import", true);
  createWebhook({
    name: "Books",
    url: "https://hooks.example/events",
    events: ["invoice.paid", "invoice.overdue"],
  });
  app = createApp();
  const login = { username: "admin", password: "writeofftestpass" };
  token = (await call("POST", "/auth/login", login)).data.token;
  customerId = createCustomer({ name: "Ada Ltd", email: "ada@client.example" }).id;
  saveMethod({ customerId, gatewayCustomerId: "cus_1", gatewayMethodId: "pm_1", last4: "4242" });
});

afterAll(() => {
  setAddressResolver(null);
  setStripeConfiguredChecker(null);
  setFallbackMailSender(null);
  delete process.env.PUBLIC_BASE_URL;
  resetEnvCache();
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

beforeEach(() => {
  events = [];
  mails = [];
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    events.push(JSON.parse(String(init?.body)));
    return new Response("ok");
  }) as typeof fetch;
});

afterEach(async () => {
  await backgroundDone();
  setStripeClientResolver(null);
  globalThis.fetch = realFetch;
});

async function call(method: string, path: string, body?: unknown, as = token) {
  const form = body instanceof FormData;
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${as}`,
      ...(!form && { "Content-Type": "application/json" }),
    },
    body: form ? body : JSON.stringify(body),
  });
  return { status: res.status, ...((await res.json()) as any) };
}

const daysAgo = (n: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return toIsoDate(d);
};

type Extra = Partial<Parameters<typeof createInvoice>[0]>;

/** Ten times 100, sent 20 days ago, due in ten days. */
function sentInvoice(extra: Extra = {}) {
  const invoice = createInvoice({
    customer_id: customerId,
    issue_date: daysAgo(20),
    due_date: daysAgo(-10),
    currency: "EUR",
    items: [{ description: "Work", quantity: 10, unit_price: 100 }],
    ...extra,
  });
  return finaliseForSending(invoice.id)!;
}

/** The same, due ten days ago and announced as overdue. */
function overdueInvoice(extra: Extra = {}) {
  const { id } = sentInvoice({ due_date: daysAgo(10), ...extra });
  markOverdueInvoices();
  return getInvoice(id)!;
}

function draftCredit(invoiceId: string, quantity: number) {
  const [item] = getInvoice(invoiceId)!.items;
  const note = createCreditNote(invoiceId, { items: [{ item_id: item.id, quantity }] });
  if (!note.success) throw new Error(note.error);
  return note.data.id;
}

function credit(invoiceId: string, quantity: number) {
  const id = draftCredit(invoiceId, quantity);
  finaliseForSending(id);
  return id;
}

function pay(invoiceId: string, amount: number, extra = {}) {
  const paid = recordPayment(invoiceId, { amount, payment_date: daysAgo(5), ...extra });
  if (!paid.success) throw new Error(paid.error);
  return paid.data.id;
}

const writeOff = (id: string, kind: "small_difference" | "bad_debt", extra = {}) =>
  call("POST", `/invoices/${id}/write-off`, { kind, ...extra });
const undo = (id: string) => call("DELETE", `/invoices/${id}/write-off`);

/** Status, what is open and what is written off. */
function state(id: string): unknown[] {
  const { status, open_amount, write_off } = getInvoice(id)!;
  return [status, open_amount, write_off && [write_off.kind, write_off.amount]];
}

const heard = (event: string, invoiceId: string) =>
  events.filter((e) => e.event === event && e.data.invoice_id === invoiceId).length;

const logged = (invoiceId: string, action: string) =>
  (
    getDb()
      .query(
        "SELECT metadata FROM activity_log WHERE action = ? AND resource_id = ? ORDER BY rowid",
      )
      .all(action, invoiceId) as { metadata: string }[]
  ).map((row) => JSON.parse(row.metadata));

describe("a small difference", () => {
  const cases: Array<[string, () => string, string]> = [
    ["partially paid", () => sentInvoice().id, "partially_paid"],
    ["overdue", () => overdueInvoice().id, "overdue"],
  ];
  for (const [name, make, before] of cases) {
    test(`settles a ${name} invoice, and undo opens it again`, async () => {
      const id = make();
      pay(id, 999.5);
      expect(state(id)).toEqual([before, 0.5, null]);

      const done = await writeOff(id, "small_difference", { note: " Bank fee " });
      expect(done.status).toBe(200);
      const write_off = {
        kind: "small_difference",
        date: todayIso(),
        amount: 0.5,
        note: "Bank fee",
      };
      expect(done.data).toMatchObject({ status: "paid", open_amount: 0, write_off });
      expect((await call("GET", `/invoices/${id}`)).data.write_off).toEqual(write_off);
      await backgroundDone();
      expect(logged(id, "written_off")).toMatchObject([{ kind: "small_difference", amount: 0.5 }]);
      expect(logged(id, "paid")).toHaveLength(1);
      expect(heard("invoice.paid", id)).toBe(1);
      // Nothing arrived, so the customer hears nothing.
      expect(mails).toEqual([]);

      const undone = await undo(id);
      expect(undone.data).toMatchObject({ status: before, open_amount: 0.5, write_off: null });
      expect(logged(id, "write_off_undone")).toMatchObject([
        { kind: "small_difference", amount: 0.5 },
      ]);
    });
  }

  test("needs a payment first", async () => {
    const { id } = sentInvoice();
    const refused = await writeOff(id, "small_difference");
    expect(refused.status).toBe(400);
    expect(refused.error).toContain("credit note");
    credit(id, 9);
    expect((await writeOff(id, "small_difference")).status).toBe(400);
    expect(state(id)).toEqual(["sent", 100, null]);
  });

  test("shrinks when a part arrives after all, and goes when all of it does", async () => {
    const { id } = sentInvoice();
    pay(id, 990);
    await writeOff(id, "small_difference");
    pay(id, 4);
    expect(state(id)).toEqual(["paid", 0, ["small_difference", 6]]);
    pay(id, 6);
    expect(state(id)).toEqual(["paid", 0, null]);
    await backgroundDone();
    expect(logged(id, "paid")).toHaveLength(1);
  });

  test("goes with a payment that is deleted", async () => {
    const { id } = sentInvoice();
    const first = pay(id, 600);
    const second = pay(id, 399);
    await writeOff(id, "small_difference");
    await call("DELETE", `/invoices/${id}/payments/${second}`);
    expect(state(id)).toEqual(["partially_paid", 400, null]);
    await call("DELETE", `/invoices/${id}/payments/${first}`);
    expect(state(id)).toEqual(["sent", 1000, null]);
  });

  test("next to a credit note and an early-payment discount", async () => {
    const { id } = sentInvoice();
    const note = credit(id, 6);
    pay(id, 399);
    await writeOff(id, "small_difference");
    expect(state(id)).toEqual(["paid", 0, ["small_difference", 1]]);
    // 601 is open without the credit note, which is no small difference.
    await call("POST", `/invoices/${note}/void`);
    expect(state(id)).toEqual(["partially_paid", 601, null]);

    const discounted = sentInvoice({
      cash_discount_type: "amount",
      cash_discount_value: 20,
      cash_discount_days: 30,
    }).id;
    const [item] = getInvoice(discounted)!.items;
    pay(discounted, 980, { apply_cash_discount: true });
    // A late fee, say, puts 3 on top of what was settled.
    getDb().run("UPDATE invoices SET total = 1003, status = 'partially_paid' WHERE id = ?", [
      discounted,
    ]);
    expect(item.quantity).toBe(10);
    await writeOff(discounted, "small_difference");
    expect(state(discounted)).toEqual(["paid", 0, ["small_difference", 3]]);
  });

  test("in yen and in a second currency", async () => {
    const yen = sentInvoice({
      currency: "JPY",
      items: [{ description: "Work", quantity: 1, unit_price: 1357.4 }],
    }).id;
    pay(yen, 1350);
    await writeOff(yen, "small_difference");
    expect(state(yen)).toEqual(["paid", 0, ["small_difference", 7.4]]);
    // What is left can't be paid in yen, so nothing is.
    pay(yen, 7);
    expect(state(yen)).toEqual(["paid", 0, null]);

    const dollars = sentInvoice({ currency: "USD", exchange_rate: 0.5 }).id;
    pay(dollars, 999);
    const done = await writeOff(dollars, "small_difference");
    expect(done.data.write_off.amount).toBe(1);
    expect(logged(dollars, "written_off")).toMatchObject([{ amount: 1, currency: "USD" }]);
  });

  test("a complete invoice keeps it, a voided one loses it", async () => {
    const [complete, voided] = [sentInvoice().id, sentInvoice().id];
    for (const id of [complete, voided]) {
      pay(id, 999);
      await writeOff(id, "small_difference");
    }
    await call("POST", `/invoices/${complete}/mark-complete`);
    expect((await undo(complete)).status).toBe(400);
    expect(state(complete)).toEqual(["complete", 0, ["small_difference", 1]]);
    await call("POST", `/invoices/${voided}/void`);
    expect(getInvoice(voided)).toMatchObject({ status: "voided", write_off: null });
    expect((await undo(voided)).status).toBe(400);
  });
});

describe("a bad debt", () => {
  const cases: Array<[string, () => string, string, number]> = [
    ["sent", () => sentInvoice().id, "sent", 1000],
    [
      "partially paid",
      () => {
        const { id } = sentInvoice();
        pay(id, 400);
        return id;
      },
      "partially_paid",
      600,
    ],
    ["overdue", () => overdueInvoice().id, "overdue", 1000],
  ];
  for (const [name, make, before, rest] of cases) {
    test(`a ${name} invoice stays owed, and undo brings its status back`, async () => {
      const id = make();
      expect(state(id)).toEqual([before, rest, null]);
      const done = await writeOff(id, "bad_debt", { date: daysAgo(2), note: NOTE });
      expect(done.data).toMatchObject({
        status: "written_off",
        open_amount: rest,
        write_off: { kind: "bad_debt", date: daysAgo(2), amount: rest, note: NOTE },
      });
      await backgroundDone();
      expect(logged(id, "written_off")).toMatchObject([{ kind: "bad_debt", amount: rest }]);
      expect(logged(id, "paid")).toEqual([]);
      expect(heard("invoice.paid", id)).toBe(0);
      expect((await undo(id)).data).toMatchObject({ status: before, write_off: null });
      expect(state(id)).toEqual([before, rest, null]);
    });
  }

  test("is announced as overdue once, also after undo", async () => {
    const { id } = overdueInvoice();
    await writeOff(id, "bad_debt");
    markOverdueInvoices();
    await undo(id);
    markOverdueInvoices();
    // The webhook of a later one arrives after any that was sent for this one.
    const next = overdueInvoice().id;
    while (!heard("invoice.overdue", next)) await Bun.sleep(1);
    expect(heard("invoice.overdue", id)).toBe(1);
  });

  test("a later payment lowers it, the last one settles the invoice", async () => {
    const { id } = sentInvoice();
    pay(id, 100);
    await writeOff(id, "bad_debt");
    const late = (amount: number) =>
      call("POST", `/invoices/${id}/payments`, { amount, payment_date: todayIso() });
    expect((await late(300)).status).toBe(201);
    expect(state(id)).toEqual(["written_off", 600, ["bad_debt", 600]]);
    await backgroundDone();
    // This is money the customer sent, so they get their confirmation.
    expect(mails).toHaveLength(1);
    expect(heard("invoice.paid", id)).toBe(0);

    const last = await late(600);
    expect(state(id)).toEqual(["paid", 0, null]);
    await backgroundDone();
    expect(logged(id, "paid")).toHaveLength(1);
    expect(heard("invoice.paid", id)).toBe(1);

    await call("DELETE", `/invoices/${id}/payments/${last.data.id}`);
    expect(state(id)).toEqual(["partially_paid", 600, null]);
  });

  test("a payment deleted while it is written off raises it", async () => {
    const { id } = sentInvoice();
    const paid = pay(id, 100);
    await writeOff(id, "bad_debt");
    await call("DELETE", `/invoices/${id}/payments/${paid}`);
    expect(state(id)).toEqual(["written_off", 1000, ["bad_debt", 1000]]);
  });

  test("with the early-payment discount the rest is settled", async () => {
    const { id } = sentInvoice({
      cash_discount_type: "amount",
      cash_discount_value: 20,
      cash_discount_days: 30,
    });
    await writeOff(id, "bad_debt");
    pay(id, 980, { apply_cash_discount: true });
    expect(state(id)).toEqual(["paid", 0, null]);
  });

  test("a credit note issued or voided later changes the amount", async () => {
    const { id } = sentInvoice();
    pay(id, 100);
    const note = draftCredit(id, 3);
    await writeOff(id, "bad_debt");
    expect(state(id)).toEqual(["written_off", 900, ["bad_debt", 900]]);
    finaliseForSending(note);
    expect(state(id)).toEqual(["written_off", 600, ["bad_debt", 600]]);
    await call("POST", `/invoices/${note}/void`);
    expect(state(id)).toEqual(["written_off", 900, ["bad_debt", 900]]);
  });

  test("a credit note over the rest settles it, unless nothing was ever paid", async () => {
    const [paidPart, unpaid] = [sentInvoice().id, overdueInvoice().id];
    pay(paidPart, 100);
    const notes = [draftCredit(paidPart, 9), draftCredit(unpaid, 10)];
    for (const id of [paidPart, unpaid]) await writeOff(id, "bad_debt");
    for (const note of notes) finaliseForSending(note);
    expect(state(paidPart)).toEqual(["paid", 0, null]);
    // As without a write-off: credited in full is not paid.
    expect(state(unpaid)).toEqual(["overdue", 0, null]);
  });

  test("the customer pays online after all", async () => {
    const invoice = sentInvoice();
    const { id } = invoice;
    await writeOff(id, "bad_debt");
    let charged = 0;
    const create = async (session: any) => {
      charged = session.line_items[0].price_data.unit_amount;
      return { id: "cs_1", url: "https://pay.example" };
    };
    setStripeClientResolver(async () => ({ checkout: { sessions: { create } } }) as any);
    const link = `/public/invoices/${invoice.share_token}`;
    expect((await call("POST", `${link}/pay`, {})).status).toBe(200);
    expect(charged).toBe(100000);

    const completed = (reference: string, cents: number) =>
      processStripeEvent({
        type: "checkout.session.completed",
        data: {
          object: {
            id: `cs_${reference}`,
            payment_status: "paid",
            payment_intent: reference,
            amount_total: cents,
            currency: "eur",
            metadata: { invoice_id: id },
          },
        },
      } as any);
    await completed("pi_part", 25000);
    expect(state(id)).toEqual(["written_off", 750, ["bad_debt", 750]]);
    await completed("pi_rest", 75000);
    expect(state(id)).toEqual(["paid", 0, null]);
  });

  test("the customer pays by bank transfer after all", async () => {
    const { id, invoice_number } = sentInvoice();
    await writeOff(id, "bad_debt");
    const statement = `<Document><BkToCstmrStmt><Stmt><Ntry>
      <Amt Ccy="EUR">1000.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><ValDt><Dt>${todayIso()}</Dt></ValDt>
      <NtryDtls><TxDtls><RmtInf><Ustrd>${invoice_number}</Ustrd></RmtInf></TxDtls></NtryDtls>
    </Ntry></Stmt></BkToCstmrStmt></Document>`;
    const form = new FormData();
    form.append("file", new File([statement], "statement.xml"));
    const imported = await call("POST", "/plugins/camt-import/import", form);
    expect(imported.data.rows).toMatchObject([{ status: "paid", invoice_number }]);
    expect(state(id)).toEqual(["paid", 0, null]);
  });

  test("a credit note, voiding and marking as paid need an undo first, a payment does not", async () => {
    const { id } = sentInvoice();
    await writeOff(id, "bad_debt");
    for (const action of ["credit-note", "void", "mark-paid"]) {
      const refused = await call("POST", `/invoices/${id}/${action}`, {});
      expect([action, refused.status]).toEqual([action, 400]);
      expect(refused.error).toContain("Undo the write-off first");
    }
    for (const action of ["void", "mark-paid"]) {
      const { data } = await call("POST", "/invoices/batch", { ids: [id], action });
      expect(data).toMatchObject({ succeeded: 0, failed: 1 });
      expect(data.errors[0].reason).toContain("Undo the write-off first");
    }
    expect(state(id)).toEqual(["written_off", 1000, ["bad_debt", 1000]]);
    pay(id, 1000);
    expect(state(id)).toEqual(["paid", 0, null]);
  });

  test("is out of what is outstanding, no longer chased and not charged", async () => {
    const own = createCustomer({ name: "Unchased", email: "unchased@client.example" }).id;
    saveMethod({
      customerId: own,
      gatewayCustomerId: "cus_2",
      gatewayMethodId: "pm_2",
      last4: "4242",
    });
    const { id } = overdueInvoice({ customer_id: own });
    getDb().run(
      `INSERT INTO reminder_rules (id, name, days_offset, type, email_subject, email_body, is_active)
       VALUES ('ten-days', 'Ten days late', 10, 'after_due', 'Late', 'Please pay', 1)`,
    );
    getDb().run(
      `INSERT INTO auto_bill_attempts (id, invoice_id, attempt_no, status, next_retry_at)
       VALUES ('try-1', ?, 1, 'soft_failed', '2026-01-01T00:00:00.000Z')`,
      [id],
    );
    updateSettings({
      late_fee_enabled: "true",
      late_fee_type: "fixed",
      late_fee_value: "5",
      late_fee_grace_days: "1",
    });
    let charges = 0;
    const create = async () => {
      charges++;
      return { id: "pi_never", status: "succeeded" };
    };
    setStripeClientResolver(async () => ({ paymentIntents: { create } }) as any);
    const owed = () => getCustomer(own)!.outstanding;
    expect(owed()).toBe(1000);

    await writeOff(id, "bad_debt");
    expect(owed()).toBe(0);
    mails = [];
    applyLateFees();
    await processAllReminders();
    await processAutoBillRetries();
    expect(await attemptAutoBill(id)).toMatchObject({
      status: "skipped",
      errorCode: "invoice_status_written_off",
    });
    expect(getInvoice(id)!.total).toBe(1000);
    expect(mails.filter((m) => m.to === "unchased@client.example")).toEqual([]);
    expect(charges).toBe(0);

    await undo(id);
    expect(owed()).toBe(1000);
    await processAllReminders();
    expect(mails.filter((m) => m.to === "unchased@client.example")).toHaveLength(1);
    updateSettings({ late_fee_enabled: "false" });
    getDb().run("UPDATE reminder_rules SET is_active = 0 WHERE id = 'ten-days'");
  });

  test("has its own filter and count in the list", async () => {
    const own = createCustomer({ name: "Listed" }).id;
    const { id } = sentInvoice({ customer_id: own });
    sentInvoice({ customer_id: own });
    await writeOff(id, "bad_debt", { note: NOTE });
    const listed = await call("GET", `/invoices?customer_id=${own}&status=written_off`);
    expect(listed.data.items).toMatchObject([
      { id, status: "written_off", write_off: { kind: "bad_debt", amount: 1000, note: NOTE } },
    ]);
    expect(listed.data.items[0]).not.toHaveProperty("written_off_amount");
    const counts = await call("GET", `/invoices/counts?customer_id=${own}`);
    expect(counts.data.by_status).toMatchObject({ sent: 1, written_off: 1 });
  });
});

describe("reports and exports", () => {
  test("a bad debt leaves what is awaited and stays in the books", async () => {
    const day = daysAgo(20);
    const { id, invoice_number } = sentInvoice();
    const raw = async (path: string) => {
      const headers = { Authorization: `Bearer ${token}` };
      const res = await app.request(`/api/v1/reports/${path}`, { headers });
      expect([path, res.status]).toEqual([path, 200]);
      return res.text();
    };
    const awaited = async () => {
      const buckets = JSON.parse(await raw("aging")).data as { invoices: { id: string }[] }[];
      const forecast = JSON.parse(await raw("cash-flow-forecast")).data as {
        expected_invoiced: number;
      }[];
      return {
        aging: buckets.some((b) => b.invoices.some((i) => i.id === id)),
        forecast: forecast.reduce((sum, m) => sum + m.expected_invoiced, 0),
        outstanding: getStats().total_outstanding,
      };
    };
    const range = `date_from=${day}&date_to=${day}`;
    const books = async () => [
      await raw(`accounting-export/csv?dataset=invoices&${range}`),
      // Without the header row, which has the time of the export.
      (await raw(`accounting-export/datev?consultant_number=1001&client_number=1&${range}`))
        .split("\r\n")
        .slice(1),
      JSON.parse(await raw(`tax-summary?${range}`)).data,
      JSON.parse(await raw(`currency-breakdown?${range}`)).data,
    ];
    const [open, inBooks] = [await awaited(), await books()];
    expect(open.aging).toBe(true);
    expect(String(inBooks[0])).toContain(invoice_number);
    expect(String(inBooks[1])).toContain(invoice_number);

    await writeOff(id, "bad_debt", { date: daysAgo(3), note: NOTE });
    expect(await awaited()).toEqual({
      aging: false,
      forecast: open.forecast - 1000,
      outstanding: open.outstanding - 1000,
    });
    expect(await books()).toEqual(inBooks);
    const csv = await raw(`written-off/csv?date_from=${daysAgo(3)}&date_to=${daysAgo(3)}`);
    expect(csv.split(/\r?\n/).filter((line) => line.includes(invoice_number))).toEqual([
      `${daysAgo(3)},${invoice_number},Ada Ltd,Bad debt,EUR,1000,0`,
    ]);

    await undo(id);
    expect(await awaited()).toEqual(open);
    expect(await books()).toEqual(inBooks);
  });
});

describe("what can be written off", () => {
  test("only a sent, partially paid or overdue invoice with something open", async () => {
    const draft = createInvoice({
      customer_id: customerId,
      issue_date: daysAgo(3),
      items: [{ description: "Work", quantity: 1, unit_price: 10 }],
    }).id;
    const paid = sentInvoice().id;
    pay(paid, 1000);
    const voided = sentInvoice().id;
    await call("POST", `/invoices/${voided}/void`);
    const credited = sentInvoice().id;
    const note = credit(credited, 10);
    const trashed = sentInvoice().id;
    await call("DELETE", `/invoices/${trashed}`);
    const already = sentInvoice().id;
    await writeOff(already, "bad_debt");
    for (const [id, status] of [
      [draft, 400],
      [paid, 400],
      [voided, 400],
      [credited, 400],
      [note, 400],
      [already, 400],
      [trashed, 409],
      ["unknown", 404],
    ] as const) {
      expect((await writeOff(id, "bad_debt")).status).toBe(status);
    }
    expect((await undo(sentInvoice().id)).status).toBe(400);
  });

  test("from the invoice date up to today, with a note of 500 characters", async () => {
    const { id, issue_date } = sentInvoice();
    for (const input of [
      { kind: "bad_debt", date: daysAgo(-2) },
      { kind: "bad_debt", date: daysAgo(21) },
      { kind: "bad_debt", date: "2026-02-31" },
      { kind: "bad_debt", note: "x".repeat(501) },
      { kind: "gift" },
      {},
    ]) {
      expect((await call("POST", `/invoices/${id}/write-off`, input)).status).toBe(400);
    }
    // An amount in the body does nothing: the server works it out.
    const done = await writeOff(id, "bad_debt", {
      date: issue_date,
      amount: 1,
      note: "x".repeat(500),
    });
    expect(done.data.write_off).toMatchObject({ date: issue_date, amount: 1000 });
  });

  test("several at once, as a bad debt", async () => {
    const [first, second, paid] = [sentInvoice().id, overdueInvoice().id, sentInvoice().id];
    pay(paid, 1000);
    const ids = [first, second, paid];
    const { data } = await call("POST", "/invoices/batch", { ids, action: "write-off" });
    expect(data).toMatchObject({ succeeded: 2, failed: 1, errors: [{ id: paid }] });
    expect(data.errors[0].reason).toContain("can be written off");
    expect([first, second].map((id) => getInvoice(id)!.status)).toEqual([
      "written_off",
      "written_off",
    ]);
  });

  test("needs the permission to void, one by one and at once", async () => {
    const as = async (name: string, actions: string[]) => {
      const { data } = await call("POST", "/users", { username: name, password: "Passw0rd!long" });
      await call("PUT", `/users/${data.id}/permissions`, {
        permissions: actions.map((action) => ({ resource: "invoices", action })),
      });
      const login = await call("POST", "/auth/login", {
        username: name,
        password: "Passw0rd!long",
      });
      return login.data.token as string;
    };
    const { id } = sentInvoice();
    const editor = await as("editor", ["read", "update"]);
    const body = { kind: "bad_debt" };
    expect((await call("POST", `/invoices/${id}/write-off`, body, editor)).status).toBe(403);
    expect((await call("DELETE", `/invoices/${id}/write-off`, undefined, editor)).status).toBe(403);
    const batch = { ids: [id], action: "write-off" };
    expect((await call("POST", "/invoices/batch", batch, editor)).status).toBe(403);
    const voider = await as("voider", ["read", "update", "void"]);
    expect((await call("POST", `/invoices/${id}/write-off`, body, voider)).status).toBe(200);
    expect((await call("DELETE", `/invoices/${id}/write-off`, undefined, voider)).status).toBe(200);
    expect((await call("POST", "/invoices/batch", batch, voider)).data.succeeded).toBe(1);
  });
});

describe("what the customer sees", () => {
  /** Everything that reaches a customer about an invoice, as text. */
  async function toCustomer(id: string) {
    const { share_token, customer_id } = getInvoice(id)!;
    const text = async (path: string) => {
      const res = await app.request(`/api/v1/public${path}`);
      expect([path, res.status]).toEqual([path, 200]);
      return res.text();
    };
    const portal = (await call("POST", `/customers/${customer_id}/portal`)).data.token;
    mails = [];
    expect((await call("POST", `/invoices/${id}/send`, {})).status).toBe(200);
    const statement = buildStatementData(customer_id, daysAgo(30), daysAgo(-1));
    return {
      invoice: await text(`/invoices/${share_token}`),
      page: await text(`/invoices/${share_token}/preview`),
      portal: await text(`/portal/${portal}`),
      ...Object.fromEntries(
        await Promise.all(
          listProfiles().map(async (p) => [
            p.id,
            await text(`/invoices/${share_token}/xml/${p.id}`),
          ]),
        ),
      ),
      mail: JSON.stringify(mails),
      statement: JSON.stringify(statement),
    } as Record<string, string>;
  }
  const FORBIDDEN = /written|write.?off|bad.?debt|small.?difference|abgeschrieben|Insolvenz/i;

  const statuses: Array<[string, Extra, number]> = [
    ["overdue", { due_date: daysAgo(10) }, 0],
    ["partially_paid", {}, 400],
    ["sent", {}, 0],
  ];
  for (const [shown, extra, paid] of statuses) {
    test(`a bad debt looks ${shown.replace("_", " ")}, as before`, async () => {
      // The template prints the status and the watermark carries it.
      const html =
        "<html><head></head><body>{{status}} {{#watermark}}{{status}}{{/watermark}} {{formatted_balance_due}}</body></html>";
      const template = await call("POST", "/templates", { name: `T ${shown}`, html_content: html });
      const own = createCustomer({ name: `Sees ${shown}`, email: "sees@client.example" }).id;
      updateSettings({ watermark_enabled: "true", watermark_image: "data:image/png;base64,AA==" });
      const { id } = sentInvoice({ customer_id: own, template_id: template.data.id, ...extra });
      if (paid) pay(id, paid);
      markOverdueInvoices();
      const before = await toCustomer(id);
      expect(JSON.parse(before.invoice).data.invoice.status).toBe(shown);

      await writeOff(id, "bad_debt", { note: NOTE });
      expect(getInvoice(id)!.status).toBe("written_off");
      const after = await toCustomer(id);
      for (const [where, text] of Object.entries(after)) {
        expect([where, FORBIDDEN.exec(text)?.[0]]).toEqual([where, undefined]);
      }
      expect(JSON.parse(after.portal).data.invoices).toEqual(
        JSON.parse(before.portal).data.invoices,
      );
      expect(after.page).toBe(before.page);
      expect(after.page).toContain(`${shown} ${shown}`);
      const strip = (answer: string) => {
        const { updated_at, first_viewed_at, last_viewed_at, ...rest } =
          JSON.parse(answer).data.invoice;
        return rest;
      };
      expect(strip(after.invoice)).toEqual(strip(before.invoice));
      expect(JSON.parse(after.statement)).toEqual(JSON.parse(before.statement));
      updateSettings({ watermark_enabled: "false" });
    });
  }

  test("a small difference: paid, nothing due, and one line on the statement", async () => {
    const own = createCustomer({ name: "Settled", email: "settled@client.example" }).id;
    const { id } = sentInvoice({ customer_id: own });
    pay(id, 999.5);
    await writeOff(id, "small_difference", { note: NOTE });
    const { statement, ...seen } = await toCustomer(id);
    for (const [where, text] of Object.entries(seen)) {
      expect([where, FORBIDDEN.exec(text)?.[0]]).toEqual([where, undefined]);
    }
    expect(JSON.parse(seen.invoice).data.invoice).toMatchObject({ status: "paid", open_amount: 0 });
    expect(JSON.parse(seen.portal).data.invoices).toMatchObject([
      { status: "paid", open_amount: 0 },
    ]);
    expect(statement).not.toContain(NOTE);
  });
});

describe("statements", () => {
  const LABELS = {
    en: "Balance adjustment",
    tr: "Bakiye düzeltmesi",
    de: "Ausgleich Restbetrag",
    es: "Ajuste de saldo",
    fr: "Ajustement du solde",
  };

  test("a small difference closes the balance on its date, in the customer's language", async () => {
    for (const [language, label] of Object.entries(LABELS)) {
      const own = createCustomer({ name: `Statement ${language}`, language }).id;
      const { id } = sentInvoice({ customer_id: own, currency: "USD", exchange_rate: 2 });
      pay(id, 990);
      await writeOff(id, "small_difference", { date: daysAgo(3) });
      const now = buildStatementData(own, daysAgo(30), todayIso())!;
      const last = now.lines.at(-1);
      expect(last?.raw_date).toBe(daysAgo(3));
      // With its own amount, as the invoice is in another currency.
      expect(last?.description).toStartWith(`${label} (`);
      expect([now.closing_balance_raw, now.aging_total_raw]).toEqual([0, 0]);
      expect(now.aging.map((b) => b.raw)).toEqual([0, 0, 0, 0, 0]);
      // The day before it was still open, and afterwards it is in the opening balance.
      expect(buildStatementData(own, daysAgo(30), daysAgo(4))!.closing_balance_raw).toBe(20);
      const later = buildStatementData(own, daysAgo(2), todayIso())!;
      expect([later.opening_balance_raw, later.has_lines]).toEqual([0, false]);
    }
  });

  test("neither kind is a reason to send one, and a bad debt stays on one that goes out", async () => {
    const customers = (filter: string) =>
      statementScheduleStatus({
        statement_auto_filter: filter,
        statement_auto_frequency: "monthly",
        statement_auto_day: "1",
      }).preview.customers;
    const filters = ["open", "overdue", "activity"];
    const counted = () => filters.map(customers);
    const { from, to } = statementScheduleStatus({ statement_auto_frequency: "monthly" }).preview;
    const before = counted();

    const own = createCustomer({ name: "Reasons", email: "reasons@client.example" }).id;
    const issued = { customer_id: own, issue_date: from, due_date: to };
    const bad = sentInvoice(issued).id;
    const small = sentInvoice(issued).id;
    recordPayment(small, { amount: 999, payment_date: from });
    expect(counted()).toEqual(before.map((n) => n + 1));
    await writeOff(bad, "bad_debt", { date: to });
    await writeOff(small, "small_difference", { date: to });
    // The small one was issued and paid in the period, which is activity.
    expect(counted()).toEqual([before[0], before[1], before[2] + 1]);

    const third = sentInvoice(issued).id;
    expect(counted()).toEqual(before.map((n) => n + 1));
    expect(buildStatementData(own, from, to)!.closing_balance_raw).toBe(2000);
    pay(third, 1000);
    getDb().run("UPDATE invoices SET deleted_at = '2026-12-01' WHERE id IN (?, ?)", [small, third]);
    expect(counted()).toEqual(before);
  });
});
