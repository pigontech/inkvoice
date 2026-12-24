// The early-payment discount an invoice offers, where money comes in: online
// through Stripe and PayPal, from a saved card and from a bank file. What was
// agreed when the customer paid is booked when the payment is confirmed, once,
// and for no more than what is open. Both providers are mocked.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { importFile } from "../plugins/camt-import/service";
import { runPluginMigrations } from "../plugins/runner";
import { attemptAutoBill } from "../services/auto-bill.service";
import { createCustomer, enableCustomerPortal } from "../services/customer.service";
import { saveMethod } from "../services/customer-payment-method.service";
import {
  createInvoice,
  finaliseForSending,
  getInvoice,
  markSent,
  voidInvoice,
} from "../services/invoice.service";
import { recordPayment } from "../services/payment.service";
import { paypalGateway } from "../services/payment-gateways/paypal.gateway";
import { getProcessingPayment } from "../services/payment-processing.service";
import { updateSettings } from "../services/settings.service";
import { processStripeEvent, setStripeClientResolver } from "../services/stripe.service";
import { addDays } from "../utils/cash-discount";
import { todayIso } from "../utils/date";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-discount-offer-payments.db";
const TODAY = todayIso();
const UNTIL = addDays(TODAY, 10);
const PAYPAL_ENV = ["PAYPAL_CLIENT_ID", "PAYPAL_SECRET", "PAYPAL_WEBHOOK_ID"];
const realFetch = globalThis.fetch;
let app: Hono;
let customerId: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.PUBLIC_BASE_URL = "https://invoices.example.com";
  process.env.STRIPE_SECRET_KEY = "sk_test_fake";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  for (const key of PAYPAL_ENV) process.env[key] = "pp";
  resetEnvCache();
  initDatabase();
  runMigrations();
  runPluginMigrations();
  await seed();
  app = createApp();
  updateSettings({
    company_country: "",
    currency: "EUR",
    stripe_enabled: "true",
    stripe_sepa_enabled: "true",
    paypal_enabled: "true",
  });
});

beforeEach(() => {
  customerId = createCustomer({ name: "Acme" }).id;
});

afterEach(() => {
  setStripeClientResolver(null);
  globalThis.fetch = realFetch;
});

afterAll(() => {
  closeDatabase();
  for (const key of [
    ...PAYPAL_ENV,
    "PUBLIC_BASE_URL",
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
  ]) {
    delete process.env[key];
  }
  resetEnvCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

/** 1,000 with 2 % off for ten days, sent. */
function invoice(discount: object = { cash_discount_value: 2 }) {
  const { id } = createInvoice({
    customer_id: customerId,
    issue_date: TODAY,
    currency: "EUR",
    items: [{ description: "Work", quantity: 1, unit_price: 1000 }],
    cash_discount_type: "percentage",
    cash_discount_days: 10,
    ...discount,
  });
  finaliseForSending(id);
  return getInvoice(id)!;
}
const expire = (id: string) =>
  getDb().run("UPDATE invoices SET discount_offer_until = ? WHERE id = ?", [
    addDays(TODAY, -2),
    id,
  ]);
const credit = (id: string, amount: number) =>
  markSent(
    createInvoice({
      customer_id: customerId,
      type: "credit_note",
      reference_invoice_id: id,
      issue_date: TODAY,
      currency: "EUR",
      items: [{ description: "Work", quantity: 1, unit_price: -amount }],
    }).id,
  );
const payments = (id: string) =>
  getDb().query("SELECT amount, method FROM payments WHERE invoice_id = ? ORDER BY rowid").all(id);
const state = (id: string) => {
  const { status, amount_paid, cash_discount_applied, open_amount } = getInvoice(id)!;
  return { status, amount_paid, cash_discount_applied, open_amount };
};
const settled = {
  status: "paid" as const,
  amount_paid: 980,
  cash_discount_applied: 20,
  open_amount: 0,
};
const unrecorded = (id: string) =>
  getDb()
    .query("SELECT 1 FROM activity_log WHERE action = 'payment_unrecorded' AND resource_id = ?")
    .all(id).length;

const pay = (shareToken: string | null | undefined, gateway: string) =>
  app.request(`/api/v1/public/invoices/${shareToken}/pay`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ gateway, cashDiscount: 900, cash_discount: 900, amount: 1 }),
  });

