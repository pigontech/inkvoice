// A customer comes back from Stripe's page to the thank-you page of a public
// invoice link. Stripe's own client asks a stand-in here.

import { afterAll, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import Stripe from "stripe";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { type OutgoingEmail, setFallbackMailSender } from "../services/email.service";
import { createInvoice, finaliseForSending, getInvoice } from "../services/invoice.service";
import { listPayments, recordPayment } from "../services/payment.service";
import { getProcessingPayment } from "../services/payment-processing.service";
import { updateSettings } from "../services/settings.service";
import {
  processStripeEvent,
  setStripeClientResolver,
  setStripeConfiguredChecker,
} from "../services/stripe.service";
import { backgroundDone } from "../utils/background";
import { toIsoDate } from "../utils/date";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-stripe-way-back.db";
const NOW = Math.floor(Date.now() / 1000);
const PAID = NOW - 3 * 86400;
const PAID_ON = toIsoDate(new Date(PAID * 1000));

let app: Hono;
let customer_id: string;
let sessions: Record<string, any> = {};
let asked: { path: string; body: string }[] = [];
let mails: OutgoingEmail[] = [];
let down: (() => Promise<Response>) | null = null;

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const stripe = new Stripe("sk_test_stand_in", {
  maxNetworkRetries: 0,
  httpClient: Stripe.createFetchHttpClient((async (address: string, init: RequestInit) => {
    const { pathname } = new URL(address);
    asked.push({ path: pathname, body: String(init.body ?? "") });
    if (down) return down();
    if (init.method === "POST")
      return answer({ id: "cs_test_new", url: "https://stripe.test/pay" });
    const session = sessions[pathname.split("/").at(-1)!];
    return session ? answer(session) : answer({ error: { type: "invalid_request_error" } }, 404);
  }) as any),
});

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.PUBLIC_BASE_URL = "https://invoices.example.com";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  customer_id = createCustomer({ name: "Globex Inc", email: "pay@globex.test" }).id;
  updateSettings({ payment_confirmation_enabled: "true", stripe_enabled: "true" });
  setStripeClientResolver(async () => stripe);
  setStripeConfiguredChecker(() => true);
  setFallbackMailSender({
    isAvailable: async () => true,
    send: async (mail) => {
      mails.push(mail);
      return { success: true };
    },
  });
});

beforeEach(() => {
  sessions = {};
  asked = [];
  mails = [];
  down = null;
});

