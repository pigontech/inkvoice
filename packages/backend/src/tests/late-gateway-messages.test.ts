// Stripe repeats a message for days, and a business can send it again weeks
// later: the payment keeps its day, and money that somebody has entered by hand
// meanwhile is not counted twice.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { listMethodsForCustomer } from "../services/customer-payment-method.service";
import { setFallbackMailSender } from "../services/email.service";
import { createInvoice, finaliseForSending, getInvoice } from "../services/invoice.service";
import { recordPayment } from "../services/payment.service";
import { paypalGateway } from "../services/payment-gateways/paypal.gateway";
import {
  getProcessingPayment,
  markPaymentProcessing,
} from "../services/payment-processing.service";
import { updateSettings } from "../services/settings.service";
import { processStripeEvent, setStripeClientResolver, stripeDay } from "../services/stripe.service";
import { todayIso, toIsoDate } from "../utils/date";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-late-gateway-messages.db";
const NOW = Math.floor(Date.now() / 1000);
const HOUR = 3600;
const TEN_DAYS_AGO = NOW - 10 * 86400;
const TEN_DAYS_AGO_DAY = toIsoDate(new Date(TEN_DAYS_AGO * 1000));
const realFetch = globalThis.fetch;
let customer_id: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  customer_id = createCustomer({ name: "Globex Inc", email: "pay@globex.test" }).id;
});

afterEach(() => {
  setStripeClientResolver(null);
  globalThis.fetch = realFetch;
});

