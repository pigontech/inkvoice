// What follows a payment, on every path that takes one: an invoice it settles
// gets one "paid" entry in the activity log, which feeds the bell, and one
// invoice.paid webhook. Stripe, PayPal and the webhook's receiver are mocked.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { runPluginMigrations } from "../plugins/runner";
import { setPluginEnabled } from "../plugins/settings";
import { logActivity } from "../services/activity.service";
import { attemptAutoBill } from "../services/auto-bill.service";
import { saveMethod } from "../services/customer-payment-method.service";
import { createInvoice, finaliseForSending, getInvoice } from "../services/invoice.service";
import { createWebhook } from "../services/outgoing-webhooks.service";
import { recordPayment } from "../services/payment.service";
import { paypalGateway } from "../services/payment-gateways/paypal.gateway";
import { updateSettings } from "../services/settings.service";
import {
  processStripeEvent,
  setStripeClientResolver,
  setStripeConfiguredChecker,
} from "../services/stripe.service";
import { backgroundDone } from "../utils/background";
import { resetEnvCache } from "../utils/env";
import { setAddressResolver } from "../utils/ssrf-protection";

const TEST_DB = "./data/test-payment-follow-up.db";
const PAYPAL_ENV = ["PAYPAL_CLIENT_ID", "PAYPAL_SECRET", "PAYPAL_WEBHOOK_ID"];
const realFetch = globalThis.fetch;
let app: Hono;
let token: string;
let customerId: string;

/** The invoice.paid events the receiver got, oldest first. */
let events: Array<Record<string, unknown>> = [];
/** Runs while the receiver has a request, before it answers. */
let receiving: () => Promise<void> = async () => {};

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "paymentfollowuppass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  for (const key of PAYPAL_ENV) process.env[key] = "pp_test";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  setAddressResolver(async () => ["93.184.216.34"]);
  setStripeConfiguredChecker(() => true);
  updateSettings({ stripe_enabled: "true" });
  runPluginMigrations();
  setPluginEnabled("camt-import", true);
  createWebhook({ name: "Books", url: "https://hooks.example/paid", events: ["invoice.paid"] });
  app = createApp();
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "paymentfollowuppass" }),
  });
  token = ((await res.json()) as { data: { token: string } }).data.token;
  customerId = crypto.randomBytes(16).toString("hex");
  getDb().run("INSERT INTO customers (id, name) VALUES (?, ?)", [customerId, "Ada Ltd"]);
  saveMethod({ customerId, gatewayCustomerId: "cus_1", gatewayMethodId: "pm_1", last4: "4242" });
});

afterAll(() => {
  setAddressResolver(null);
  setStripeConfiguredChecker(null);
  for (const key of PAYPAL_ENV) delete process.env[key];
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
  receiving = async () => {};
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/paid")) {
      await receiving();
      const { action: _, ...data } = JSON.parse(String(init?.body)).data;
      events.push(data);
      return new Response("ok");
    }
    const capture = { id: `CAPTURE-${url.split("/").at(-2)}`, amount: { value: "80.00" } };
    return Response.json({
      access_token: "pp_token",
      verification_status: "SUCCESS",
      purchase_units: [{ payments: { captures: [capture] } }],
    });
  }) as typeof fetch;
});

afterEach(async () => {
  await backgroundDone();
  setStripeClientResolver(null);
  globalThis.fetch = realFetch;
});

function sentInvoice(total = 80, currency = "EUR") {
  const invoice = createInvoice({
    customer_id: customerId,
    issue_date: "2026-12-01",
    currency,
    items: [{ description: "Work", quantity: 1, unit_price: total }],
  });
  return finaliseForSending(invoice.id)!;
}

