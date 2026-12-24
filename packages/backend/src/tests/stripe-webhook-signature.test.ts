// Stripe's own package checks the signature here, with nothing in its place:
// under Bun it can only do so asynchronously, and refused every event when asked
// in the other way.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import Stripe from "stripe";
import { createApp } from "../app";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { createInvoice, finaliseForSending, getInvoice } from "../services/invoice.service";
import { setStripeClientResolver } from "../services/stripe.service";
import { todayIso } from "../utils/date";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-stripe-webhook-signature.db";
const SECRET = "whsec_test_signature";
const before = { key: process.env.STRIPE_SECRET_KEY, secret: process.env.STRIPE_WEBHOOK_SECRET };

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.STRIPE_SECRET_KEY = "sk_test_signature";
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  // Its own client: the one the app keeps may come from a test without a key.
  setStripeClientResolver(async () => new Stripe("sk_test_signature"));
});

afterAll(() => {
  setStripeClientResolver(null);
  closeDatabase();
  if (before.key === undefined) delete process.env.STRIPE_SECRET_KEY;
  else process.env.STRIPE_SECRET_KEY = before.key;
  if (before.secret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
  else process.env.STRIPE_WEBHOOK_SECRET = before.secret;
  resetEnvCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

test("a signed event of Stripe books the payment, one with a wrong signature does not", async () => {
  const invoice = createInvoice({
    customer_id: createCustomer({ name: "Globex Inc", email: "pay@globex.test" }).id,
    issue_date: todayIso(),
    items: [{ description: "Design", quantity: 1, unit_price: 120 }],
  } as Parameters<typeof createInvoice>[0]);
  finaliseForSending(invoice.id);
  const body = JSON.stringify({
    id: "evt_signature",
    object: "event",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_signature",
        object: "checkout.session",
        metadata: { invoice_id: invoice.id },
        amount_total: 12000,
        currency: invoice.currency.toLowerCase(),
        payment_status: "paid",
        payment_intent: "pi_signature",
      },
    },
  });
  const post = (secret: string) => {
    const time = Math.floor(Date.now() / 1000);
    const signature = new Bun.CryptoHasher("sha256", secret)
      .update(`${time}.${body}`)
      .digest("hex");
    return createApp().request("/api/v1/webhooks/stripe", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Stripe-Signature": `t=${time},v1=${signature}`,
      },
      body,
    });
  };

  expect((await post("whsec_wrong")).status).toBe(400);
  expect(getInvoice(invoice.id)?.status).toBe("sent");
  expect((await post(SECRET)).status).toBe(200);
  expect(getInvoice(invoice.id)?.status).toBe("paid");
});