/** Starts a Stripe checkout from the invoice page and returns what Stripe was told. */
async function checkout(shareToken: string | null | undefined): Promise<any> {
  let params: any;
  const create = async (p: any) => {
    params = p;
    return { url: "https://checkout.example/s" };
  };
  setStripeClientResolver(async () => ({ checkout: { sessions: { create } } }) as any);
  expect((await pay(shareToken, "stripe")).status).toBe(200);
  return params;
}
const event = (type: string, object: unknown) =>
  processStripeEvent({ type, data: { object } } as any);
/** The session Stripe sends for a checkout made with `params`. */
const session = (params: any, intent: string, status = "paid") => ({
  id: `cs_${intent}`,
  payment_status: status,
  payment_intent: intent,
  amount_total: params.line_items[0].price_data.unit_amount,
  currency: "eur",
  metadata: params.metadata,
});
const intentOf = (params: any, id: string) => ({
  id,
  amount_received: params.line_items[0].price_data.unit_amount,
  currency: "eur",
  payment_method_types: ["sepa_debit"],
  metadata: params.payment_intent_data.metadata,
});

describe("paying through Stripe while the offer runs", () => {
  test("takes the reduced amount and settles the invoice, once", async () => {
    const { id, share_token } = invoice();
    const params = await checkout(share_token);
    expect(params.line_items[0].price_data.unit_amount).toBe(98000);
    expect(params.metadata.cash_discount).toBe("20.00");
    await event("checkout.session.completed", session(params, "pi_once"));
    expect(state(id)).toEqual(settled);
    await event("checkout.session.completed", session(params, "pi_once"));
    await event("payment_intent.succeeded", intentOf(params, "pi_once"));
    expect(state(id)).toEqual(settled);
    expect(payments(id)).toHaveLength(1);
  });

  test("counts also when the confirmation comes after the last day", async () => {
    const { id, share_token } = invoice();
    const params = await checkout(share_token);
    expire(id);
    await event("checkout.session.completed", session(params, "pi_late"));
    expect(state(id)).toEqual(settled);
  });

  test("a bank debit brings the discount when it is settled, in either order", async () => {
    for (const [first, second] of [
      ["payment_intent.succeeded", "checkout.session.async_payment_succeeded"],
      ["checkout.session.async_payment_succeeded", "payment_intent.succeeded"],
    ]) {
      const { id, share_token } = invoice();
      const intent = `pi_${id}`;
      const params = await checkout(share_token);
      await event("checkout.session.completed", session(params, intent, "unpaid"));
      expect(state(id)).toMatchObject({ status: "sent", cash_discount_applied: 0 });
      expect(getProcessingPayment(id)).toMatchObject({ amount: 980 });
      expire(id);
      for (const type of [first, second]) {
        await event(
          type,
          type.startsWith("payment") ? intentOf(params, intent) : session(params, intent),
        );
      }
      expect(state(id)).toEqual(settled);
      expect(payments(id)).toEqual([{ amount: 980, method: "direct_debit" }]);
      expect(getProcessingPayment(id)).toBeNull();
    }
  });

  test("the full amount is charged after the last day and without an offer", async () => {
    const late = invoice();
    expire(late.id);
    for (const { id, share_token } of [late, invoice({ cash_discount_value: 0 })]) {
      const params = await checkout(share_token);
      expect(params.line_items[0].price_data.unit_amount).toBe(100000);
      expect(params.metadata).not.toHaveProperty("cash_discount");
      expect(params.payment_intent_data.metadata).toEqual({ invoice_id: id });
      await event("checkout.session.completed", session(params, `pi_full_${id}`));
      expect(state(id)).toMatchObject({ status: "paid", cash_discount_applied: 0 });
    }
  });

  test("what changed since the checkout never makes the discount more than what is open", async () => {
    // Paid by bank in the meantime: the second payment is the customer's credit.
    const paid = invoice();
    let params = await checkout(paid.share_token);
    recordPayment(paid.id, { amount: 1000, payment_date: TODAY, apply_cash_discount: false });
    await event("checkout.session.completed", session(params, "pi_paid"));
    expect(state(paid.id)).toMatchObject({ amount_paid: 1980, cash_discount_applied: 0 });

    // Credited by 10: 990 was open, so 980 leaves room for 10.
    const credited = invoice();
    params = await checkout(credited.share_token);
    credit(credited.id, 10);
    await event("checkout.session.completed", session(params, "pi_credited"));
    expect(state(credited.id)).toMatchObject({
      status: "paid",
      amount_paid: 980,
      cash_discount_applied: 10,
      open_amount: 0,
    });
  });

  test("a payment that can't be booked leaves its trace and no discount", async () => {
    const { id, share_token } = invoice();
    const params = await checkout(share_token);
    voidInvoice(id);
    await event("checkout.session.completed", session(params, "pi_void"));
    expect(unrecorded(id)).toBe(1);
    expect(getInvoice(id)!.cash_discount_applied).toBe(0);
  });

  test("two checkouts that were both paid take one discount", async () => {
    const { id, share_token } = invoice();
    const params = await checkout(share_token);
    await event("checkout.session.completed", session(params, "pi_a"));
    await event("checkout.session.completed", session(params, "pi_b"));
    expect(state(id)).toMatchObject({ amount_paid: 1960, cash_discount_applied: 20 });
  });
});

