import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import { unlinkSync } from "node:fs";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createInvoice, finaliseForSending, getInvoice } from "../services/invoice.service";
import { buildPaymentBody } from "../services/payment-gateways/mollie.gateway";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-mollie.db";
const realFetch = globalThis.fetch;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "molliegatewaytestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.MOLLIE_API_KEY = "test_dummy";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

afterAll(() => {
  delete process.env.MOLLIE_API_KEY;
  resetEnvCache();
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

function sentInvoice(total: number): string {
  const customerId = crypto.randomBytes(16).toString("hex");
  getDb().run("INSERT INTO customers (id, name) VALUES (?, ?)", [customerId, "Casa Test"]);
  const invoice = createInvoice({
    customer_id: customerId,
    issue_date: "2026-12-01",
    currency: "EUR",
    items: [{ description: "Betreuung", quantity: 1, unit_price: total, tax_rate: 0 }],
  });
  finaliseForSending(invoice.id);
  return invoice.id;
}

function mollieReturns(payment: Record<string, unknown>) {
  const calls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    calls.push(String(url));
    return new Response(JSON.stringify(payment), { status: 200 });
  }) as typeof fetch;
  return calls;
}

function webhook(id: string) {
  return app.request("/api/v1/webhooks/mollie", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `id=${id}`,
  });
}

function paymentsOf(invoiceId: string) {
  return getDb()
    .query("SELECT amount, method, reference FROM payments WHERE invoice_id = ?")
    .all(invoiceId);
}

describe("Mollie webhook", () => {
  test("a paid payment, fetched back from Mollie, marks the invoice paid once", async () => {
    const invoiceId = sentInvoice(59);
    const calls = mollieReturns({
      id: "tr_paid1",
      status: "paid",
      method: "banktransfer",
      paidAt: "2026-12-03T10:00:00+00:00",
      amount: { value: "59.00", currency: "EUR" },
      metadata: { invoice_id: invoiceId },
    });

    expect((await webhook("tr_paid1")).status).toBe(200);
    expect((await webhook("tr_paid1")).status).toBe(200);

    expect(calls[0]).toBe("https://api.mollie.com/v2/payments/tr_paid1");
    expect(getInvoice(invoiceId)!.status).toBe("paid");
    expect(paymentsOf(invoiceId)).toEqual([
      { amount: 59, method: "bank_transfer", reference: "tr_paid1" },
    ]);
  });

  test("a payment that is not paid records nothing", async () => {
    const invoiceId = sentInvoice(59);
    mollieReturns({
      id: "tr_open1",
      status: "open",
      amount: { value: "59.00", currency: "EUR" },
      metadata: { invoice_id: invoiceId },
    });

    expect((await webhook("tr_open1")).status).toBe(200);
    expect(paymentsOf(invoiceId)).toEqual([]);
  });

  test("a body without a payment id never reaches Mollie", async () => {
    const calls = mollieReturns({});
    expect((await webhook("../../customers")).status).toBe(200);
    expect(calls).toEqual([]);
  });
});

describe("Mollie checkout", () => {
  const originalBaseUrl = process.env.PUBLIC_BASE_URL;
  function setBaseUrl(value: string | undefined) {
    if (value === undefined) delete process.env.PUBLIC_BASE_URL;
    else process.env.PUBLIC_BASE_URL = value;
    resetEnvCache();
  }
  afterEach(() => setBaseUrl(originalBaseUrl));

  test("the webhook URL comes only from PUBLIC_BASE_URL, never from the caller", () => {
    const ctx = {
      invoiceId: "inv1",
      invoiceNumber: "RG-1",
      shareToken: "tok",
      amount: 59,
      currency: "EUR",
      customerEmail: null,
      customerName: null,
      businessName: null,
      locale: "de-DE",
      successUrl: "https://attacker.example/public/invoice/tok?payment=done",
      cancelUrl: "https://attacker.example/public/invoice/tok",
    };
    setBaseUrl(undefined);
    expect(buildPaymentBody(ctx)).not.toHaveProperty("webhookUrl");

    setBaseUrl("https://invoices.example");
    expect(buildPaymentBody(ctx).webhookUrl).toBe(
      "https://invoices.example/api/v1/webhooks/mollie",
    );
  });

  test("the payment carries the invoice, the amount and a public webhook", () => {
    setBaseUrl("https://inkvoice.example");
    const body = buildPaymentBody({
      invoiceId: "inv1",
      invoiceNumber: "RG-2026-0001",
      shareToken: "tok",
      amount: 59,
      currency: "eur",
      customerEmail: null,
      customerName: null,
      businessName: null,
      locale: "de-DE",
      successUrl: "https://inkvoice.example/public/invoice/tok?payment=done",
      cancelUrl: "https://inkvoice.example/public/invoice/tok",
    });
    expect(body).toMatchObject({
      amount: { currency: "EUR", value: "59.00" },
      description: "Rechnung RG-2026-0001",
      webhookUrl: "https://inkvoice.example/api/v1/webhooks/mollie",
      locale: "de_DE",
      metadata: { invoice_id: "inv1" },
    });
  });
});
