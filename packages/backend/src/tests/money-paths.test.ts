/**
 * Money moves (INK-013) and time billing (INK-019): a credit note lowers what
 * can be charged, a trashed invoice stops being payable, a checkout that has
 * not settled is not booked, and one period or one set of hours produces one
 * invoice, billed by someone allowed to see that time.
 */
import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { runPluginMigrations } from "../plugins/runner";
import { createInvoiceFromUnbilled } from "../plugins/time-tracker/service";
import { attemptAutoBill } from "../services/auto-bill.service";
import { stripeGateway } from "../services/payment-gateways/stripe.gateway";
import {
  createRecurring,
  generateInvoice,
  setRecurringLimitChecker,
} from "../services/recurring.service";
import { updateSettings } from "../services/settings.service";
import { handlePaymentSuccess } from "../services/stripe.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-money-paths.db";
let app: Hono;
let token: string;
let customerId: string;

function removeDb() {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
}

async function api(path: string, method = "GET", body?: unknown) {
  const res = await app.request(`http://localhost${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as any };
}

async function publishedInvoice(amount: number) {
  const created = await api("/api/v1/invoices", "POST", {
    customer_id: customerId,
    issue_date: "2026-03-01",
    items: [{ description: "Work", quantity: 1, unit_price: amount, tax_rate: 0 }],
  });
  const id = created.json.data.id as string;
  await api(`/api/v1/invoices/${id}/mark-sent`, "POST");
  const published = await api(`/api/v1/invoices/${id}/publish`, "POST");
  return { id, shareToken: published.json.data.share_token as string };
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "money-paths-admin-pass";
  process.env.JWT_SECRET = "money-paths-secret-at-least-32-characters";
  process.env.RATE_LIMIT_ENABLED = "false";
  process.env.PUBLIC_BASE_URL = "https://invoices.example.com";
  resetEnvCache();
  removeDb();
  initDatabase();
  runMigrations();
  runPluginMigrations();
  await seed();
  app = createApp();
  const login = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "money-paths-admin-pass" }),
  });
  token = ((await login.json()) as { data: { token: string } }).data.token;
  customerId = (await api("/api/v1/customers", "POST", { name: "Payer" })).json.data.id;
});

afterAll(() => {
  delete process.env.PUBLIC_BASE_URL;
  resetEnvCache();
  closeDatabase();
  removeDb();
});

describe("credit notes and online payment", () => {
  test("an invoice fully credited by an issued credit note cannot be paid online", async () => {
    const { id, shareToken } = await publishedInvoice(120);
    const note = await api(`/api/v1/invoices/${id}/credit-note`, "POST");
    expect(note.status).toBe(201);
    // Issue it: a draft credit note does not count yet.
    await api(`/api/v1/invoices/${note.json.data.id}/mark-sent`, "POST");

    updateSettings({ stripe_enabled: "true" });
    spyOn(stripeGateway, "isConfigured").mockReturnValue(true);
    const checkout = spyOn(stripeGateway, "createCheckout").mockResolvedValue({
      url: "https://checkout.stripe.test/s",
    });
    try {
      const pay = await app.request(`http://localhost/api/v1/public/invoices/${shareToken}/pay`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gateway: "stripe" }),
      });
      expect(pay.status).toBe(400);
      expect(await pay.json()).toMatchObject({ error: "No balance due", code: "NOTHING_DUE" });
      expect(checkout).not.toHaveBeenCalled();
      // A saved card is not charged for it either.
      expect((await attemptAutoBill(id)).errorCode).toBe("no_balance_due");
    } finally {
      mock.restore();
      updateSettings({ stripe_enabled: "false" });
    }
  });

  test("a trashed invoice is no longer reachable through its share link", async () => {
    const { id, shareToken } = await publishedInvoice(30);
    expect(
      (await app.request(`http://localhost/api/v1/public/invoices/${shareToken}`)).status,
    ).toBe(200);
    await api(`/api/v1/invoices/${id}`, "DELETE");
    expect(
      (await app.request(`http://localhost/api/v1/public/invoices/${shareToken}`)).status,
    ).toBe(404);
  });
});

