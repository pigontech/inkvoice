// What is still open on an invoice: its total less payments, early-payment
// discount and issued credit notes. Every place that asks for the money, takes
// it or adds it up goes by it, and an invoice with nothing left open is paid.
// Stripe, PayPal and the webhook's receiver are mocked.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { runPluginMigrations } from "../plugins/runner";
import { setPluginEnabled } from "../plugins/settings";
import { attemptAutoBill } from "../services/auto-bill.service";
import { createCustomer, getCustomer } from "../services/customer.service";
import { saveMethod } from "../services/customer-payment-method.service";
import { getStats } from "../services/dashboard.service";
import {
  createCreditNote,
  createInvoice,
  finaliseForSending,
  getInvoice,
  markComplete,
  markOverdueInvoices,
  markPaid,
  permanentlyDeleteInvoice,
} from "../services/invoice.service";
import { OPEN_AMOUNT, openAmount } from "../services/open-amount";
import { createWebhook } from "../services/outgoing-webhooks.service";
import { recordPayment } from "../services/payment.service";
import { getAgingReport, getCashFlowForecast } from "../services/report.service";
import { updateSettings } from "../services/settings.service";
import { buildStatementData } from "../services/statement.service";
import {
  processStripeEvent,
  setStripeClientResolver,
  setStripeConfiguredChecker,
} from "../services/stripe.service";
import type { Invoice } from "../types/invoice";
import { backgroundDone } from "../utils/background";
import { round2 } from "../utils/currency";
import { todayIso, toIsoDate } from "../utils/date";
import { resetEnvCache } from "../utils/env";
import { setAddressResolver } from "../utils/ssrf-protection";

const TEST_DB = "./data/test-open-amount.db";
const realFetch = globalThis.fetch;
let app: Hono;
let token: string;
let customerId: string;
/** The webhooks the receiver got, oldest first. */
let events: Array<{ event: string; data: { invoice_id: string } }> = [];

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "openamountpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  setAddressResolver(async () => ["93.184.216.34"]);
  setStripeConfiguredChecker(() => true);
  updateSettings({ stripe_enabled: "true", currency: "EUR", public_url: "https://bill.example" });
  runPluginMigrations();
  setPluginEnabled("camt-import", true);
  createWebhook({
    name: "Books",
    url: "https://hooks.example/events",
    events: ["invoice.paid", "invoice.overdue"],
  });
  app = createApp();
  token = (await call("POST", "/auth/login", { username: "admin", password: "openamountpass" }))
    .data.token;
  customerId = createCustomer({ name: "Ada Ltd" }).id;
  saveMethod({ customerId, gatewayCustomerId: "cus_1", gatewayMethodId: "pm_1", last4: "4242" });
});

afterAll(() => {
  setAddressResolver(null);
  setStripeConfiguredChecker(null);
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

async function call(method: string, path: string, body?: unknown) {
  const form = body instanceof FormData;
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(!form && { "Content-Type": "application/json" }),
    },
    body: form ? body : JSON.stringify(body),
  });
  return { status: res.status, ...((await res.json()) as any) };
}

const daysAgo = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return toIsoDate(d);
};

/** Ten times 100, sent, so a credit note can take a part of it. */
function sentInvoice(extra: Partial<Parameters<typeof createInvoice>[0]> = {}) {
  const invoice = createInvoice({
    customer_id: customerId,
    issue_date: "2026-12-01",
    currency: "EUR",
    items: [{ description: "Work", quantity: 10, unit_price: 100 }],
    ...extra,
  });
  return finaliseForSending(invoice.id)!;
}

/** A credit note for `quantity` of the invoice's lines, still a draft. */
function draftCredit(invoiceId: string, quantity: number) {
  const [item] = getInvoice(invoiceId)!.items;
  const note = createCreditNote(invoiceId, { items: [{ item_id: item.id, quantity }] });
  if (!note.success) throw new Error(note.error);
  return note.data.id;
}

/** Takes 600 off the invoice. */
function credit(invoiceId: string, quantity = 6) {
  const id = draftCredit(invoiceId, quantity);
  finaliseForSending(id);
  return id;
}

const pay = (invoiceId: string, amount: number) =>
  recordPayment(invoiceId, { amount, payment_date: "2026-12-05" });
