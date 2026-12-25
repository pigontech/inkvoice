// The card fee that a business passes on to customers who pay by card: where it
// is allowed, how much it is, what Stripe is asked to charge and what is booked.
// Stripe is a stand-in that knows the fee as its preview API does.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { cardFeeOn, cardFeeRefund, isCardFeeOn } from "../services/card-fee.service";
import { createCustomer } from "../services/customer.service";
import { getStats } from "../services/dashboard.service";
import { paymentConfirmationEmail } from "../services/email-templates";
import { createExpense } from "../services/expense.service";
import {
  createInvoice,
  deleteInvoice,
  finaliseForSending,
  getInvoice,
  restoreInvoice,
  settleInvoice,
  voidInvoice,
} from "../services/invoice.service";
import { deletePayment, recordPayment } from "../services/payment.service";
import { getProfitAndLoss, getTaxSummary } from "../services/report.service";
import { getAllSettings, updateSettings } from "../services/settings.service";
import {
  processStripeEvent,
  setStripeClientResolver,
  setStripeConfiguredChecker,
  setStripePublishableKeyResolver,
} from "../services/stripe.service";
import { cardFeeLimit, cardFeeRules } from "../utils/card-fee-places";
import { addDays } from "../utils/cash-discount";
import { round2 } from "../utils/currency";
import { todayIso } from "../utils/date";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-card-fee.db";
const TODAY = todayIso();
let app: Hono;
let auth: Record<string, string>;
let stripe: ReturnType<typeof fakeStripe>;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "cardfeetestpass";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  setStripeConfiguredChecker(() => true);
  const login = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "cardfeetestpass" }),
  });
  auth = {
    Authorization: `Bearer ${((await login.json()) as any).data.token}`,
    "Content-Type": "application/json",
  };
});

