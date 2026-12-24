// SEPA Direct Debit through Stripe: offered for euro invoices when turned on,
// shown as processing until payment_intent.succeeded, and a revoked mandate
// asks the customer for a new one instead of being retried. Stripe is mocked.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { attemptAutoBill } from "../services/auto-bill.service";
import { listMethodsForCustomer, saveMethod } from "../services/customer-payment-method.service";
import { createInvoice, finaliseForSending, getInvoice } from "../services/invoice.service";
import { getProcessingPayment } from "../services/payment-processing.service";
import { updateSettings } from "../services/settings.service";
import {
  checkoutPaymentMethodTypes,
  checkSepaSetup,
  createCheckoutSession,
  processStripeEvent,
  saveMethodFromCheckoutSession,
  setStripeClientResolver,
  setStripeConfiguredChecker,
} from "../services/stripe.service";
import { resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";

const TEST_DB = "./data/test-sepa-direct-debit.db";
let app: Hono;
let customerId = "";

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "sepadebittestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  customerId = crypto.randomBytes(16).toString("hex");
  getDb().run("INSERT INTO customers (id, name) VALUES (?, ?)", [customerId, "Debit GmbH"]);
});

afterAll(() => {
  setStripeConfiguredChecker(null);
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

beforeEach(() => {
  setStripeConfiguredChecker(() => true);
  updateSettings({ stripe_enabled: "true", stripe_sepa_enabled: "true" });
});
afterEach(() => setStripeClientResolver(null));

function euroInvoice(amount: number, customer = customerId) {
  const inv = createInvoice({
    customer_id: customer,
    issue_date: "2026-12-01",
    currency: "EUR",
    items: [{ description: "Retainer", quantity: 1, unit_price: amount }],
  });
  finaliseForSending(inv.id);
  return getInvoice(inv.id)!;
}

const event = (type: string, object: unknown) => ({ type, data: { object } }) as any;
const payments = (invoiceId: string) =>
  getDb()
    .query("SELECT method, amount, reference FROM payments WHERE invoice_id = ?")
    .all(invoiceId);

describe("offering SEPA Direct Debit", () => {
  test("only for euro invoices, and only when it is turned on", () => {
    expect(checkoutPaymentMethodTypes("EUR")).toEqual(["card", "sepa_debit"]);
    expect(checkoutPaymentMethodTypes("usd")).toEqual(["card"]);
    updateSettings({ stripe_sepa_enabled: "false" });
    expect(checkoutPaymentMethodTypes("EUR")).toEqual(["card"]);
  });

  test("checkout offers it and puts the invoice on the PaymentIntent", async () => {
    let params: any;
    setStripeClientResolver(
      async () =>
        ({
          checkout: {
            sessions: {
              create: async (p: any) => {
                params = p;
                return { url: "https://checkout.example/s" };
              },
            },
          },
        }) as any,
    );
    await createCheckoutSession({
      invoiceId: "inv_x",
      shareToken: "tok",
      amount: 100,
      currency: "EUR",
      customerEmail: null,
      successUrl: "https://a/ok",
      cancelUrl: "https://a/no",
      save_card: true,
      customerId,
    });
    expect(params.payment_method_types).toEqual(["card", "sepa_debit"]);
    expect(params.payment_intent_data).toEqual({
      metadata: { invoice_id: "inv_x" },
      setup_future_usage: "off_session",
    });
    expect(params.customer_creation).toBe("always");
  });
});

describe("checking the owner's Stripe setup", () => {
  const account = (sepa?: string) => ({
    accounts: {
      retrieveCurrent: async () => ({ capabilities: sepa ? { sepa_debit_payments: sepa } : {} }),
    },
  });
  const hooks = (...endpoints: { status: string; enabled_events: string[] }[]) => ({
    webhookEndpoints: { list: async () => ({ data: endpoints }) },
  });

  test("passes when SEPA is active and one endpoint sends every event", async () => {
    setStripeClientResolver(
      async () =>
        ({
          ...account("active"),
          ...hooks(
            { status: "enabled", enabled_events: ["checkout.session.completed"] },
            {
              status: "enabled",
              enabled_events: [
                "checkout.session.completed",
                "checkout.session.async_payment_succeeded",
                "payment_intent.succeeded",
                "payment_intent.payment_failed",
              ],
            },
          ),
        }) as any,
    );
    expect(await checkSepaSetup()).toEqual({
      sepa_active: true,
      webhooks_checked: true,
      missing_events: [],
    });
  });

  test("names what is missing, ignoring disabled endpoints", async () => {
    setStripeClientResolver(
      async () =>
        ({
          ...account("inactive"),
          ...hooks(
            { status: "disabled", enabled_events: ["*"] },
            { status: "enabled", enabled_events: ["checkout.session.completed"] },
          ),
        }) as any,
    );
    expect(await checkSepaSetup()).toEqual({
      sepa_active: false,
      webhooks_checked: true,
      missing_events: [
        "checkout.session.async_payment_succeeded",
        "payment_intent.succeeded",
        "payment_intent.payment_failed",
      ],
    });
  });

  test("an endpoint with every event (*) covers them all", async () => {
    setStripeClientResolver(
      async () =>
        ({ ...account("active"), ...hooks({ status: "enabled", enabled_events: ["*"] }) }) as any,
    );
    expect((await checkSepaSetup()).missing_events).toEqual([]);
  });

  test("a restricted key that may read neither comes back unknown", async () => {
    const denied = async () => {
      throw Object.assign(new Error("permission"), { type: "StripePermissionError" });
    };
    setStripeClientResolver(
      async () =>
        ({ accounts: { retrieveCurrent: denied }, webhookEndpoints: { list: denied } }) as any,
    );
    expect(await checkSepaSetup()).toEqual({
      sepa_active: null,
      webhooks_checked: false,
      missing_events: [],
    });
  });

  test("the settings endpoint answers admins", async () => {
    setStripeClientResolver(
      async () =>
        ({ ...account("active"), ...hooks({ status: "enabled", enabled_events: ["*"] }) }) as any,
    );
    const row = getDb().query("SELECT id FROM users WHERE username = 'admin'").get() as {
      id: string;
    };
    const token = await signToken({ sub: row.id, username: "admin", is_admin: true });
    const res = await app.request("/api/v1/settings/stripe-sepa-check", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).data.sepa_active).toBe(true);
  });

  test("checkout falls back to cards when Stripe refuses SEPA", async () => {
    const calls: any[] = [];
    setStripeClientResolver(
      async () =>
        ({
          checkout: {
            sessions: {
              create: async (p: any) => {
                calls.push(p.payment_method_types);
                if (p.payment_method_types.includes("sepa_debit")) {
                  throw Object.assign(new Error("The payment method type sepa_debit is invalid."), {
                    type: "StripeInvalidRequestError",
                    param: "payment_method_types",
                  });
                }
                return { url: "https://checkout.example/card" };
              },
            },
          },
        }) as any,
    );
    const res = await createCheckoutSession({
      invoiceId: "inv_y",
      shareToken: "tok",
      amount: 100,
      currency: "EUR",
      customerEmail: null,
      successUrl: "https://a/ok",
      cancelUrl: "https://a/no",
    });
    expect(res.url).toBe("https://checkout.example/card");
    expect(calls).toEqual([["card", "sepa_debit"], ["card"]]);
  });
});

describe("a debit started from the invoice page", () => {
  test("is processing until payment_intent.succeeded, then paid", async () => {
    const inv = euroInvoice(300);
    await processStripeEvent(
      event("checkout.session.completed", {
        id: "cs_1",
        payment_status: "unpaid",
        payment_intent: "pi_sepa_1",
        amount_total: 30000,
        currency: "eur",
        metadata: { invoice_id: inv.id },
      }),
    );
    expect(getInvoice(inv.id)!.status).toBe("sent");
    expect(getProcessingPayment(inv.id)).toMatchObject({
      amount: 300,
      currency: "EUR",
      method_type: "sepa_debit",
    });

    // The public page shows it, and a second payment cannot start.
    const share = getInvoice(inv.id)!.share_token;
    const page = (await (await app.request(`/api/v1/public/invoices/${share}`)).json()) as any;
    expect(page.data.invoice.payment_processing).toMatchObject({ amount: 300 });
    const pay = await app.request(`/api/v1/public/invoices/${share}/pay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gateway: "stripe" }),
    });
    expect(pay.status).toBe(409);

    await processStripeEvent(
      event("payment_intent.succeeded", {
        id: "pi_sepa_1",
        amount: 30000,
        amount_received: 30000,
        currency: "eur",
        payment_method_types: ["sepa_debit"],
        metadata: { invoice_id: inv.id },
      }),
    );
    expect(getInvoice(inv.id)!.status).toBe("paid");
    expect(payments(inv.id)).toEqual([
      { method: "direct_debit", amount: 300, reference: "pi_sepa_1" },
    ]);
    expect(getProcessingPayment(inv.id)).toBeNull();

    // Stripe also sends async_payment_succeeded: no second payment.
    await processStripeEvent(
      event("checkout.session.async_payment_succeeded", {
        id: "cs_1",
        payment_status: "paid",
        payment_intent: "pi_sepa_1",
        amount_total: 30000,
        currency: "eur",
        metadata: { invoice_id: inv.id },
      }),
    );
    expect(payments(inv.id)).toHaveLength(1);
  });

  test("a failed debit leaves the invoice open to pay again", async () => {
    const inv = euroInvoice(80);
    await processStripeEvent(
      event("checkout.session.completed", {
        id: "cs_2",
        payment_status: "unpaid",
        payment_intent: "pi_sepa_2",
        amount_total: 8000,
        currency: "eur",
        metadata: { invoice_id: inv.id },
      }),
    );
    await processStripeEvent(
      event("payment_intent.payment_failed", {
        id: "pi_sepa_2",
        metadata: { invoice_id: inv.id },
        last_payment_error: { code: "insufficient_funds" },
      }),
    );
    expect(getInvoice(inv.id)!.status).toBe("sent");
    expect(getProcessingPayment(inv.id)).toBeNull();
    expect(payments(inv.id)).toHaveLength(0);
  });

  test("a mandate saved at checkout is kept as SEPA Direct Debit", async () => {
    setStripeClientResolver(
      async () =>
        ({
          paymentIntents: {
            retrieve: async () => ({
              id: "pi_m",
              payment_method: "pm_sepa_saved",
              customer: "cus_m",
            }),
          },
          paymentMethods: {
            retrieve: async () => ({
              id: "pm_sepa_saved",
              customer: "cus_m",
              type: "sepa_debit",
              sepa_debit: { country: "DE", last4: "3000" },
            }),
          },
        }) as any,
    );
    const cid = crypto.randomBytes(16).toString("hex");
    getDb().run("INSERT INTO customers (id, name) VALUES (?, ?)", [cid, "Mandate AG"]);
    await saveMethodFromCheckoutSession({
      id: "cs_m",
      payment_status: "paid",
      payment_intent: "pi_m",
      metadata: { save_card: "1", customer_id: cid, consent_text: "I authorise the debit." },
    } as any);
    expect(listMethodsForCustomer(cid)).toMatchObject([
      { method_type: "sepa_debit", brand: "DE", last4: "3000", exp_month: null, is_default: 1 },
    ]);
  });
});

describe("auto-billing a recurring invoice by direct debit", () => {
  let cid = "";
  beforeEach(() => {
    cid = crypto.randomBytes(16).toString("hex");
    getDb().run("INSERT INTO customers (id, name) VALUES (?, ?)", [cid, "Recurring SE"]);
    saveMethod({
      customerId: cid,
      gatewayCustomerId: "cus_r",
      gatewayMethodId: `pm_${cid}`,
      methodType: "sepa_debit",
      last4: "4321",
    });
  });

  function debitAccepted(id: string, calls: any[] = []) {
    setStripeClientResolver(
      async () =>
        ({
          paymentIntents: {
            create: async (p: any) => {
              calls.push(p);
              return { id, status: "processing" };
            },
          },
        }) as any,
    );
  }

  const attempts = (invoiceId: string) =>
    getDb()
      .query(
        "SELECT attempt_no, status, error_code, next_retry_at FROM auto_bill_attempts WHERE invoice_id = ?",
      )
      .all(invoiceId) as any[];

  test("a debit in flight is processing, is not charged twice, and pays on success", async () => {
    const calls: any[] = [];
    debitAccepted("pi_auto_1", calls);
    const inv = euroInvoice(120, cid);
    const result = await attemptAutoBill(inv.id);
    expect(result).toMatchObject({ status: "processing", emailedPaymentLink: false });
    expect(calls[0].payment_method_types).toEqual(["sepa_debit"]);
    expect(getInvoice(inv.id)!.status).toBe("sent");
    expect(attempts(inv.id)).toMatchObject([{ status: "processing", next_retry_at: null }]);

    const again = await attemptAutoBill(inv.id, { attemptNo: 2 });
    expect(again).toMatchObject({ status: "skipped", errorCode: "payment_processing" });
    expect(calls).toHaveLength(1);

    await processStripeEvent(
      event("payment_intent.succeeded", {
        id: "pi_auto_1",
        amount: 12000,
        amount_received: 12000,
        currency: "eur",
        metadata: { invoice_id: inv.id, auto_bill: "1" },
      }),
    );
    expect(getInvoice(inv.id)!.status).toBe("paid");
    expect(payments(inv.id)).toEqual([
      { method: "direct_debit", amount: 120, reference: "pi_auto_1" },
    ]);
    expect(attempts(inv.id)[0].status).toBe("succeeded");
  });

  test("a bounced debit is retried on the usual schedule", async () => {
    debitAccepted("pi_auto_2");
    const inv = euroInvoice(60, cid);
    await attemptAutoBill(inv.id);
    await processStripeEvent(
      event("payment_intent.payment_failed", {
        id: "pi_auto_2",
        payment_method: `pm_${cid}`,
        metadata: { invoice_id: inv.id, auto_bill: "1" },
        last_payment_error: { code: "insufficient_funds" },
      }),
    );
    const [row] = attempts(inv.id);
    expect(row).toMatchObject({ status: "soft_failed", error_code: "insufficient_funds" });
    expect(row.next_retry_at).not.toBeNull();
    expect(listMethodsForCustomer(cid)).toHaveLength(1);
    expect(getProcessingPayment(inv.id)).toBeNull();
  });

  test("a revoked mandate is forgotten and never retried", async () => {
    debitAccepted("pi_auto_3");
    const inv = euroInvoice(60, cid);
    await attemptAutoBill(inv.id);
    await processStripeEvent(
      event("payment_intent.payment_failed", {
        id: "pi_auto_3",
        payment_method: `pm_${cid}`,
        metadata: { invoice_id: inv.id, auto_bill: "1" },
        last_payment_error: { code: "debit_not_authorized" },
      }),
    );
    expect(attempts(inv.id)).toMatchObject([
      { status: "hard_failed", error_code: "debit_not_authorized", next_retry_at: null },
    ]);
    expect(listMethodsForCustomer(cid)).toHaveLength(0);
    expect(getInvoice(inv.id)!.status).toBe("sent");
  });

  test("an instant card success is not recorded twice when its event arrives", async () => {
    setStripeClientResolver(
      async () =>
        ({
          paymentIntents: { create: async () => ({ id: "pi_card_now", status: "succeeded" }) },
        }) as any,
    );
    const card = crypto.randomBytes(16).toString("hex");
    getDb().run("INSERT INTO customers (id, name) VALUES (?, ?)", [card, "Card Ltd"]);
    saveMethod({
      customerId: card,
      gatewayCustomerId: "cus_c",
      gatewayMethodId: `pm_${card}`,
      last4: "4242",
    });
    const inv = euroInvoice(40, card);
    expect((await attemptAutoBill(inv.id)).status).toBe("succeeded");
    await processStripeEvent(
      event("payment_intent.succeeded", {
        id: "pi_card_now",
        amount: 4000,
        amount_received: 4000,
        currency: "eur",
        metadata: { invoice_id: inv.id, auto_bill: "1" },
      }),
    );
    expect(payments(inv.id)).toEqual([{ method: "card", amount: 40, reference: "pi_card_now" }]);
  });
});