const status = (id: string) => getInvoice(id)!.status;
const open = (id: string) => getInvoice(id)!.open_amount;
const amounts = (id: string) =>
  getDb().query("SELECT amount FROM payments WHERE invoice_id = ?").all(id) as { amount: number }[];

const heard = (event: string, invoiceId: string) =>
  events.filter((e) => e.event === event && e.data.invoice_id === invoiceId).length;

/** How often the invoice's end was told: by whom in the log, and to the webhook. */
async function announced(invoiceId: string) {
  await backgroundDone();
  const entries = getDb()
    .query("SELECT user_name FROM activity_log WHERE action = 'paid' AND resource_id = ?")
    .all(invoiceId) as { user_name: string }[];
  return { entries: entries.map((e) => e.user_name), webhooks: heard("invoice.paid", invoiceId) };
}

describe("what is open", () => {
  /** The same number from the function, the SQL expression and the API. */
  async function everywhere(id: string) {
    const row = getDb()
      .query(`SELECT i.*, ${OPEN_AMOUNT} AS in_sql FROM invoices i WHERE i.id = ?`)
      .get(id) as Invoice & { in_sql: number };
    const amount = openAmount(row);
    expect(row.in_sql).toBe(amount);
    expect((await call("GET", `/invoices/${id}`)).data.open_amount).toBe(amount);
    return amount;
  }

  test("is the total less payments, discount and issued credit notes", async () => {
    const { id } = sentInvoice({
      cash_discount_type: "amount",
      cash_discount_value: 50,
      cash_discount_days: 14,
    });
    expect(await everywhere(id)).toBe(1000);
    pay(id, 100.1);
    expect(await everywhere(id)).toBe(899.9);
    const note = draftCredit(id, 6);
    expect(await everywhere(id)).toBe(899.9);
    finaliseForSending(note);
    expect(await everywhere(id)).toBe(299.9);
    await call("POST", `/invoices/${note}/void`);
    expect(await everywhere(id)).toBe(899.9);
    credit(id, 5);
    // The discount comes off what is open, not off the total.
    const discounted = { amount: 349.9, payment_date: "2026-12-05", apply_cash_discount: true };
    expect((await call("POST", `/invoices/${id}/payments`, discounted)).status).toBe(201);
    expect(getInvoice(id)).toMatchObject({ cash_discount_applied: 50, status: "paid" });
    expect(await everywhere(id)).toBe(0);
  });

  test("is never below zero, also for a credit note", async () => {
    const { id } = sentInvoice();
    pay(id, 1000);
    const note = credit(id);
    expect(await everywhere(id)).toBe(0);
    expect(await everywhere(note)).toBe(0);
  });

  test("leaves out what can't be paid in a currency without decimals", async () => {
    const yen = (total: number) =>
      sentInvoice({
        currency: "JPY",
        items: [{ description: "Work", quantity: 1, unit_price: total }],
      }).id;
    for (const [total, rest] of [
      [1357.4, 0],
      [1357.5, 0],
      [1358.4, 1.4],
    ]) {
      const id = yen(total);
      pay(id, 1357);
      expect(await everywhere(id)).toBe(rest);
      expect(status(id)).toBe(rest ? "partially_paid" : "paid");
    }
  });

  test("the invoice link shows what its checkout charges", async () => {
    const invoice = sentInvoice();
    credit(invoice.id);
    const shown = await call("GET", `/public/invoices/${invoice.share_token}`);
    expect(shown.data.invoice.open_amount).toBe(400);

    let charged = 0;
    setStripeClientResolver(
      async () =>
        ({
          checkout: {
            sessions: {
              create: async (session: any) => {
                charged = session.line_items[0].price_data.unit_amount;
                return { id: "cs_1", url: "https://pay.example" };
              },
            },
          },
        }) as any,
    );
    updateSettings({ public_url: "https://bill.example" });
    process.env.PUBLIC_BASE_URL = "https://bill.example";
    resetEnvCache();
    const paid = await call("POST", `/public/invoices/${invoice.share_token}/pay`, {});
    delete process.env.PUBLIC_BASE_URL;
    resetEnvCache();
    expect(paid.status).toBe(200);
    expect(charged).toBe(40000);
  });
});