afterAll(() => {
  setStripeConfiguredChecker(null);
  setStripeClientResolver(null);
  setStripePublishableKeyResolver(null);
  closeDatabase();
  delete process.env.RATE_LIMIT_ENABLED;
  resetEnvCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

const business = (settings: Record<string, string>) =>
  updateSettings({
    company_name: "Acme",
    company_country: "US",
    company_state: "NY",
    company_bank_details: "",
    currency: "USD",
    stripe_enabled: "true",
    stripe_sepa_enabled: "false",
    paypal_enabled: "false",
    payment_confirmation_enabled: "false",
    payment_email_body: "",
    card_fee_enabled: "true",
    card_fee_percent: "2.9",
    card_fee_confirmed_country: settings.company_country ?? "US",
    ...settings,
  });

beforeEach(() => {
  stripe = fakeStripe();
  setStripeClientResolver(async () => stripe.client as any);
  setStripePublishableKeyResolver(() => "pk_test_fake");
  business({});
});

/** Stripe with the cards pm_credit and pm_debit, pm_declined, and pm_3ds that asks the bank. */
function fakeStripe() {
  const intents = new Map<string, any>();
  const calls: { call: string; params: any; options: any }[] = [];
  const state = {
    intents,
    calls,
    /** The most Stripe allows, in percent. */
    maximum: 3,
    /** Thrown by the next call of this name. */
    fail: null as { call: string; type: string } | null,
    /** Runs while Stripe charges the card. */
    whileCharging: null as (() => Promise<void> | void) | null,
    client: {
      webhookEndpoints: { list: async () => ({ data: [] }) },
      paymentIntents: {
        create: async (params: any, options: any) =>
          answer("create", params, options, () => {
            const id = `pi_${intents.size + 1}_${Math.random().toString(36).slice(2, 10)}`;
            const credit = params.payment_method !== "pm_debit";
            const intent = {
              id,
              object: "payment_intent",
              status: "requires_confirmation",
              amount: params.amount,
              amount_received: 0,
              currency: params.currency,
              metadata: { ...params.metadata },
              client_secret: `${id}_secret`,
              payment_method_types: ["card"],
              card: params.payment_method,
              payment_method: { card: { funding: credit ? "credit" : "debit" } },
              amount_details: params.amount_details && {
                surcharge: {
                  status: credit ? "available" : "unavailable",
                  maximum_amount: credit ? Math.floor((params.amount * state.maximum) / 100) : 0,
                },
              },
            };
            intents.set(id, intent);
            return intent;
          }),
        update: async (id: string, params: any, options: any) =>
          answer("update", params, options, () => {
            const intent = intents.get(id);
            const { metadata, ...rest } = params;
            Object.assign(intent, rest, { metadata: { ...intent.metadata, ...metadata } });
            return intent;
          }),
        retrieve: async (id: string) =>
          answer("retrieve", {}, undefined, () => {
            if (!intents.has(id))
              throw Object.assign(new Error("none"), { type: "StripeInvalidRequestError" });
            return { ...intents.get(id) };
          }),
        confirm: async (id: string, params: any, options: any) =>
          answer("confirm", params, options, async () => {
            await state.whileCharging?.();
            const intent = intents.get(id);
            if (intent.card === "pm_declined") {
              intent.status = "requires_payment_method";
              throw Object.assign(new Error("declined"), { type: "StripeCardError" });
            }
            if (intent.card === "pm_3ds") intent.status = "requires_action";
            else Object.assign(intent, { status: "succeeded", amount_received: intent.amount });
            return { ...intent };
          }),
      },
    },
  };
  function answer(call: string, params: any, options: any, make: () => any) {
    calls.push({ call, params, options });
    if (state.fail?.call === call) {
      const { type } = state.fail;
      state.fail = null;
      throw Object.assign(new Error(`${call} refused`), { type });
    }
    return make();
  }
  return state;
}

const customer = (place: object = { country: "US", state: "NY" }) =>
  createCustomer({ name: "Globex", email: "pay@globex.example", ...place }).id;

function invoice(
  options: {
    total?: number;
    currency?: string;
    customerId?: string;
    issueDate?: string;
    rate?: number;
  } = {},
) {
  const { id } = createInvoice({
    customer_id: options.customerId ?? customer(),
    issue_date: options.issueDate ?? TODAY,
    currency: options.currency ?? "USD",
    exchange_rate: options.rate,
    items: [{ description: "Work", quantity: 1, unit_price: options.total ?? 1000 }],
  });
  finaliseForSending(id);
  return getInvoice(id)!;
}

const payments = (id: string) =>
  getDb()
    .query(
      "SELECT amount, surcharge_amount, surcharge_cards, method, reference FROM payments WHERE invoice_id = ? ORDER BY rowid",
    )
    .all(id) as any[];

async function call(method: string, path: string, body?: object, headers = {}) {
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, ...((await res.json()) as any) };
}
type Invoice = ReturnType<typeof invoice>;
const page = async (inv: Invoice) =>
  (await call("GET", `/public/invoices/${inv.share_token}`)).data;
const prepare = (inv: Invoice, card = "pm_credit") =>
  call("POST", `/public/invoices/${inv.share_token}/card/prepare`, { payment_method: card });
const confirm = (inv: Invoice, intent: string) =>
  call("POST", `/public/invoices/${inv.share_token}/card/confirm`, { payment_intent: intent });
const finish = (inv: Invoice, intent: string) =>
  call("POST", `/public/invoices/${inv.share_token}/card/finish`, { payment_intent: intent });
/** Stripe's event about a PaymentIntent, without the fee in a field of its own, as older versions send it. */
const succeeded = (intentId: string) => {
  const { amount_details: _fee, ...intent } = stripe.intents.get(intentId);
  return processStripeEvent({
    type: "payment_intent.succeeded",
    data: { object: { ...intent, status: "succeeded", amount_received: intent.amount } },
  } as any);
};

describe("where a card fee is allowed", () => {
  test("by country and state, as a code or a name", () => {
    expect(cardFeeLimit({ country: "US", state: "NY" })).toBe(3);
    expect(cardFeeLimit({ country: "us", state: " new york " })).toBe(3);
    expect(cardFeeLimit({ country: "US", state: "Colorado" })).toBe(2);
    expect(cardFeeLimit({ country: "US", state: "OK" })).toBe(2);
    expect(cardFeeLimit({ country: "CA", state: "Ontario" })).toBe(2.4);
    expect(cardFeeLimit({ country: "NZ" })).toBe(4);
  });

  test("not where the law forbids it or is not clear", () => {
    for (const state of [
      ...["CA", "CT", "FL", "MA", "ME", "PR", "TX", "GU", "VI", "AS", "MP"],
      ...["texas", "Puerto Rico", "U.S. Virgin Islands", "California"],
    ]) {
      expect(cardFeeLimit({ country: "US", state })).toBe("state");
    }
    for (const state of ["QC", "Quebec", "Québec", "QUÉBEC"]) {
      expect(cardFeeLimit({ country: "CA", state })).toBe("state");
    }
  });

  test("not in any other country, and not when a state is missing or unknown", () => {
    for (const country of ["DE", "GB", "AU", "TR", "CH", "", null, undefined]) {
      expect(cardFeeLimit({ country, state: "NY" })).toBe("country");
    }
    for (const state of ["", null, undefined, "Ontario", "NY / NJ", "somewhere"]) {
      expect(cardFeeLimit({ country: "US", state })).toBe("state_missing");
    }
  });

  test("the business's place and the customer's both count, and the stricter one wins", () => {
    const ny = { country: "US", state: "NY" };
    const on = { country: "CA", state: "ON" };
    const nz = { country: "NZ" };
    expect(cardFeeRules(ny, ny)).toEqual({ limit: 3, cards: "credit", colorado: false });
    expect(cardFeeRules(ny, on)).toEqual({ limit: 2.4, cards: "credit", colorado: false });
    expect(cardFeeRules(ny, { country: "US", state: "CO" })).toEqual({
      limit: 2,
      cards: "credit",
      colorado: true,
    });
    expect(cardFeeRules({ country: "US", state: "Colorado" }, ny)?.colorado).toBe(true);
    expect(cardFeeRules(nz, nz)).toEqual({ limit: 4, cards: "all", colorado: false });
    expect(cardFeeRules(nz, ny)).toEqual({ limit: 3, cards: "credit", colorado: false });
    expect(cardFeeRules(ny, { country: "US", state: "TX" })).toBeNull();
    expect(cardFeeRules({ country: "US", state: "TX" }, ny)).toBeNull();
    expect(cardFeeRules(ny, { country: "DE" })).toBeNull();
    expect(cardFeeRules(ny, {})).toBeNull();
  });
});

describe("how much it is", () => {
  test("rounded down to what the currency can be paid in", () => {
    expect(cardFeeOn(100000, 2.9, "USD")).toBe(2900);
    expect(cardFeeOn(3333, 2.9, "USD")).toBe(96);
    expect(cardFeeOn(12345, 2.4, "JPY")).toBe(296);
    expect(cardFeeOn(1234500, 3, "ISK")).toBe(37000);
    expect(cardFeeOn(100550, 3, "KWD")).toBe(3010);
    expect(cardFeeOn(10, 3, "USD")).toBe(0);
  });
});

describe("the invoice page", () => {
  test("says the percent, the fee and the total before any click", async () => {
    expect((await page(invoice())).card_fee).toEqual({
      percent: 2.9,
      cards: "credit",
      colorado: false,
      amount: 1000,
      fee: 29,
      total: 1029,
      stripe_amount: 100000,
      publishable_key: "pk_test_fake",
    });
  });

  test("a lower limit where the customer is counts, with the sentence of Colorado", async () => {
    const data = await page(
      invoice({ customerId: customer({ country: "US", state: "Colorado" }) }),
    );
    expect(data.card_fee).toMatchObject({ percent: 2, fee: 20, total: 1020, colorado: true });
  });

  test("no fee for customers elsewhere or without a state, nor for one who paid", async () => {
    for (const place of [
      { country: "US", state: "TX" },
      { country: "CA", state: "Québec" },
      { country: "US" },
      { country: "DE" },
      {},
    ]) {
      expect((await page(invoice({ customerId: customer(place) }))).card_fee).toBeNull();
    }
    const paid = invoice();
    recordPayment(paid.id, { amount: 1000, payment_date: TODAY });
    expect((await page(paid)).card_fee).toBeNull();
  });

  test("no fee while it is off, not confirmed for the country, or nobody says who charges it", async () => {
    const inv = invoice();
    for (const settings of [
      { card_fee_enabled: "false" },
      { stripe_enabled: "false" },
      { card_fee_confirmed_country: "CA" },
      { company_state: "Texas" },
      { company_name: "" },
      { card_fee_percent: "" },
    ] as Record<string, string>[]) {
      business(settings);
      expect((await page(inv)).card_fee).toBeNull();
    }
    business({});
    setStripePublishableKeyResolver(null);
    expect((await page(inv)).card_fee).toBeNull();
  });

  test("no fee on an invoice that also offers a bank debit", async () => {
    business({ stripe_sepa_enabled: "true" });
    expect((await page(invoice({ currency: "EUR" }))).card_fee).toBeNull();
    expect((await page(invoice())).card_fee).not.toBeNull();
  });

  test("New Zealand: every card, and only next to a way to pay without the fee", async () => {
    business({ company_country: "NZ", company_state: "", currency: "NZD", card_fee_percent: "4" });
    const inv = invoice({ currency: "NZD", customerId: customer({ country: "NZ" }) });
    expect((await page(inv)).card_fee).toBeNull();
    updateSettings({ company_bank_details: "ANZ 01-0123-0123456-00" });
    expect((await page(inv)).card_fee).toMatchObject({ cards: "all", percent: 4, fee: 40 });
  });
});

describe("the security header", () => {
  const csp = async (path: string) =>
    (await app.request(path)).headers.get("content-security-policy");

  test("lets Stripe's card form onto the invoice page only, and only while the fee is on", async () => {
    const strict = await csp("/health");
    expect(strict).toBe(
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self';",
    );
    expect(await csp("/public/invoice/abc")).toBe(
      "default-src 'self'; script-src 'self' https://js.stripe.com https://*.js.stripe.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; connect-src 'self' https://api.stripe.com; frame-src 'self' https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com;",
    );
    for (const path of [
      ...["/", "/settings/payments", "/public/quote/abc", "/portal/abc", "/payment/success"],
      "/api/v1/public/invoices/abc",
    ]) {
      expect(await csp(path)).toBe(strict);
    }
    business({ card_fee_enabled: "false" });
    expect(await csp("/public/invoice/abc")).toBe(strict);
  });
});

describe("paying", () => {
  test("a credit card: the total is charged, the invoice gets its own amount", async () => {
    const inv = invoice();
    const { data } = await prepare(inv);
    expect(data).toEqual({
      payment_intent: expect.stringMatching(/^pi_/),
      amount: 1000,
      fee: 29,
      total: 1029,
      percent: 2.9,
      cards: "credit",
      colorado: false,
    });
    expect(payments(inv.id)).toEqual([]);

    const [create, update] = stripe.calls;
    expect(create.params).toMatchObject({
      amount: 100000,
      currency: "usd",
      payment_method: "pm_credit",
      amount_details: { surcharge: { enforce_validation: "enabled" } },
      receipt_email: "pay@globex.example",
    });
    expect(update.params).toEqual({
      amount: 102900,
      amount_details: { surcharge: { enforce_validation: "enabled", amount: 2900 } },
      metadata: { card_fee: "29", card_fee_cards: "credit" },
    });
    for (const { options } of [create, update]) {
      expect(options).toEqual({ apiVersion: "2026-03-25.preview" });
    }

    expect((await confirm(inv, data.payment_intent)).data).toEqual({ status: "succeeded" });
    expect(payments(inv.id)).toEqual([
      {
        amount: 1000,
        surcharge_amount: 29,
        surcharge_cards: "credit",
        method: "card",
        reference: data.payment_intent,
      },
    ]);
    expect(getInvoice(inv.id)).toMatchObject({ status: "paid", amount_paid: 1000, open_amount: 0 });
    expect((await page(inv)).invoice.card_fees_paid).toEqual([
      { amount: 1000, fee: 29, total: 1029, cards: "credit" },
    ]);
  });

  test("a debit card has no fee", async () => {
    const inv = invoice();
    const { data } = await prepare(inv, "pm_debit");
    expect(data).toMatchObject({ amount: 1000, fee: 0, total: 1000 });
    await confirm(inv, data.payment_intent);
    expect(stripe.calls.map((c) => c.call)).not.toContain("update");
    expect(payments(inv.id)).toMatchObject([
      { amount: 1000, surcharge_amount: 0, surcharge_cards: null },
    ]);
    expect((await page(inv)).invoice.card_fees_paid).toEqual([]);
  });

  test("a debit card of a customer in the US has none from New Zealand either, whatever Stripe says", async () => {
    business({
      company_country: "NZ",
      company_state: "",
      company_bank_details: "ANZ 01-0123-0123456-00",
    });
    const inv = invoice();
    stripe.client.paymentIntents.create = ((create) => async (params: any, options: any) => {
      const intent = await create(params, options);
      intent.amount_details = { surcharge: { status: "available", maximum_amount: 4000 } };
      return intent;
    })(stripe.client.paymentIntents.create);
    expect((await prepare(inv, "pm_debit")).data.fee).toBe(0);
    expect((await prepare(inv, "pm_credit")).data.fee).toBe(29);
    const local = invoice({ customerId: customer({ country: "NZ" }) });
    expect((await prepare(local, "pm_debit")).data).toMatchObject({ fee: 29, cards: "all" });
  });

  test("never more than Stripe allows, and then without the percent", async () => {
    stripe.maximum = 1.5;
    const { data } = await prepare(invoice());
    expect(data).toMatchObject({ fee: 15, total: 1015, percent: null });
  });

  test("a currency without decimals", async () => {
    const inv = invoice({ total: 12345, currency: "JPY" });
    const { data } = await prepare(inv);
    expect(data).toMatchObject({ amount: 12345, fee: 358, total: 12703 });
    await confirm(inv, data.payment_intent);
    expect(payments(inv.id)).toMatchObject([{ amount: 12345, surcharge_amount: 358 }]);
  });

  test("the rest of an invoice, and one with an early-payment discount", async () => {
    const part = invoice();
    recordPayment(part.id, { amount: 400, payment_date: TODAY });
    const rest = (await prepare(part)).data;
    expect(rest).toMatchObject({ amount: 600, fee: 17.4, total: 617.4 });
    await confirm(part, rest.payment_intent);
    expect(getInvoice(part.id)).toMatchObject({ status: "paid", amount_paid: 1000 });

    const { id } = createInvoice({
      customer_id: customer(),
      issue_date: TODAY,
      currency: "USD",
      items: [{ description: "Work", quantity: 1, unit_price: 1000 }],
      cash_discount_type: "percentage",
      cash_discount_value: 2,
      cash_discount_days: 10,
    });
    finaliseForSending(id);
    const early = getInvoice(id)!;
    const { data } = await prepare(early);
    expect(data).toMatchObject({ amount: 980, fee: 28.42, total: 1008.42 });
    await confirm(early, data.payment_intent);
    expect(getInvoice(id)).toMatchObject({
      status: "paid",
      amount_paid: 980,
      cash_discount_applied: 20,
      open_amount: 0,
    });
  });

  test("an amount that changed since is shown again before anything is charged", async () => {
    const inv = invoice();
    const { data } = await prepare(inv);
    recordPayment(inv.id, { amount: 250, payment_date: TODAY });
    expect(await confirm(inv, data.payment_intent)).toMatchObject({
      status: 409,
      code: "AMOUNT_CHANGED",
    });
    expect(stripe.calls.map((c) => c.call)).not.toContain("confirm");
    const again = (await prepare(inv)).data;
    expect(again).toMatchObject({ amount: 750, total: 771.75 });
    expect((await confirm(inv, again.payment_intent)).data.status).toBe("succeeded");
  });

  test("so is one whose fee was switched off since", async () => {
    const inv = invoice();
    const { data } = await prepare(inv);
    business({ card_fee_enabled: "false" });
    expect((await confirm(inv, data.payment_intent)).code).toBe("AMOUNT_CHANGED");
    const again = (await prepare(inv)).data;
    expect(again).toMatchObject({ fee: 0, total: 1000 });
    expect(stripe.calls.at(-1)).toMatchObject({ call: "create", options: undefined });
    expect(stripe.calls.at(-1)!.params.amount_details).toBeUndefined();
  });

  test("two tabs pay once", async () => {
    const inv = invoice();
    const first = (await prepare(inv)).data.payment_intent;
    const second = (await prepare(inv)).data.payment_intent;
    let meanwhile: any;
    stripe.whileCharging = async () => {
      stripe.whileCharging = null;
      meanwhile = await confirm(inv, second);
    };
    expect((await confirm(inv, first)).data.status).toBe("succeeded");
    expect(meanwhile).toMatchObject({ status: 409, code: "PAYMENT_PROCESSING" });
    expect(await confirm(inv, second)).toMatchObject({ status: 400, code: "NOTHING_DUE" });
    expect(payments(inv.id)).toHaveLength(1);
  });

  test("the webhook may come before the answer, after it and twice", async () => {
    const early = invoice();
    const one = (await prepare(early)).data.payment_intent;
    stripe.whileCharging = async () => {
      expect(await succeeded(one)).toEqual({ handled: true, recorded: true });
    };
    expect((await confirm(early, one)).data.status).toBe("succeeded");
    expect(payments(early.id)).toMatchObject([{ amount: 1000, surcharge_amount: 29 }]);
    stripe.whileCharging = null;

    const late = invoice();
    const two = (await prepare(late)).data.payment_intent;
    await confirm(late, two);
    for (let i = 0; i < 2; i++) {
      expect(await succeeded(two)).toEqual({ handled: true, recorded: false });
    }
    expect(payments(late.id)).toMatchObject([{ amount: 1000, surcharge_amount: 29 }]);
  });

  test("a card the bank asks about is booked once they approved it", async () => {
    const inv = invoice();
    const { payment_intent } = (await prepare(inv, "pm_3ds")).data;
    expect((await confirm(inv, payment_intent)).data).toEqual({
      status: "requires_action",
      client_secret: `${payment_intent}_secret`,
    });
    expect(payments(inv.id)).toEqual([]);
    const intent = stripe.intents.get(payment_intent);
    Object.assign(intent, { status: "succeeded", amount_received: intent.amount });
    expect((await finish(inv, payment_intent)).data).toEqual({ status: "succeeded" });
    expect((await finish(inv, payment_intent)).data).toEqual({ status: "succeeded" });
    expect(payments(inv.id)).toMatchObject([{ amount: 1000, surcharge_amount: 29 }]);
  });

  test("a card that was declined, also by the customer's bank", async () => {
    const inv = invoice();
    const declined = (await prepare(inv, "pm_declined")).data.payment_intent;
    expect(await confirm(inv, declined)).toMatchObject({ status: 402, code: "CARD_DECLINED" });
    const asked = (await prepare(inv, "pm_3ds")).data.payment_intent;
    await confirm(inv, asked);
    stripe.intents.get(asked).status = "requires_payment_method";
    expect(await finish(inv, asked)).toMatchObject({ status: 402, code: "CARD_DECLINED" });
    expect(payments(inv.id)).toEqual([]);
    // Another card still can.
    const { payment_intent } = (await prepare(inv)).data;
    expect((await confirm(inv, payment_intent)).data.status).toBe("succeeded");
  });

  test("when Stripe refuses the fee, the customer is sent to its own page", async () => {
    const inv = invoice();
    for (const call of ["create", "update", "confirm"]) {
      const { payment_intent } = (await prepare(inv)).data;
      stripe.fail = { call, type: "StripeInvalidRequestError" };
      const answer = call === "confirm" ? await confirm(inv, payment_intent) : await prepare(inv);
      expect(answer).toMatchObject({ status: 502, code: "CARD_FORM_UNAVAILABLE" });
    }
    expect(payments(inv.id)).toEqual([]);
  });

  test("when nobody knows whether it went through, nothing sends the customer to pay again", async () => {
    const inv = invoice();
    const { payment_intent } = (await prepare(inv)).data;
    stripe.fail = { call: "confirm", type: "StripeConnectionError" };
    expect(await confirm(inv, payment_intent)).toMatchObject({
      status: 502,
      code: "PAYMENT_UNCONFIRMED",
    });
  });

  test("only a payment of this invoice that was started here", async () => {
    const inv = invoice();
    const other = invoice();
    const { payment_intent } = (await prepare(other)).data;
    expect((await confirm(inv, payment_intent)).status).toBe(404);
    expect((await finish(inv, payment_intent)).status).toBe(404);
    expect((await confirm(inv, "pi_unknown")).status).toBe(404);
    expect((await confirm(inv, "../charges")).status).toBe(400);
    stripe.intents.set("pi_checkout", { id: "pi_checkout", metadata: { invoice_id: inv.id } });
    expect((await confirm(inv, "pi_checkout")).status).toBe(404);
    business({ stripe_enabled: "false" });
    expect((await prepare(inv)).code).toBe("PAYMENT_UNAVAILABLE");
  });

  test("money for an invoice that was voided meanwhile is in the log with the fee", async () => {
    const inv = invoice();
    const { payment_intent } = (await prepare(inv, "pm_3ds")).data;
    await confirm(inv, payment_intent);
    voidInvoice(inv.id);
    await succeeded(payment_intent);
    const row = getDb()
      .query(
        "SELECT metadata FROM activity_log WHERE action = 'payment_unrecorded' AND resource_id = ?",
      )
      .get(inv.id) as { metadata: string };
    expect(JSON.parse(row.metadata)).toMatchObject({ amount: 1029, reference: payment_intent });
  });

  test("Stripe's receipt goes out unless our own confirmation has the fee", async () => {
    const receipt = async () => {
      await prepare(invoice());
      return stripe.calls.filter((c) => c.call === "create").at(-1)!.params.receipt_email;
    };
    expect(await receipt()).toBe("pay@globex.example");
    process.env.SMTP_HOST = "smtp.example.com";
    resetEnvCache();
    try {
      business({ payment_confirmation_enabled: "true" });
      expect(await receipt()).toBeUndefined();
      business({ payment_confirmation_enabled: "true", payment_email_body: "Thanks!" });
      expect(await receipt()).toBe("pay@globex.example");
      business({ payment_confirmation_enabled: "true", payment_email_body: "{{card_fee}}" });
      expect(await receipt()).toBeUndefined();
    } finally {
      delete process.env.SMTP_HOST;
      resetEnvCache();
    }
  });
});

describe("where the fee shows", () => {
  /** An invoice of 1,000 paid by credit card with 29 on top. */
  async function paidWithFee(options: Parameters<typeof invoice>[0] = {}) {
    const inv = invoice(options);
    await confirm(inv, (await prepare(inv)).data.payment_intent);
    return inv;
  }
  const credit = (inv: Invoice, amount: number) => {
    const { id } = createInvoice({
      customer_id: inv.customer_id,
      type: "credit_note",
      reference_invoice_id: inv.id,
      issue_date: TODAY,
      currency: inv.currency,
      items: [{ description: "Work", quantity: 1, unit_price: -amount }],
    });
    finaliseForSending(id);
    return getInvoice(id)!;
  };

  test("profit and loss has it beside the revenue, the tax summary only in New Zealand", async () => {
    const range = { date_from: TODAY, date_to: TODAY };
    const before = getProfitAndLoss(range);
    const taxBefore = getTaxSummary(range);
    await paidWithFee();
    const after = getProfitAndLoss(range);
    expect(after.revenue - before.revenue).toBeCloseTo(1000);
    expect(after.card_fees - before.card_fees).toBeCloseTo(29);
    expect(after.net - before.net).toBeCloseTo(1029);
    expect(after.months.at(-1)!.card_fees).toBeCloseTo(after.card_fees);
    expect(getTaxSummary(range).totals.tax_collected).toBe(taxBefore.totals.tax_collected);
    expect(getTaxSummary(range)).not.toHaveProperty("card_fees");
    business({ company_country: "NZ" });
    expect(getTaxSummary(range).card_fees).toBeCloseTo(after.card_fees);
    expect(getTaxSummary({ date_to: addDays(TODAY, -400) })).not.toHaveProperty("card_fees");
  });

  describe("net income on the dashboard has it, as profit and loss does", () => {
    const LAST_MONTH = addDays(`${TODAY.slice(0, 7)}-01`, -1);

    /** What both pages say over all time, and for last month and this one. */
    function netIncome() {
      const { total_revenue, net_income, trends } = getStats();
      const report = getProfitAndLoss({});
      const net = (day: string) => report.months.find((m) => m.month === day.slice(0, 7))?.net ?? 0;
      return {
        revenue: [total_revenue, report.revenue],
        net: [net_income, report.net],
        lastMonth: [trends.net_income[10], net(LAST_MONTH)],
        thisMonth: [trends.net_income[11], net(TODAY)],
      };
    }
    /** What `change` adds to each figure: the dashboard's first, then the report's. */
    async function added(change: () => unknown) {
      const before = netIncome();
      await change();
      const after = netIncome();
      const more = (key: keyof typeof before) =>
        after[key].map((value, i) => round2(value - before[key][i]));
      return {
        revenue: more("revenue"),
        net: more("net"),
        lastMonth: more("lastMonth"),
        thisMonth: more("thisMonth"),
      };
    }

    test("beside the revenue, before the expenses", async () => {
      expect(await added(() => paidWithFee())).toEqual({
        revenue: [1000, 1000],
        net: [1029, 1029],
        lastMonth: [0, 0],
        thisMonth: [1029, 1029],
      });
      const withExpense = await added(async () => {
        await paidWithFee();
        createExpense({ vendor: "Office", amount: 300, expense_date: TODAY });
      });
      expect(withExpense).toMatchObject({
        revenue: [1000, 1000],
        net: [729, 729],
        thisMonth: [729, 729],
      });
    });

    test("in the month of the payment, not of the invoice", async () => {
      expect(await added(() => paidWithFee({ issueDate: LAST_MONTH }))).toEqual({
        revenue: [1000, 1000],
        net: [1029, 1029],
        lastMonth: [1000, 1000],
        thisMonth: [29, 29],
      });
    });

    test("over all time in the total, also when no month of the trend has it", async () => {
      const issueDate = addDays(TODAY, -800);
      const paid = await added(() =>
        recordPayment(invoice({ issueDate }).id, {
          amount: 1000,
          payment_date: issueDate,
          surcharge_amount: 29,
          surcharge_cards: "credit",
        }),
      );
      expect(paid).toEqual({
        revenue: [1000, 1000],
        net: [1029, 1029],
        lastMonth: [0, 0],
        thisMonth: [0, 0],
      });
    });

    test("in another currency at the rate of the invoice", async () => {
      expect(await added(() => paidWithFee({ currency: "EUR", rate: 1.1 }))).toMatchObject({
        revenue: [1100, 1100],
        net: [1131.9, 1131.9],
        thisMonth: [1131.9, 1131.9],
      });
    });

    test("not from a payment that was deleted, nor from an invoice in the trash", async () => {
      const inv = await paidWithFee();
      const gone = { net: [-1029, -1029], thisMonth: [-1029, -1029] };
      expect(await added(() => deleteInvoice(inv.id))).toMatchObject(gone);
      expect(await added(() => restoreInvoice(inv.id))).toMatchObject({ net: [1029, 1029] });
      const { id } = getDb().query("SELECT id FROM payments WHERE invoice_id = ?").get(inv.id) as {
        id: string;
      };
      expect(await added(() => deletePayment(inv.id, id))).toMatchObject(gone);
    });

    test("nothing changes for payments without a fee", async () => {
      const bank = await added(() =>
        recordPayment(invoice().id, { amount: 1000, payment_date: TODAY }),
      );
      const debit = await added(async () => {
        const inv = invoice();
        await confirm(inv, (await prepare(inv, "pm_debit")).data.payment_intent);
      });
      for (const change of [bank, debit]) {
        expect(change).toMatchObject({ revenue: [1000, 1000], net: [1000, 1000] });
      }
    });

    test("both say the same after a refund and after a void", async () => {
      const refunded = await paidWithFee();
      const voided = await paidWithFee();
      for (const change of [
        () => settleInvoice(credit(refunded, 1000).id),
        () => voidInvoice(voided.id),
      ]) {
        const { revenue, net, thisMonth } = await added(change);
        expect(revenue).toEqual([-1000, -1000]);
        expect(net[0]).toBe(net[1]);
        expect(thisMonth[0]).toBe(thisMonth[1]);
      }
    });
  });

  test("a refund gives back the same share of it, rounded up, and never more than all", async () => {
    const full = await paidWithFee();
    expect(cardFeeRefund(credit(full, 1000))).toEqual({ fee: 29, share: 29 });

    const parts = await paidWithFee({ total: 100 });
    expect(payments(parts.id)[0].surcharge_amount).toBe(2.9);
    const shares = [33.33, 33.33, 33.34].map((n) => cardFeeRefund(credit(parts, n))!.share);
    expect(shares).toEqual([0.97, 0.97, 0.96]);

    const third = await paidWithFee({ total: 100 });
    expect(cardFeeRefund(credit(third, 10))).toEqual({ fee: 2.9, share: 0.29 });

    const bank = invoice();
    recordPayment(bank.id, { amount: 1000, payment_date: TODAY });
    expect(cardFeeRefund(credit(bank, 1000))).toBeNull();
    expect(cardFeeRefund(getInvoice(full.id)!)).toBeNull();
  });

  test("the app reads the refund with the credit note, a customer doesn't", async () => {
    const note = credit(await paidWithFee(), 500);
    const { data } = await call("GET", `/invoices/${note.id}`, undefined, auth);
    expect(data.card_fee_refund).toEqual({ fee: 29, share: 14.5 });
    expect((await page(note)).invoice).not.toHaveProperty("card_fee_refund");
  });

  test("the confirmation has the fee, the total and who charged it", () => {
    const email = (extra: object) =>
      paymentConfirmationEmail({
        company_name: "Acme",
        customer_name: "Globex",
        invoice_number: "INV-1",
        amount_paid: "$1,000.00",
        payment_date: "Dec 24, 2026",
        method: "card",
        total: "$1,000.00",
        credited: null,
        discount: null,
        received: null,
        amount_due: "$0.00",
        settled: true,
        attached: false,
        currency: "USD",
        public_url: null,
        locale: "en",
        ...extra,
      });
    const fee = { card_fee: "$29.00", card_total: "$1,029.00" };
    const { text, html } = email({ ...fee, card_fee_cards: "credit" });
    expect(text).toContain("Credit card fee: $29.00\nTotal by credit card: $1,029.00");
    for (const part of [text, html]) {
      expect(part).toContain(
        "Acme charged the card fee because you paid by credit card. It is not part of the amount of invoice INV-1.",
      );
    }
    expect(email({ ...fee, card_fee_cards: "all", locale: "de" }).text).toContain(
      "Kartengebühr: $29.00\nGesamtbetrag mit Karte: $1,029.00",
    );
    expect(email({}).text).not.toContain("fee");
    updateSettings({
      payment_email_body: "{{#card_fee}}Fee {{card_fee}}, {{card_total}}{{/card_fee}}",
    });
    expect(email(fee).text).toBe("Fee $29.00, $1,029.00");
    expect(email({}).text).toBe("");
  });
});

describe("the settings", () => {
  const save = (body: object) => call("PUT", "/settings", body, auth);
  const off = () => {
    business({ card_fee_enabled: "false", card_fee_confirmed_country: "" });
    getDb().run("DELETE FROM settings WHERE key LIKE 'card_fee_confirmed%'");
  };

  test("nobody switches it on without confirming it, and who did is kept", async () => {
    off();
    const on = { card_fee_enabled: "true", card_fee_percent: "2.5" };
    expect(await save(on)).toMatchObject({ status: 400, code: "CARD_FEE_CONFIRM" });
    expect(isCardFeeOn()).toBe(false);
    const made = await save({ ...on, card_fee_confirm: "true", card_fee_confirmed_by: "someone" });
    expect(made.data).toMatchObject({
      ...on,
      card_fee_confirmed_by: "admin",
      card_fee_confirmed_country: "US",
      card_fee_confirmed_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
    });
    expect(made.data).not.toHaveProperty("card_fee_confirm");
    expect(isCardFeeOn()).toBe(true);
  });

  test("raising it and another country need it again, lowering it and other settings don't", async () => {
    off();
    await save({ card_fee_enabled: "true", card_fee_percent: "2", card_fee_confirm: "true" });
    expect((await save({ card_fee_percent: "1.5" })).success).toBe(true);
    expect((await save({ card_fee_percent: "2.5" })).success).toBe(false);
    // The page sends everything it has, also after a move.
    const all = getAllSettings();
    expect((await save({ ...all, company_country: "CA", company_state: "ON" })).success).toBe(true);
    expect((await page(invoice())).card_fee).toBeNull();
    expect((await save({ card_fee_percent: "1" })).success).toBe(false);
    expect((await save({ card_fee_percent: "1", card_fee_confirm: "true" })).success).toBe(true);
    expect((await page(invoice())).card_fee).toMatchObject({ percent: 1 });
  });

  test("not above the limit of the place, and not where there is none", async () => {
    off();
    const on = { card_fee_enabled: "true", card_fee_confirm: "true" };
    for (const card_fee_percent of ["3.01", "0", "", "-1", "2,9", "abc", "2.999"]) {
      expect(await save({ ...on, card_fee_percent })).toMatchObject({
        status: 400,
        code: "CARD_FEE_PERCENT",
        data: { limit: 3 },
      });
    }
    for (const company_state of ["", "TX", "California", "nowhere"]) {
      expect(await save({ ...on, card_fee_percent: "1", company_state })).toMatchObject({
        status: 400,
        code: "CARD_FEE_UNAVAILABLE",
      });
    }
    expect((await save({ ...on, card_fee_percent: "1", company_name: "" })).status).toBe(400);
    expect((await save({ ...on, card_fee_percent: "3" })).status).toBe(200);
    // It can always be switched off.
    business({ company_state: "TX" });
    expect((await save({ card_fee_enabled: "false" })).status).toBe(200);
  });

  test("the card asks what goes for a place, also one that isn't saved yet", async () => {
    const ask = async (query: string) =>
      (await call("GET", `/settings/card-fee${query}`, undefined, auth)).data;
    expect(await ask("")).toEqual({
      has_key: true,
      limit: 3,
      problem: null,
      free_way: false,
      webhooks_checked: true,
      missing_events: ["payment_intent.succeeded"],
    });
    expect(await ask("?country=CA&state=Ontario")).toMatchObject({ limit: 2.4, problem: null });
    expect(await ask("?country=US")).toMatchObject({ limit: null, problem: "state_missing" });
    expect(await ask("?country=US&state=TX")).toMatchObject({ limit: null, problem: "state" });
    expect(await ask("?country=DE")).toMatchObject({ limit: null, problem: "country" });
    setStripePublishableKeyResolver(null);
    expect(await ask("")).toMatchObject({ has_key: false });
  });
});