function post(path: string, body?: unknown) {
  const form = body instanceof FormData;
  return app.request(`/api/v1${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(!form && { "Content-Type": "application/json" }),
    },
    body: form ? body : JSON.stringify(body),
  });
}

const payBy = (invoiceId: string, amount: number) =>
  post(`/invoices/${invoiceId}/payments`, { amount, payment_date: "2026-12-05" });

const paidEntries = (invoiceId: string) =>
  getDb()
    .query(
      "SELECT user_id, user_name, metadata FROM activity_log WHERE action = 'paid' AND resource_id = ?",
    )
    .all(invoiceId) as Array<{ user_id: string | null; user_name: string; metadata: string }>;

/** One entry by `who` and one webhook for the invoice, which is paid. */
async function expectPaidOnce(invoiceId: string, who: string) {
  await backgroundDone();
  const invoice = getInvoice(invoiceId)!;
  expect(invoice.status).toBe("paid");
  const entries = paidEntries(invoiceId);
  expect(entries.map((e) => e.user_name)).toEqual([who]);
  expect(JSON.parse(entries[0].metadata)).toEqual({ invoice_number: invoice.invoice_number });
  expect(events.filter((e) => e.invoice_id === invoiceId)).toEqual([
    {
      invoice_id: invoiceId,
      invoice_number: invoice.invoice_number,
      total: invoice.total,
      currency: invoice.currency,
      customer_name: "Ada Ltd",
    },
  ]);
}

const stripeEvent = (type: string, object: unknown) => ({ type, data: { object } }) as any;
const checkout = (invoiceId: string, reference: string, amount = 8000) =>
  stripeEvent("checkout.session.completed", {
    id: `cs_${reference}`,
    payment_status: "paid",
    payment_intent: reference,
    amount_total: amount,
    currency: "eur",
    metadata: { invoice_id: invoiceId },
  });

/** The customer's saved method answers a charge with `status`. */
function charges(id: string, status: string) {
  setStripeClientResolver(
    async () => ({ paymentIntents: { create: async () => ({ id, status }) } }) as any,
  );
}

describe("a payment that settles the invoice is announced once", () => {
  test("recorded by hand: the last part counts, not the first, nor one on top", async () => {
    const { id } = sentInvoice();
    expect((await payBy(id, 30)).status).toBe(201);
    await backgroundDone();
    expect(paidEntries(id)).toHaveLength(0);
    expect(events).toHaveLength(0);

    await payBy(id, 50);
    await expectPaidOnce(id, "admin");
    expect(paidEntries(id)[0].user_id).not.toBeNull();

    expect((await payBy(id, 5)).status).toBe(201);
    await expectPaidOnce(id, "admin");
  });

  test("marked as paid, also when nothing was left open", async () => {
    const { id } = sentInvoice();
    await post(`/invoices/${id}/mark-paid`);
    await expectPaidOnce(id, "admin");

    const free = sentInvoice(0);
    await post(`/invoices/${free.id}/mark-paid`);
    await expectPaidOnce(free.id, "admin");
  });

  test("a Stripe checkout, delivered twice and twice at the same time", async () => {
    const { id } = sentInvoice();
    await processStripeEvent(checkout(id, "pi_1"));
    await processStripeEvent(checkout(id, "pi_1"));
    await expectPaidOnce(id, "Client");

    const other = sentInvoice();
    const event = checkout(other.id, "pi_2");
    await Promise.all([processStripeEvent(event), processStripeEvent(event)]);
    await expectPaidOnce(other.id, "Client");
  });

  test("a SEPA debit from the invoice page, once it settles", async () => {
    const { id } = sentInvoice();
    const session = checkout(id, "pi_sepa");
    session.data.object.payment_status = "unpaid";
    await processStripeEvent(session);
    await backgroundDone();
    expect(paidEntries(id)).toHaveLength(0);

    const settled = stripeEvent("payment_intent.succeeded", {
      id: "pi_sepa",
      amount: 8000,
      currency: "eur",
      metadata: { invoice_id: id },
    });
    await Promise.all([processStripeEvent(settled), processStripeEvent(settled)]);
    await processStripeEvent(checkout(id, "pi_sepa"));
    await expectPaidOnce(id, "Client");
  });

  test("PayPal, delivered twice", async () => {
    const { id } = sentInvoice();
    const request = {
      rawBody: JSON.stringify({
        event_type: "CHECKOUT.ORDER.APPROVED",
        resource: { id: "ORDER-1", purchase_units: [{ reference_id: id }] },
      }),
      headers: {},
    };
    await Promise.all([paypalGateway.handleWebhook(request), paypalGateway.handleWebhook(request)]);
    await expectPaidOnce(id, "Client");
  });

  test("auto-bill, at once and when a debit settles", async () => {
    const { id } = sentInvoice();
    charges("pi_auto", "succeeded");
    await attemptAutoBill(id);
    await expectPaidOnce(id, "System");

    const debit = sentInvoice();
    charges("pi_auto_debit", "processing");
    await attemptAutoBill(debit.id);
    await backgroundDone();
    expect(paidEntries(debit.id)).toHaveLength(0);
    const settled = stripeEvent("payment_intent.succeeded", {
      id: "pi_auto_debit",
      amount: 8000,
      currency: "eur",
      metadata: { invoice_id: debit.id, auto_bill: "1" },
    });
    await Promise.all([processStripeEvent(settled), processStripeEvent(settled)]);
    await expectPaidOnce(debit.id, "System");
  });

  test("in bulk: answered at once, then one webhook after the other", async () => {
    const ids = [sentInvoice().id, sentInvoice().id, sentInvoice().id];
    let open = 0;
    let most = 0;
    receiving = async () => {
      most = Math.max(most, ++open);
      await Bun.sleep(5);
      open--;
    };
    const res = await post("/invoices/batch", { ids: [...ids, "missing"], action: "mark-paid" });
    expect(((await res.json()) as any).data).toMatchObject({ succeeded: 3, failed: 1 });
    expect(events).toHaveLength(0);
    for (const id of ids) await expectPaidOnce(id, "admin");
    expect(events.map((e) => e.invoice_id)).toEqual(ids);
    expect(most).toBe(1);
  });

  test("a bank statement, and not again for the same file", async () => {
    const invoice = sentInvoice();
    const statement = `<Document><BkToCstmrStmt><Stmt><Ntry>
      <Amt Ccy="EUR">80.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><ValDt><Dt>2026-12-05</Dt></ValDt>
      <NtryDtls><TxDtls><RmtInf><Ustrd>${invoice.invoice_number}</Ustrd></RmtInf></TxDtls></NtryDtls>
    </Ntry></Stmt></BkToCstmrStmt></Document>`;
    for (const paid of [1, 0]) {
      const form = new FormData();
      form.append("file", new File([statement], "statement.xml"));
      const res = await post("/plugins/camt-import/import", form);
      expect(((await res.json()) as any).data.paid).toBe(paid);
    }
    await expectPaidOnce(invoice.id, "admin");
  });
});

test("recording alone stays silent, as imports and demo data need", async () => {
  const { id } = sentInvoice();
  const recorded = recordPayment(id, { amount: 80, payment_date: "2026-12-05" });
  expect(recorded).toMatchObject({ success: true, settled: true });
  await backgroundDone();
  expect(paidEntries(id)).toHaveLength(0);
  expect(events).toHaveLength(0);
});

test("the log answers for several actions, so other entries don't push a payment out", async () => {
  const { id } = sentInvoice();
  await payBy(id, 80);
  for (let i = 0; i < 40; i++) {
    logActivity({ action: "statement_sent", resource_type: "customer", resource_id: customerId });
  }
  const actions = async (query: string) => {
    const res = await app.request(`/api/v1/activity?page=1&limit=30${query}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    return ((await res.json()) as any).data.items.map((i: { action: string }) => i.action);
  };
  getDb().run(
    "UPDATE activity_log SET created_at = datetime('now', '-1 minute') WHERE action = 'paid'",
  );
  expect(await actions("")).not.toContain("paid");
  expect(new Set(await actions("&action=paid,viewed"))).toEqual(new Set(["paid"]));
  expect(new Set(await actions("&action=paid"))).toEqual(new Set(["paid"]));
});

test("a payment is only deleted on its own invoice", async () => {
  const [mine, other] = [sentInvoice().id, sentInvoice().id];
  const pay = (id: string) => recordPayment(id, { amount: 30, payment_date: "2026-10-02" });
  const paid = pay(mine);
  pay(other);
  if (!paid.success) throw new Error(paid.error);
  const remove = (invoiceId: string) =>
    app.request(`/api/v1/invoices/${invoiceId}/payments/${paid.data.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
  const amounts = () => [mine, other].map((id) => getInvoice(id)!.amount_paid);

  const res = await remove(other);
  expect(res.status).toBe(404);
  expect(await res.json()).toMatchObject({ error: "Payment not found" });
  expect(amounts()).toEqual([30, 30]);

  expect((await remove(mine)).status).toBe(200);
  expect(amounts()).toEqual([0, 30]);
});