describe("a credit note of 600 and the 400 left, paid", () => {
  const checkout = (invoiceId: string, reference: string) =>
    ({
      type: "checkout.session.completed",
      data: {
        object: {
          id: `cs_${reference}`,
          payment_status: "paid",
          payment_intent: reference,
          amount_total: 40000,
          currency: "eur",
          metadata: { invoice_id: invoiceId },
        },
      },
    }) as any;

  const ways: Array<[string, string, (id: string) => Promise<unknown>]> = [
    [
      "by hand",
      "admin",
      (id) => call("POST", `/invoices/${id}/payments`, { amount: 400, payment_date: "2026-12-05" }),
    ],
    ["by Mark paid", "admin", (id) => call("POST", `/invoices/${id}/mark-paid`)],
    [
      "by Mark paid in bulk",
      "admin",
      (id) => call("POST", "/invoices/batch", { ids: [id], action: "mark-paid" }),
    ],
    ["online", "Client", (id) => processStripeEvent(checkout(id, "pi_open"))],
    [
      "by auto-bill",
      "System",
      (id) => {
        setStripeClientResolver(
          async () =>
            ({
              paymentIntents: { create: async () => ({ id: "pi_auto_open", status: "succeeded" }) },
            }) as any,
        );
        return attemptAutoBill(id);
      },
    ],
    [
      "by bank statement",
      "admin",
      (id) => {
        const statement = `<Document><BkToCstmrStmt><Stmt><Ntry>
          <Amt Ccy="EUR">400.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><ValDt><Dt>2026-12-05</Dt></ValDt>
          <NtryDtls><TxDtls><RmtInf><Ustrd>${getInvoice(id)!.invoice_number}</Ustrd></RmtInf></TxDtls></NtryDtls>
        </Ntry></Stmt></BkToCstmrStmt></Document>`;
        const form = new FormData();
        form.append("file", new File([statement], "statement.xml"));
        return call("POST", "/plugins/camt-import/import", form);
      },
    ],
  ];

  for (const [how, who, settle] of ways) {
    test(`${how}: paid and told once, and open again without the credit note`, async () => {
      const { id } = sentInvoice();
      const note = credit(id);
      expect(status(id)).toBe("sent");
      await settle(id);
      expect(status(id)).toBe("paid");
      expect(amounts(id)).toEqual([{ amount: 400 }]);
      expect(await announced(id)).toEqual({ entries: [who], webhooks: 1 });

      await call("POST", `/invoices/${note}/void`);
      expect(getInvoice(id)).toMatchObject({ status: "partially_paid", open_amount: 600 });
    });
  }

  test("a charge that lands after a credit note took the rest is not recorded", async () => {
    const { id } = sentInvoice();
    pay(id, 400);
    setStripeClientResolver(
      async () =>
        ({
          paymentIntents: {
            create: async () => {
              credit(id);
              return { id: "pi_late", status: "succeeded" };
            },
          },
        }) as any,
    );
    await attemptAutoBill(id);
    expect(amounts(id)).toEqual([{ amount: 400 }]);
  });
});