afterAll(() => {
  setFallbackMailSender(null);
  setStripeClientResolver(null);
  setStripeConfiguredChecker(null);
  closeDatabase();
  delete process.env.PUBLIC_BASE_URL;
  delete process.env.RATE_LIMIT_ENABLED;
  resetEnvCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

function sent(total = 119, currency = "EUR") {
  const { id } = createInvoice({
    customer_id,
    currency,
    issue_date: "2026-01-05",
    items: [{ description: "Work", quantity: 1, unit_price: total }],
  } as any);
  finaliseForSending(id);
  return getInvoice(id)!;
}

let numbers = 0;
/** What Stripe says about a session of this invoice. */
function session(invoice_id: string, cents = 11900, more: object = {}, intent: object = {}) {
  const n = ++numbers;
  const id = `cs_test_${n}`;
  sessions[id] = {
    id,
    object: "checkout.session",
    created: PAID - 600,
    status: "complete",
    payment_status: "paid",
    amount_total: cents,
    currency: "eur",
    metadata: { invoice_id },
    payment_intent: {
      id: `pi_${n}`,
      status: "succeeded",
      latest_charge: { id: `ch_${n}`, created: PAID, amount_refunded: 0 },
      ...intent,
    },
    ...more,
  };
  return sessions[id];
}

/** The customer's browser loads the thank-you page. */
async function comesBack(share_token: string | null | undefined, session_id: unknown) {
  const res = await app.request(`/api/v1/public/invoices/${share_token}/checkout/finish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session_id }),
  });
  const { data, error } = (await res.json()) as any;
  await backgroundDone();
  return { status: res.status, state: data?.state, error };
}
/** The message Stripe sends about the same payment, without what we expand. */
const message = (s: any, type = "checkout.session.completed") =>
  processStripeEvent({
    type,
    created: PAID,
    data: { object: { ...s, payment_intent: s.payment_intent.id } },
  } as any);
const booked = (id: string) =>
  listPayments(id).map((p) => [p.amount, p.payment_date, p.method, p.reference]);
const logged = (id: string) =>
  getDb()
    .query(
      "SELECT action FROM activity_log WHERE resource_id = ? AND (action = 'paid' OR action LIKE 'payment%')",
    )
    .all(id)
    .map((row: any) => row.action);

test("Stripe is given an address with the id of the session", async () => {
  const { share_token } = sent();
  const res = await app.request(`/api/v1/public/invoices/${share_token}/pay`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ gateway: "stripe" }),
  });
  expect(res.status).toBe(200);
  // Not encoded, or Stripe would not find what to fill in.
  expect(new URLSearchParams(asked[0].body).get("success_url")).toBe(
    `https://invoices.example.com/payment/success?token=${share_token}&session_id={CHECKOUT_SESSION_ID}`,
  );
});

describe("a payment without any message from Stripe", () => {
  test("is booked once, with the amount, the currency and the day of Stripe", async () => {
    const invoice = sent();
    const { id, payment_intent } = session(invoice.id);
    expect(await comesBack(invoice.share_token, id)).toMatchObject({ status: 200, state: "paid" });
    const once = [[119, PAID_ON, "card", payment_intent.id]];
    expect(booked(invoice.id)).toEqual(once);
    expect(getInvoice(invoice.id)!.status).toBe("paid");
    // The page again, and Stripe's message after all.
    expect((await comesBack(invoice.share_token, id)).state).toBe("paid");
    expect(await message(sessions[id])).toEqual({ handled: true, recorded: false });
    expect(booked(invoice.id)).toEqual(once);
    expect(logged(invoice.id)).toEqual(["paid"]);
    await backgroundDone();
    expect(mails).toHaveLength(1);

    const yen = sent(5000, "JPY");
    await comesBack(yen.share_token, session(yen.id, 5000, { currency: "jpy" }).id);
    expect(booked(yen.id)[0][0]).toBe(5000);
  });

  test("three days later the same address books nothing again", async () => {
    const invoice = sent();
    const { id } = session(invoice.id);
    await comesBack(invoice.share_token, id);
    setSystemTime(new Date((NOW + 3 * 86400) * 1000));
    try {
      expect((await comesBack(invoice.share_token, id)).state).toBe("paid");
    } finally {
      setSystemTime();
    }
    expect(booked(invoice.id)).toHaveLength(1);
    expect(mails).toHaveLength(1);
  });

  test("waits for Stripe to answer, and is booked when the page is loaded again", async () => {
    const invoice = sent();
    const { id } = session(invoice.id);
    for (const trouble of [
      async () => answer({ error: { type: "api_error", message: "acct_1 is down" } }, 500),
      async () => answer({ error: { type: "invalid_request_error", code: "x" } }, 401),
      () => Promise.reject(new Error("no route")),
    ]) {
      down = trouble;
      const { status, error } = await comesBack(invoice.share_token, id);
      expect([status, error]).toEqual([502, "The payment could not be confirmed yet"]);
    }
    expect(booked(invoice.id)).toEqual([]);
    down = null;
    expect((await comesBack(invoice.share_token, id)).state).toBe("paid");
    expect(booked(invoice.id)).toHaveLength(1);
  });
});

test("the way back and Stripe's message at the same moment are one payment", async () => {
  const invoice = sent();
  const s = session(invoice.id);
  await Promise.all([
    comesBack(invoice.share_token, s.id),
    message(s),
    comesBack(invoice.share_token, s.id),
    message(s),
  ]);
  await backgroundDone();
  expect(booked(invoice.id)).toHaveLength(1);
  expect(logged(invoice.id)).toEqual(["paid"]);
  expect(mails).toHaveLength(1);
});

test("a bank debit is processing until it is paid", async () => {
  const invoice = sent();
  const s = session(invoice.id, 11900, { payment_status: "unpaid" }, { status: "processing" });
  expect((await comesBack(invoice.share_token, s.id)).state).toBe("processing");
  expect(booked(invoice.id)).toEqual([]);
  expect(getProcessingPayment(invoice.id)?.amount).toBe(119);

  // Paid by now, and nobody told us.
  s.payment_status = "paid";
  s.payment_intent.status = "succeeded";
  expect((await comesBack(invoice.share_token, s.id)).state).toBe("paid");
  expect(booked(invoice.id)).toEqual([[119, PAID_ON, "direct_debit", s.payment_intent.id]]);
  expect(getProcessingPayment(invoice.id)).toBeNull();
});

test("nothing is booked for a session in which nothing was paid", async () => {
  const invoice = sent();
  const unpaid = { payment_status: "unpaid" };
  for (const s of [
    session(invoice.id, 11900, { ...unpaid, status: "open", payment_intent: null }),
    session(invoice.id, 11900, { ...unpaid, status: "expired", payment_intent: null }),
    // A debit that failed.
    session(invoice.id, 11900, unpaid, { status: "requires_payment_method" }),
  ]) {
    expect(await comesBack(invoice.share_token, s.id)).toMatchObject({
      status: 200,
      state: "open",
    });
  }
  expect(booked(invoice.id)).toEqual([]);
  expect(getProcessingPayment(invoice.id)).toBeNull();
  expect(logged(invoice.id)).toEqual([]);
});

test("an id that is not of this invoice says nothing and books nothing", async () => {
  const mine = sent();
  const other = sent(80);
  const foreign = session(other.id, 8000).id;
  const shop = session("", 8000, { metadata: {} }).id;
  const before = asked.length;
  for (const id of [undefined, 5, "", "pi_1", "../customers", `cs_${"a".repeat(300)}`]) {
    expect(await comesBack(mine.share_token, id)).toEqual({
      status: 404,
      state: undefined,
      error: "Payment not found",
    });
  }
  // Stripe isn't even asked about those.
  expect(asked).toHaveLength(before);
  for (const [token, id] of [
    [mine.share_token, foreign],
    [mine.share_token, shop],
    [mine.share_token, "cs_test_nobody"],
    ["no-such-link", foreign],
  ]) {
    expect(await comesBack(token, id)).toMatchObject({ status: 404, error: "Payment not found" });
  }
  expect([booked(mine.id), booked(other.id)]).toEqual([[], []]);
});

test("money that went back and a payment that was deleted are not booked again", async () => {
  const invoice = sent();
  const refunded = session(invoice.id);
  refunded.payment_intent.latest_charge.amount_refunded = 11900;
  await comesBack(invoice.share_token, refunded.id);
  expect(booked(invoice.id)).toEqual([]);

  const { id } = session(invoice.id);
  await comesBack(invoice.share_token, id);
  const signedIn = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "testpass123" }),
  });
  const { token } = ((await signedIn.json()) as any).data;
  const [payment] = listPayments(invoice.id);
  const gone = await app.request(`/api/v1/invoices/${invoice.id}/payments/${payment.id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(gone.status).toBe(200);
  await comesBack(invoice.share_token, id);
  expect(booked(invoice.id)).toEqual([]);
});

test("a payment entered by hand since then may be the same money and stays alone", async () => {
  const invoice = sent();
  const { id } = session(invoice.id);
  recordPayment(invoice.id, { amount: 119, payment_date: "2026-01-20", method: "bank_transfer" });
  expect((await comesBack(invoice.share_token, id)).state).toBe("paid");
  await comesBack(invoice.share_token, id);
  expect(booked(invoice.id)).toEqual([[119, "2026-01-20", "bank_transfer", null]]);
  expect(logged(invoice.id)).toEqual(["payment_unrecorded"]);
});

test("an address gets 20 requests a minute", async () => {
  process.env.RATE_LIMIT_ENABLED = "true";
  resetEnvCache();
  const { share_token } = sent();
  const statuses = [];
  for (let i = 0; i < 21; i++) statuses.push((await comesBack(share_token, "x")).status);
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  expect(statuses).toEqual([...Array(20).fill(404), 429]);
});