describe("paying through PayPal while the offer runs", () => {
  /** Answers as PayPal does; the order it was sent is what the event brings back. */
  function mockPayPal(capture: string) {
    const sent: { order?: any } = {};
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      let body: unknown = {};
      if (url.endsWith("/v1/oauth2/token")) body = { access_token: "t" };
      else if (url.endsWith("/verify-webhook-signature")) body = { verification_status: "SUCCESS" };
      else if (url.endsWith("/v2/checkout/orders")) {
        sent.order = JSON.parse(String(init?.body));
        body = { links: [{ rel: "approve", href: "https://paypal.example/approve" }] };
      } else if (url.endsWith("/capture")) {
        const { amount } = sent.order.purchase_units[0];
        body = { purchase_units: [{ payments: { captures: [{ id: capture, amount }] } }] };
      }
      return Response.json(body);
    }) as typeof fetch;
    return sent;
  }
  const approved = (order: any) =>
    paypalGateway.handleWebhook({
      rawBody: JSON.stringify({
        event_type: "CHECKOUT.ORDER.APPROVED",
        resource: { id: "ORDER", purchase_units: order.purchase_units },
      }),
      headers: {},
    });

  test("takes the reduced amount and settles the invoice, once, also when confirmed late", async () => {
    const { id, share_token } = invoice();
    const sent = mockPayPal("CAP-1");
    expect((await pay(share_token, "paypal")).status).toBe(200);
    expect(sent.order.purchase_units[0]).toMatchObject({
      reference_id: id,
      custom_id: `${share_token};discount=20.00`,
      amount: { currency_code: "EUR", value: "980.00" },
    });
    expire(id);
    expect((await approved(sent.order)).recorded).toBe(true);
    expect((await approved(sent.order)).recorded).toBe(false);
    expect(state(id)).toEqual(settled);
    expect(payments(id)).toHaveLength(1);
  });

  test("an order without an offer is what it always was", async () => {
    const { id, share_token } = invoice({ cash_discount_value: 0 });
    const sent = mockPayPal("CAP-2");
    await pay(share_token, "paypal");
    expect(sent.order.purchase_units[0]).toMatchObject({
      custom_id: share_token,
      amount: { value: "1000.00" },
    });
    await approved(sent.order);
    expect(state(id)).toMatchObject({ status: "paid", cash_discount_applied: 0 });
  });
});