describe("Stripe checkout", () => {
  test("a completed session that has not settled is not booked", async () => {
    const { id } = await publishedInvoice(50);
    const session = {
      id: "cs_unpaid",
      metadata: { invoice_id: id },
      currency: "usd",
      amount_total: 5000,
      payment_intent: "pi_unpaid",
      payment_status: "unpaid",
    };
    expect(handlePaymentSuccess(session as never)).toBe(false);
    const paid = getDb().query("SELECT COUNT(*) AS n FROM payments WHERE invoice_id = ?").get(id);
    expect(paid).toEqual({ n: 0 });
    expect(handlePaymentSuccess({ ...session, payment_status: "paid" } as never)).toBe(true);
  });
});

describe("recurring invoices", () => {
  test("two runs for the same period create one invoice", async () => {
    const template = (
      await api("/api/v1/invoices", "POST", {
        customer_id: customerId,
        issue_date: "2026-03-01",
        items: [{ description: "Retainer", quantity: 1, unit_price: 500, tax_rate: 0 }],
      })
    ).json.data.id as string;
    const schedule = createRecurring({
      customer_id: customerId,
      template_invoice_id: template,
      frequency: "monthly",
      interval_value: 1,
      next_run_date: "2026-04-01",
    } as never);

    // Start a second run for the same schedule while the first one is past
    // its read of next_run_date: the hook runs between that read and the claim.
    let overlapped = false;
    setRecurringLimitChecker(() => {
      if (!overlapped) {
        overlapped = true;
        void generateInvoice(schedule.id);
      }
      return { allowed: true };
    });
    try {
      const before = getDb().query("SELECT COUNT(*) AS n FROM invoices").get() as { n: number };
      const outer = await generateInvoice(schedule.id);
      const after = getDb().query("SELECT COUNT(*) AS n FROM invoices").get() as { n: number };
      expect(outer).toBeNull();
      expect(after.n - before.n).toBe(1);
      const row = getDb()
        .query("SELECT next_run_date, total_generated FROM recurring_invoices WHERE id = ?")
        .get(schedule.id) as { next_run_date: string; total_generated: number };
      expect(row).toEqual({ next_run_date: "2026-05-01", total_generated: 1 });
    } finally {
      setRecurringLimitChecker(null);
    }
  });
});

describe("time tracker billing", () => {
  test("a non-admin bills only their own unbilled time", () => {
    const db = getDb();
    db.run(
      "INSERT INTO tt_projects (id, name, customer_id, default_rate) VALUES ('proj-1', 'Site', ?, 100)",
      [customerId],
    );
    const entry = (id: string, userId: string) =>
      db.run(
        `INSERT INTO tt_time_entries (id, project_id, started_at, ended_at, duration_seconds, user_id)
         VALUES (?, 'proj-1', '2026-03-02T09:00:00Z', '2026-03-02T10:00:00Z', 3600, ?)`,
        [id, userId],
      );
    entry("mine", "accountant-1");
    entry("colleague", "someone-else");

    const result = createInvoiceFromUnbilled(
      { customer_id: customerId },
      { userId: "accountant-1", isAdmin: false },
    );
    expect(result?.entry_count).toBe(1);
    const billed = db
      .query("SELECT id FROM tt_time_entries WHERE is_billed = 1 ORDER BY id")
      .all() as { id: string }[];
    expect(billed.map((r) => r.id)).toEqual(["mine"]);

    // An admin bills the rest.
    const admin = createInvoiceFromUnbilled(
      { customer_id: customerId },
      { userId: "admin", isAdmin: true },
    );
    expect(admin?.entry_count).toBe(1);
  });
});