afterAll(() => {
  closeDatabase();
  resetEnvCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

function sentInvoice(unit_price: number, currency = "USD") {
  const { id } = createInvoice({
    customer_id,
    issue_date: "2026-11-05",
    currency,
    items: [{ description: "Work", quantity: 1, unit_price }],
  });
  finaliseForSending(id);
  return id;
}

const payments = (invoiceId: string) =>
  getDb()
    .query("SELECT amount, payment_date, reference FROM payments WHERE invoice_id = ?")
    .all(invoiceId) as { amount: number; payment_date: string; reference: string | null }[];

const notBooked = (invoiceId: string) =>
  getDb()
    .query("SELECT 1 FROM activity_log WHERE action = 'payment_unrecorded' AND resource_id = ?")
    .all(invoiceId).length;

const session = (invoice_id: string, amount: number, pi: string, payment_status = "paid") => ({
  id: `cs_${pi}`,
  metadata: { invoice_id },
  amount_total: amount * 100,
  currency: "usd",
  payment_status,
  payment_intent: pi,
});
const intent = (invoice_id: string, amount: number, id: string, metadata = {}) => ({
  id,
  metadata: { invoice_id, ...metadata },
  amount: amount * 100,
  amount_received: amount * 100,
  currency: "usd",
  payment_method_types: ["card"],
});
const send = (type: string, object: unknown, created: number | undefined = TEN_DAYS_AGO) =>
  // Paid at once, unless the object says when the customer began.
  processStripeEvent({
    type,
    created,
    data: { object: { created, ...(object as object) } },
  } as any);

describe("the day of a payment", () => {
  test("is the one on which Stripe says it happened", async () => {
    const checkout = sentInvoice(100);
    await send("checkout.session.completed", session(checkout, 100, "pi_day_1"));
    const settled = sentInvoice(100);
    await send("checkout.session.async_payment_succeeded", session(settled, 100, "pi_day_2"));
    const direct = sentInvoice(100);
    await send("payment_intent.succeeded", intent(direct, 100, "pi_day_3"));
    const autoBilled = sentInvoice(100);
    markPaymentProcessing({
      reference: "pi_day_4",
      invoice_id: autoBilled,
      gateway: "stripe",
      method_type: "sepa_debit",
      amount: 100,
      currency: "USD",
      source: "auto_bill",
    });
    await send("payment_intent.succeeded", intent(autoBilled, 100, "pi_day_4", { auto_bill: "1" }));

    for (const id of [checkout, settled, direct, autoBilled]) {
      expect(payments(id).map((p) => p.payment_date)).toEqual([TEN_DAYS_AGO_DAY]);
      expect(getInvoice(id)?.status).toBe("paid");
    }
  });

  test("is never in the future, and today when Stripe says nothing", () => {
    expect(stripeDay(NOW + 3 * 86400)).toBe(todayIso());
    expect(stripeDay(undefined)).toBe(todayIso());
  });
});

describe("a payment that was entered by hand before the message came", () => {
  test("is not booked a second time, in full or in part, and leaves a trace once", async () => {
    for (const [entered, pi] of [
      [100, "pi_hand_full"],
      [40, "pi_hand_part"],
    ] as const) {
      const id = sentInvoice(100);
      recordPayment(id, { amount: entered, payment_date: todayIso(), method: "card" });
      await send("payment_intent.succeeded", intent(id, 100, pi));
      await send("checkout.session.completed", session(id, 100, pi));
      expect(payments(id).map((p) => p.amount)).toEqual([entered]);
      expect(notBooked(id)).toBe(1);
    }
  });

  test("nor is it when somebody entered it minutes before the customer had paid", async () => {
    const id = sentInvoice(100);
    recordPayment(id, { amount: 100, payment_date: todayIso(), method: "card" });
    const inTenMinutes = NOW + 600;
    await send("checkout.session.completed", session(id, 100, "pi_right_now"), inTenMinutes);
    await send("payment_intent.succeeded", intent(id, 100, "pi_right_now"), inTenMinutes);
    expect(payments(id).map((p) => p.reference)).toEqual([null]);
    expect(notBooked(id)).toBe(1);
  });

  test("does not stop a payment that fits what is open", async () => {
    const id = sentInvoice(100);
    recordPayment(id, { amount: 40, payment_date: todayIso(), method: "check" });
    await send("payment_intent.succeeded", intent(id, 60, "pi_fits"));
    expect(getInvoice(id)?.status).toBe("paid");
    expect(notBooked(id)).toBe(0);
  });

  test("two payments of the customer are both booked: one by hand first, or both with Stripe", async () => {
    // The customer had the page open since before, and Stripe reports the payment twice.
    const types = ["checkout.session.completed", "payment_intent.succeeded"];
    for (const [i, order] of [types, types.toReversed()].entries()) {
      const byHand = sentInvoice(100);
      recordPayment(byHand, { amount: 100, payment_date: todayIso(), method: "bank_transfer" });
      const pi = `pi_after_hand_${i}`;
      for (const type of order) {
        const isSession = type === "checkout.session.completed";
        const object = isSession ? session(byHand, 100, pi) : intent(byHand, 100, pi);
        await send(
          type,
          { ...object, created: isSession ? NOW - HOUR : NOW + 2 * HOUR },
          NOW + 2 * HOUR,
        );
      }
      expect(payments(byHand).map((p) => p.reference)).toEqual([null, pi]);
      expect(notBooked(byHand)).toBe(0);
    }

    const twice = sentInvoice(100);
    await send("checkout.session.completed", session(twice, 100, "pi_twice_2"));
    await send("checkout.session.completed", session(twice, 100, "pi_twice_1"), TEN_DAYS_AGO - 60);
    expect(payments(twice)).toHaveLength(2);
  });
});

test("the start of a bank debit that has ended meanwhile does not leave it processing", async () => {
  const stands = (status: string) =>
    setStripeClientResolver(
      async () => ({ paymentIntents: { retrieve: async () => ({ status }) } }) as any,
    );
  const id = sentInvoice(100);
  await send("payment_intent.succeeded", intent(id, 100, "pi_debit_over"));
  stands("succeeded");
  await send("checkout.session.completed", session(id, 100, "pi_debit_over", "unpaid"));
  expect(getProcessingPayment(id)).toBeNull();

  const running = sentInvoice(100);
  stands("processing");
  await send("checkout.session.completed", session(running, 100, "pi_debit_runs", "unpaid"));
  expect(getProcessingPayment(running)?.amount).toBe(100);
});

test("PayPal gets its event back exactly as it sent it", async () => {
  const id = sentInvoice(88);
  const rawBody = `{ "event_type":"CHECKOUT.ORDER.APPROVED",  "resource_version": 1.0,
  "resource":{"id":"ORDER-RAW","payer":{"name":"M\\u00fcller"},"link":"https:\\/\\/paypal.test\\/o",
  "purchase_units":[{"reference_id":"${id}"}]} }`;
  let sent = "";
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/verify-webhook-signature")) sent = String(init?.body);
    const capture = { id: "CAP-RAW", amount: { value: "88.00" } };
    return Response.json({
      access_token: "pp_token",
      verification_status: "SUCCESS",
      purchase_units: [{ payments: { captures: [capture] } }],
    });
  }) as typeof fetch;
  await paypalGateway.handleWebhook({
    rawBody,
    headers: { "paypal-transmission-id": "t-1", "paypal-transmission-sig": 'a"b' },
  });
  expect(sent.endsWith(`,"webhook_event":${rawBody}}`)).toBe(true);
  expect(JSON.parse(sent)).toMatchObject({
    transmission_id: "t-1",
    transmission_sig: 'a"b',
    webhook_event: JSON.parse(rawBody),
  });
  expect(getInvoice(id)?.status).toBe("paid");
});

