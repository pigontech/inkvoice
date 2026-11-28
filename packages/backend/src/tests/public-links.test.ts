/**
 * Links that leave the server carry a token, so their host comes from the
 * configured public address, not from the request (INK-005).
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { stripeGateway } from "../services/payment-gateways/stripe.gateway";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-public-links.db";
let app: Hono;
let token: string;
let shareToken: string;

function removeDb() {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
}

async function authed(path: string, body?: unknown) {
  return app.request(`http://localhost${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** POST /pay as a browser would send it, with the given Host and Origin. */
function pay(host: string, origin: string) {
  return app.request(`http://${host}/api/v1/public/invoices/${shareToken}/pay`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Host: host, Origin: origin },
    body: JSON.stringify({ gateway: "stripe" }),
  });
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "public-links-admin-pass";
  process.env.JWT_SECRET = "public-links-secret-at-least-32-characters";
  process.env.RATE_LIMIT_ENABLED = "false";
  delete process.env.PUBLIC_BASE_URL;
  resetEnvCache();
  removeDb();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();

  const login = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "public-links-admin-pass" }),
  });
  token = ((await login.json()) as { data: { token: string } }).data.token;

  const customer = await authed("/api/v1/customers", { name: "Payer" });
  const customerId = ((await customer.json()) as { data: { id: string } }).data.id;
  const invoice = await authed("/api/v1/invoices", {
    customer_id: customerId,
    issue_date: "2026-01-15",
    items: [{ description: "Work", quantity: 1, unit_price: 100, tax_rate: 0 }],
  });
  const invoiceId = ((await invoice.json()) as { data: { id: string } }).data.id;
  await authed(`/api/v1/invoices/${invoiceId}/mark-sent`, {});
  const published = await authed(`/api/v1/invoices/${invoiceId}/publish`, {});
  shareToken = ((await published.json()) as { data: { share_token: string } }).data.share_token;

  updateSettings({ stripe_enabled: "true" });
});

afterEach(() => {
  mock.restore();
  delete process.env.PUBLIC_BASE_URL;
  updateSettings({ public_url: "" });
  resetEnvCache();
});

afterAll(() => {
  closeDatabase();
  removeDb();
});

describe("payment return URLs", () => {
  function stubCheckout() {
    spyOn(stripeGateway, "isConfigured").mockReturnValue(true);
    return spyOn(stripeGateway, "createCheckout").mockResolvedValue({
      url: "https://checkout.stripe.test/session",
    });
  }

  test("a forged Origin does not move them off the configured address", async () => {
    process.env.PUBLIC_BASE_URL = "https://invoices.example.com/";
    resetEnvCache();
    const checkout = stubCheckout();
    const res = await pay("invoices.example.com", "https://evil.example");
    expect(res.status).toBe(200);
    const ctx = checkout.mock.calls[0][0];
    expect(ctx.successUrl).toBe(`https://invoices.example.com/payment/success?token=${shareToken}`);
    expect(ctx.cancelUrl).toBe(`https://invoices.example.com/public/invoice/${shareToken}`);
  });

  test("the Public URL setting counts as the configured address", async () => {
    updateSettings({ public_url: "https://pay.example.org" });
    const checkout = stubCheckout();
    await pay("localhost", "https://evil.example");
    expect(checkout.mock.calls[0][0].successUrl).toStartWith("https://pay.example.org/");
  });

  test("unconfigured, a same-host browser Origin is used", async () => {
    const checkout = stubCheckout();
    const res = await pay("billing.example.net", "https://billing.example.net");
    expect(res.status).toBe(200);
    expect(checkout.mock.calls[0][0].successUrl).toStartWith("https://billing.example.net/");
  });

  test("unconfigured, an Origin naming another host is refused", async () => {
    const checkout = stubCheckout();
    const res = await pay("billing.example.net", "https://evil.example");
    expect(res.status).toBe(400);
    expect(checkout).not.toHaveBeenCalled();
  });

  test("a provider error is logged, not returned", async () => {
    process.env.PUBLIC_BASE_URL = "https://invoices.example.com";
    resetEnvCache();
    spyOn(stripeGateway, "isConfigured").mockReturnValue(true);
    const checkout = spyOn(stripeGateway, "createCheckout").mockRejectedValue(
      new Error("No such customer: cus_secret_123"),
    );
    const res = await pay("invoices.example.com", "https://invoices.example.com");
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toContain("cus_secret_123");
  });
});