describe("the credit note comes after the payment", () => {
  test("it settles the invoice and says so once, however it is sent", async () => {
    const ways: Array<[string, (note: string) => unknown]> = [
      ["admin", (note) => call("POST", `/invoices/${note}/mark-sent`)],
      ["admin", (note) => call("POST", "/invoices/batch", { ids: [note], action: "mark-sent" })],
      ["System", (note) => finaliseForSending(note)],
    ];
    for (const [who, send] of ways) {
      const { id } = sentInvoice();
      pay(id, 400);
      expect(status(id)).toBe("partially_paid");
      // The button is there for a partially paid invoice too.
      const [item] = getInvoice(id)!.items;
      const made = await call("POST", `/invoices/${id}/credit-note`, {
        items: [{ item_id: item.id, quantity: 6 }],
      });
      expect(made.status).toBe(201);
      expect(status(id)).toBe("partially_paid");
      await send(made.data.id);
      expect(status(id)).toBe("paid");
      expect(await announced(id)).toEqual({ entries: [who], webhooks: 1 });
      expect(amounts(id)).toEqual([{ amount: 400 }]);
    }
  });

  test("a part of the rest leaves it partially paid", async () => {
    const { id } = sentInvoice();
    pay(id, 400);
    credit(id, 5);
    expect(getInvoice(id)).toMatchObject({ status: "partially_paid", open_amount: 100 });
    expect(await announced(id)).toEqual({ entries: [], webhooks: 0 });
  });

  test("trash opens the invoice again, restoring settles it, deleting for good changes nothing", async () => {
    const { id } = sentInvoice();
    pay(id, 400);
    const note = credit(id);
    await call("DELETE", `/invoices/${note}`);
    expect(getInvoice(id)).toMatchObject({ status: "partially_paid", open_amount: 600 });
    await call("POST", `/invoices/${note}/restore`);
    expect(getInvoice(id)).toMatchObject({ status: "paid", open_amount: 0 });
    expect(await announced(id)).toEqual({ entries: ["System", "admin"], webhooks: 2 });
    await call("DELETE", `/invoices/${note}`);
    expect(permanentlyDeleteInvoice(note).success).toBe(true);
    expect(getInvoice(id)).toMatchObject({ status: "partially_paid", open_amount: 600 });
  });

  test("a draft credit note does nothing on its way to the trash and back", async () => {
    const { id } = sentInvoice();
    pay(id, 400);
    const note = draftCredit(id, 6);
    await call("DELETE", `/invoices/${note}`);
    await call("POST", `/invoices/${note}/restore`);
    expect(status(id)).toBe("partially_paid");
  });

  test("an invoice in the trash is settled without a word", async () => {
    const { id } = sentInvoice();
    pay(id, 400);
    const note = draftCredit(id, 6);
    await call("DELETE", `/invoices/${id}`);
    finaliseForSending(note);
    expect(await announced(id)).toEqual({ entries: [], webhooks: 0 });
  });
});

describe("credited in full, nothing paid", () => {
  test("keeps its status, whatever happens to the credit note", async () => {
    const { id } = sentInvoice();
    const note = credit(id, 10);
    expect(getInvoice(id)).toMatchObject({ status: "sent", open_amount: 0 });
    await call("POST", `/invoices/${note}/void`);
    expect(getInvoice(id)).toMatchObject({ status: "sent", open_amount: 1000 });
    expect(await announced(id)).toEqual({ entries: [], webhooks: 0 });
  });

  test("Mark paid records no payment", async () => {
    const { id } = sentInvoice();
    const note = credit(id, 10);
    await call("POST", `/invoices/${id}/mark-paid`);
    expect(status(id)).toBe("paid");
    expect(amounts(id)).toEqual([]);
    await call("POST", `/invoices/${note}/void`);
    expect(getInvoice(id)).toMatchObject({ status: "sent", open_amount: 1000 });
  });

  test("a payment that is deleted leaves it unpaid", async () => {
    const { id } = sentInvoice();
    const paid = pay(id, 1000);
    if (!paid.success) throw new Error(paid.error);
    credit(id, 10);
    expect(status(id)).toBe("paid");
    await call("DELETE", `/invoices/${id}/payments/${paid.data.id}`);
    expect(status(id)).toBe("sent");
  });
});

/** Resolves once the webhook about the invoice arrived; those before it have by then. */
async function overdueHeard(invoiceId: string) {
  while (!heard("invoice.overdue", invoiceId)) await Bun.sleep(1);
}

describe("a payment of a completed invoice is deleted", () => {
  const completed = (extra: Parameters<typeof sentInvoice>[0], ...amounts: number[]) => {
    const { id } = sentInvoice(extra);
    const payments = amounts.map((amount) => {
      const result = pay(id, amount);
      if (!result.success) throw new Error(result.error);
      return result.data.id;
    });
    expect(markComplete(id)!.status).toBe("complete");
    return { id, payments };
  };
  const remove = (id: string, paymentId: string) =>
    call("DELETE", `/invoices/${id}/payments/${paymentId}`);

  test.each([
    ["overdue", daysAgo(1), [600, 400], 400],
    ["partially_paid", daysAgo(-5), [600, 400], 400],
    ["sent", null, [1000], 1000],
  ] as const)("it is %s again", async (status, due_date, amounts, open_amount) => {
    const { id, payments } = completed({ due_date }, ...amounts);
    expect((await remove(id, payments.at(-1)!)).status).toBe(200);
    expect(getInvoice(id)!).toMatchObject({ status, open_amount });
    // It takes payments again, as any open invoice does.
    pay(id, open_amount);
    expect(getInvoice(id)!).toMatchObject({ status: "paid", open_amount: 0 });
  });

  test("with nothing open after it, it stays complete", async () => {
    const { id, payments } = completed({}, 1000, 200);
    await remove(id, payments[1]!);
    expect(getInvoice(id)!).toMatchObject({ status: "complete", amount_paid: 1000 });
  });
});