describe("a saved payment method", () => {
  function charge(status: string) {
    const calls: any[] = [];
    const create = async (p: any) => {
      calls.push(p);
      return { id: `pi_auto_${calls.length}_${p.metadata.invoice_id}`, status };
    };
    setStripeClientResolver(async () => ({ paymentIntents: { create } }) as any);
    return calls;
  }
  const save = (methodType: "card" | "sepa_debit") =>
    saveMethod({
      customerId,
      gatewayCustomerId: `cus_${customerId}`,
      gatewayMethodId: `pm_${customerId}`,
      methodType,
      brand: null,
      last4: null,
      expMonth: null,
      expYear: null,
      consentText: null,
    });

  test("is charged the reduced amount while the offer runs, and the full one after it", async () => {
    save("card");
    const calls = charge("succeeded");
    const { id } = invoice();
    await attemptAutoBill(id);
    expect(calls[0].amount).toBe(98000);
    expect(state(id)).toEqual(settled);

    const late = invoice();
    expire(late.id);
    await attemptAutoBill(late.id);
    expect(calls[1].amount).toBe(100000);
    expect(calls[1].metadata).toEqual({ invoice_id: late.id, auto_bill: "1" });
    expect(state(late.id)).toMatchObject({ status: "paid", cash_discount_applied: 0 });
  });

  test("a debit that settles after the last day still brings the discount", async () => {
    save("sepa_debit");
    const calls = charge("processing");
    const { id } = invoice();
    const { reference } = (await attemptAutoBill(id)) as { reference: string };
    expect(getProcessingPayment(id)).toMatchObject({ amount: 980 });
    expire(id);
    await event("payment_intent.succeeded", {
      id: reference,
      amount_received: calls[0].amount,
      currency: "eur",
      metadata: calls[0].metadata,
    });
    expect(state(id)).toEqual(settled);
  });
});

describe("a bank file", () => {
  const file = (number: string, amount: number, day: string) => `<?xml version="1.0"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><Stmt><Ntry>
<Amt Ccy="EUR">${amount.toFixed(2)}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>
<BookgDt><Dt>${day}</Dt></BookgDt><ValDt><Dt>${day}</Dt></ValDt>
<NtryDtls><TxDtls><RmtInf><Ustrd>${number}</Ustrd></RmtInf></TxDtls></NtryDtls>
</Ntry></Stmt></BkToCstmrStmt></Document>`;
  const importOne = (number: string, amount: number, day: string) =>
    importFile(new TextEncoder().encode(file(number, amount, day))).rows[0].status;

  test("settles an invoice with the reduced amount until the last day", () => {
    const { id, invoice_number: number } = invoice();
    expect(importOne(number, 980, UNTIL)).toBe("paid");
    expect(state(id)).toEqual(settled);
    expect(importOne(number, 980, UNTIL)).toBe("duplicate");

    const partly = invoice();
    recordPayment(partly.id, { amount: 500, payment_date: TODAY });
    expect(importOne(partly.invoice_number, 480, TODAY)).toBe("paid");
    expect(state(partly.id)).toEqual(settled);
  });

  test("does not after the last day, for another amount or without an offer", () => {
    const { id, invoice_number: number } = invoice();
    expect(importOne(number, 980, addDays(UNTIL, 1))).toBe("amount_mismatch");
    expect(importOne(number, 979, TODAY)).toBe("amount_mismatch");
    expect(importOne(number, 1000, TODAY)).toBe("paid");
    expect(state(id)).toMatchObject({ status: "paid", cash_discount_applied: 0 });

    const old = invoice();
    getDb().run(
      `UPDATE invoices SET discount_offer_until = NULL, discount_offer_full = NULL,
         discount_offer_reduced = NULL WHERE id = ?`,
      [old.id],
    );
    expect(importOne(old.invoice_number, 980, TODAY)).toBe("amount_mismatch");
  });
});

describe("the customer's pages", () => {
  test("say what settles the invoice until when", async () => {
    const { share_token } = invoice();
    const portal = async () => {
      const res = await app.request(
        `/api/v1/public/portal/${enableCustomerPortal(customerId)!.token}`,
      );
      return ((await res.json()) as any).data.invoices;
    };
    const page = await app.request(`/api/v1/public/invoices/${share_token}`);
    expect(((await page.json()) as any).data.invoice.discount_offer).toEqual({
      until: UNTIL,
      full_amount: 1000,
      reduced_amount: 980,
      to_pay: 980,
      running: true,
    });
    const [listed] = await portal();
    expect(listed.early_payment).toEqual({ amount: 980, until: UNTIL });
    expect(listed).not.toHaveProperty("discount_offer_until");

    expire(listed.id);
    expect((await portal())[0].early_payment).toBeNull();
  });

  test("no request can bring a discount of its own", async () => {
    // pay() above sends one along every time.
    const { share_token } = invoice({ cash_discount_value: 0 });
    const params = await checkout(share_token);
    expect(params.line_items[0].price_data.unit_amount).toBe(100000);
    expect(params.metadata).not.toHaveProperty("cash_discount");
  });
});