test("marked as paid by hand while a bank debit is on its way: not booked a second time", async () => {
  for (const [type, object, source] of [
    ["payment_intent.succeeded", intent, "checkout"],
    ["payment_intent.succeeded", intent, "auto_bill"],
    ["checkout.session.async_payment_succeeded", session, "checkout"],
  ] as const) {
    const id = sentInvoice(100);
    const reference = `pi_way_${id}`;
    markPaymentProcessing({
      reference,
      invoice_id: id,
      gateway: "stripe",
      method_type: "sepa_debit",
      amount: 100,
      currency: "USD",
      source,
    });
    recordPayment(id, { amount: 100, payment_date: todayIso(), method: "bank_transfer" });
    const debit = object(id, 100, reference);
    if (source === "auto_bill") Object.assign(debit.metadata, { auto_bill: "1" });
    // It settles after somebody has entered it.
    await send(type, { ...debit, created: TEN_DAYS_AGO }, NOW + 60);
    expect(payments(id).map((p) => p.reference)).toEqual([null]);
    expect(getProcessingPayment(id)).toBeNull();
  }
});

describe("a debit that failed", () => {
  const mails: string[] = [];
  beforeAll(() => {
    updateSettings({ company_email: "owner@example.test", notify_on_auto_bill_failure: "true" });
    setFallbackMailSender({
      isAvailable: () => true,
      send: async (mail: { to: string | string[] }) => {
        mails.push(String(mail.to));
        return { success: true };
      },
    } as any);
  });
  afterAll(() => setFallbackMailSender(null));

  const mailed = async (source: "checkout" | "auto_bill", created: number, paidByHand = false) => {
    const id = sentInvoice(100);
    const reference = `pi_failed_${id}`;
    markPaymentProcessing({
      reference,
      invoice_id: id,
      gateway: "stripe",
      method_type: "sepa_debit",
      amount: 100,
      currency: "USD",
      source,
    });
    if (source === "auto_bill") {
      getDb().run(
        "INSERT INTO auto_bill_attempts (id, invoice_id, attempt_no, status, gateway_reference) VALUES (?, ?, 1, 'processing', ?)",
        [reference, id, reference],
      );
    }
    if (paidByHand) recordPayment(id, { amount: 100, payment_date: todayIso(), method: "card" });
    mails.length = 0;
    const failed = intent(id, 100, reference, source === "auto_bill" ? { auto_bill: "1" } : {});
    for (let i = 0; i < 2; i++) await send("payment_intent.payment_failed", failed, created);
    expect(getProcessingPayment(id)).toBeNull();
    const attempt = getDb()
      .query("SELECT status, next_retry_at FROM auto_bill_attempts WHERE invoice_id = ?")
      .get(id) as { status: string; next_retry_at: string | null } | null;
    return { to: mails.map((to) => to.replace(/.*<|>.*/g, "")), attempt };
  };

  test("just now is reported to the customer and the business, once", async () => {
    expect((await mailed("checkout", NOW)).to).toEqual(["pay@globex.test", "owner@example.test"]);
  });

  test("days ago is reported to the business alone, and nothing is charged again", async () => {
    expect((await mailed("checkout", TEN_DAYS_AGO)).to).toEqual(["owner@example.test"]);
    expect(await mailed("auto_bill", TEN_DAYS_AGO)).toEqual({
      to: ["owner@example.test"],
      attempt: { status: "hard_failed", next_retry_at: null },
    });
  });

  test("on an invoice that is settled by now is reported to nobody", async () => {
    expect((await mailed("checkout", NOW, true)).to).toEqual([]);
  });
});

test("a card that was removed meanwhile does not come back", async () => {
  const id = sentInvoice(100);
  const method = { id: "pm_late", customer: "cus_late" as string | null, card: { last4: "4242" } };
  setStripeClientResolver(
    async () =>
      ({
        paymentIntents: {
          retrieve: async () => ({
            id: "pi_card",
            payment_method: "pm_late",
            customer: "cus_late",
          }),
        },
        paymentMethods: { retrieve: async () => method },
      }) as any,
  );
  const paid = session(id, 100, "pi_card");
  const metadata = { invoice_id: id, customer_id, save_card: "1" };
  await send("checkout.session.completed", { ...paid, metadata });
  const saved = listMethodsForCustomer(customer_id);
  expect(saved.map((m) => m.last4)).toEqual(["4242"]);

  getDb().run("DELETE FROM customer_payment_methods WHERE id = ?", [saved[0].id]);
  method.customer = null;
  await send("checkout.session.completed", { ...paid, metadata });
  expect(listMethodsForCustomer(customer_id)).toEqual([]);
});