describe("the credit note of a completed invoice goes", () => {
  /** 400 paid, 600 credited, complete. */
  const completed = (due_date: string | null, paid = 400) => {
    const { id } = sentInvoice({ due_date });
    if (paid) pay(id, paid);
    const note = credit(id, (1000 - paid) / 100);
    if (!paid) markPaid(id);
    expect(markComplete(id)!.status).toBe("complete");
    return { id, note };
  };

  test.each([
    ["voided", "overdue", daysAgo(1), 400],
    ["voided", "partially_paid", daysAgo(-5), 400],
    ["voided", "sent", null, 0],
    ["deleted", "overdue", daysAgo(1), 400],
    ["deleted", "partially_paid", null, 400],
  ] as const)("%s: it is %s again", async (how, status, due_date, paid) => {
    const { id, note } = completed(due_date, paid);
    if (how === "voided") await call("POST", `/invoices/${note}/void`);
    else await call("DELETE", `/invoices/${note}`);
    expect(getInvoice(id)!).toMatchObject({ status, open_amount: 1000 - paid });
    pay(id, 1000 - paid);
    expect(getInvoice(id)!).toMatchObject({ status: "paid", open_amount: 0 });
  });

  test("with nothing open after it, it stays complete", async () => {
    const { id } = sentInvoice();
    pay(id, 1000);
    const note = credit(id);
    markComplete(id);
    await call("POST", `/invoices/${note}/void`);
    expect(getInvoice(id)!).toMatchObject({ status: "complete", open_amount: 0 });
  });

  test("a credit note that comes back settles it, and it is paid", async () => {
    const { id, note } = completed(null);
    await call("DELETE", `/invoices/${note}`);
    await call("POST", `/invoices/${note}/restore`);
    expect(getInvoice(id)!).toMatchObject({ status: "paid", open_amount: 0 });
  });
});

describe("overdue", () => {
  const late = () => sentInvoice({ issue_date: daysAgo(40), due_date: daysAgo(10) }).id;

  test("a fully credited invoice does not become overdue, a partly credited one does", async () => {
    const full = late();
    credit(full, 10);
    const part = late();
    credit(part);
    markOverdueInvoices();
    await overdueHeard(part);
    expect([status(full), status(part)]).toEqual(["sent", "overdue"]);
    expect([heard("invoice.overdue", full), heard("invoice.overdue", part)]).toEqual([0, 1]);
  });

  test("a partial payment keeps it overdue, and the webhook does not come again", async () => {
    const id = late();
    markOverdueInvoices();
    await call("POST", `/invoices/${id}/payments`, { amount: 400, payment_date: daysAgo(1) });
    expect(getInvoice(id)).toMatchObject({ status: "overdue", open_amount: 600 });
    const next = late();
    markOverdueInvoices();
    await overdueHeard(next);
    expect(heard("invoice.overdue", id)).toBe(1);
    pay(id, 600);
    expect(status(id)).toBe("paid");
  });
});

describe("every total", () => {
  /** What the app says one customer owes, wherever it says it. */
  function outstanding(id: string, name: string) {
    const aging = getAgingReport().flatMap((bucket) =>
      bucket.invoices
        .filter((i) => i.customer_name === name)
        .map((i) => i.open_amount * (i.exchange_rate || 1)),
    );
    return {
      customer: round2(getCustomer(id)!.outstanding),
      statement: round2(buildStatementData(id, "2020-01-01", todayIso())!.aging_total_raw),
      aging: round2(aging.reduce((sum, amount) => sum + amount, 0)),
    };
  }

  const totals = () => {
    const stats = getStats();
    const forecast = getCashFlowForecast();
    return {
      outstanding: stats.total_outstanding,
      trend: stats.trends.total_outstanding.reduce((a, b) => a + b, 0),
      overdue: stats.total_overdue,
      aging: getAgingReport().reduce((sum, bucket) => sum + bucket.total, 0),
      forecast: forecast.reduce((sum, m) => sum + m.expected_invoiced + m.overdue_receivables, 0),
    };
  };

  test("agrees for a customer with more than 50 invoices in two currencies", () => {
    const before = totals();
    const name = "Many Invoices Co";
    const customer = createCustomer({ name });
    const invoice = (extra: Partial<Parameters<typeof createInvoice>[0]> = {}) =>
      sentInvoice({
        customer_id: customer.id,
        issue_date: daysAgo(40),
        due_date: daysAgo(10),
        ...extra,
      }).id;
    // The oldest ones are open, and 55 paid ones came after them.
    const partly = invoice();
    credit(partly); // 400 open
    const paidPart = invoice();
    credit(paidPart);
    pay(paidPart, 150); // 250 open
    credit(invoice(), 10); // nothing open
    const dollars = invoice({ currency: "USD", exchange_rate: 0.5 });
    credit(dollars); // 400 USD, 200 EUR open
    draftCredit(invoice(), 6); // 1,000 open: the credit note is a draft
    const discounted = invoice({
      issue_date: daysAgo(5),
      due_date: todayIso(),
      cash_discount_type: "amount",
      cash_discount_value: 50,
      cash_discount_days: 30,
    });
    recordPayment(discounted, {
      amount: 950,
      payment_date: daysAgo(1),
      apply_cash_discount: true,
    });
    for (let i = 0; i < 55; i++) {
      pay(invoice({ items: [{ description: "Work", quantity: 1, unit_price: 10 }] }), 10);
    }
    markOverdueInvoices();

    expect(outstanding(customer.id, name)).toEqual({
      customer: 1850,
      statement: 1850,
      aging: 1850,
    });
    const after = totals();
    for (const key of ["outstanding", "trend", "overdue", "aging", "forecast"] as const) {
      expect([key, round2(after[key] - before[key])]).toEqual([key, 1850]);
    }
  });

  test("the aging groups have a key next to their English name", () => {
    expect(getAgingReport().map((bucket) => [bucket.key, bucket.label])).toEqual([
      ["current", "Current (Not Yet Due)"],
      ["1-30", "1-30 Days"],
      ["31-60", "31-60 Days"],
      ["61-90", "61-90 Days"],
      ["90+", "90+ Days"],
    ]);
  });

  test("the invoice list has the open amount of each invoice", async () => {
    const customer_id = createCustomer({ name: "In The List" }).id;
    const invoice = () => sentInvoice({ customer_id }).id;
    const [whole, partly, both, full, yen] = [
      invoice(),
      invoice(),
      invoice(),
      invoice(),
      sentInvoice({ customer_id, currency: "JPY" }).id,
    ];
    pay(partly, 150);
    credit(both);
    pay(both, 150);
    const note = credit(full, 10);
    pay(yen, 999.7);
    const list = async (type: string) => {
      const res = await call("GET", `/invoices?type=${type}&customer_id=${customer_id}`);
      return Object.fromEntries(res.data.items.map((i: any) => [i.id, i.open_amount]));
    };
    expect(await list("invoice")).toEqual({
      [whole]: 1000,
      [partly]: 850,
      [both]: 250,
      [full]: 0,
      [yen]: 0,
    });
    for (const id of [whole, partly, both, full, yen]) {
      expect((await list("invoice"))[id]).toBe(open(id));
    }
    expect((await list("credit_note"))[note]).toBe(0);
    expect((await call("GET", "/invoices?search=nobody")).data.items).toEqual([]);
  });

  test("the aging export shows the open amount as the balance", async () => {
    const { id, invoice_number } = sentInvoice({ due_date: daysAgo(10) });
    credit(id);
    const res = await app.request("/api/v1/reports/aging/csv", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const line = (await res.text()).split("\n").find((l) => l.includes(invoice_number))!;
    expect(line.trim().endsWith(",1000,0,400")).toBe(true);
  });
});
