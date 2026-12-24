// The scheduler adds late fees too, before the reminders of that hour, so that
// nobody has to open the list first. It leaves out what was due before the
// update that brought it.

import { afterAll, afterEach, beforeAll, beforeEach, expect, setSystemTime, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { type OutgoingEmail, setFallbackMailSender } from "../services/email.service";
import {
  createInvoice,
  finaliseForSending,
  getInvoice,
  listInvoices,
} from "../services/invoice.service";
import { applyLateFees } from "../services/late-fee.service";
import {
  clearPaymentProcessing,
  markPaymentProcessing,
} from "../services/payment-processing.service";
import { createRule } from "../services/reminder.service";
import { runScheduledTasks } from "../services/scheduler";
import { updateSettings } from "../services/settings.service";
import {
  handlePaymentSuccess,
  setStripeClientResolver,
  setStripeConfiguredChecker,
} from "../services/stripe.service";
import { backgroundDone } from "../utils/background";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-late-fees-by-the-hour.db";
const previousEnv = {
  SMTP_HOST: process.env.SMTP_HOST,
  PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL,
};
let app: Hono;
let sent: OutgoingEmail[] = [];

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.PUBLIC_BASE_URL = "https://bill.example";
  delete process.env.SMTP_HOST;
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  setFallbackMailSender({
    isAvailable: async () => true,
    send: async (message) => {
      sent.push(message);
      return { success: true };
    },
  });
});

beforeEach(() => {
  sent = [];
  // Updated on 10 December in the morning, German time.
  getDb().run("UPDATE schema_migrations SET applied_at = '2026-12-10 08:00:00' WHERE version = 67");
  updateSettings({
    locale: "en-US",
    currency: "EUR",
    company_country: "DE",
    stripe_enabled: "true",
    late_fee_enabled: "true",
    late_fee_type: "fixed",
    late_fee_value: "5",
    late_fee_grace_days: "0",
    late_fee_frequency: "once",
  });
});

afterEach(async () => {
  await backgroundDone();
  setSystemTime();
  setStripeClientResolver(null);
  setStripeConfiguredChecker(null);
  for (const table of ["reminder_log", "reminder_rules", "processing_payments"]) {
    getDb().run(`DELETE FROM ${table}`);
  }
  getDb().run("UPDATE invoices SET deleted_at = datetime('now')");
});

afterAll(() => {
  setFallbackMailSender(null);
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetEnvCache();
});

const at = (moment: string) => setSystemTime(new Date(moment));

/** An invoice over 100 euros that went out on 1 December. */
function invoiceDue(due_date: string) {
  at("2026-12-01T12:00:00Z");
  const { id } = createInvoice({
    customer_id: createCustomer({ name: "Ada Ltd", email: "ada@client.example" }).id,
    issue_date: "2026-12-01",
    due_date,
    currency: "EUR",
    items: [{ description: "Work", quantity: 1, unit_price: 100 }],
  });
  return finaliseForSending(id)!.id;
}
const total = (id: string) => getInvoice(id)!.total;
const openList = () => listInvoices({ page: 1, limit: 100 });

test("an overdue invoice has its fee although nobody opened the app, and the reminder names it", async () => {
  const id = invoiceDue("2026-12-14");
  createRule({
    name: "The day after",
    days_offset: 1,
    type: "after_due",
    email_subject: "Invoice {{invoice_number}}",
    email_body: "Open: {{amount_due}}",
    is_active: true,
  });
  at("2026-12-14T20:00:00Z");
  await runScheduledTasks();
  expect(total(id)).toBe(100);
  expect(sent).toEqual([]);

  at("2026-12-15T01:00:00Z");
  await runScheduledTasks();
  expect(total(id)).toBe(105);
  expect(sent.map((mail) => mail.to)).toEqual(["ada@client.example"]);
  expect(sent[0].text).toContain("Open: €105.00");
});

test("the scheduler and the list never add it twice", async () => {
  const id = invoiceDue("2026-12-14");
  at("2026-12-15T12:00:00Z");
  await Promise.all([runScheduledTasks(), Promise.resolve().then(openList), runScheduledTasks()]);
  openList();
  await runScheduledTasks();
  expect(getInvoice(id)!.items.filter((item) => item.is_late_fee)).toHaveLength(1);
  expect(total(id)).toBe(105);
});

test("a fee that was due before the update waits until somebody opens the list", async () => {
  updateSettings({ late_fee_grace_days: "3", late_fee_frequency: "monthly" });
  const before = invoiceDue("2026-12-07");
  const after = invoiceDue("2026-12-08");
  at("2026-12-20T12:00:00Z");
  await runScheduledTasks();
  expect([total(before), total(after)]).toEqual([100, 105]);
  openList();
  expect([total(before), total(after)]).toEqual([105, 105]);

  // From then on the scheduler has the next ones, too.
  at("2027-01-19T12:00:00Z");
  expect(applyLateFees({ byTheHour: true })).toBe(2);
  expect([total(before), total(after)]).toEqual([110, 110]);
});

test("without a moment of the update the scheduler adds none", () => {
  getDb().run("UPDATE schema_migrations SET applied_at = 'backfilled' WHERE version = 67");
  const id = invoiceDue("2026-12-14");
  at("2026-12-20T12:00:00Z");
  openList();
  expect(total(id)).toBe(105);
  const other = invoiceDue("2026-12-15");
  at("2026-12-20T12:00:00Z");
  getDb().run("UPDATE invoices SET status = 'overdue' WHERE id = ?", [other]);
  expect(applyLateFees({ byTheHour: true })).toBe(0);
});

test("the last day to pay ends where the business is", () => {
  for (const [country, early, late] of [
    ["US", "2026-12-15T09:00:00Z", "2026-12-15T12:00:00Z"],
    ["DE", "2026-12-14T22:30:00Z", "2026-12-15T00:30:00Z"],
    ["", "2026-12-15T11:30:00Z", "2026-12-15T12:30:00Z"],
  ]) {
    updateSettings({ company_country: country });
    const id = invoiceDue("2026-12-14");
    at(early);
    openList();
    applyLateFees({ byTheHour: true });
    expect(total(id)).toBe(100);
    at(late);
    openList();
    expect(total(id)).toBe(105);
  }
});

test("no fee while a bank debit settles, and one when it fails", () => {
  const [paid, failed] = [invoiceDue("2026-12-14"), invoiceDue("2026-12-14")];
  at("2026-12-13T12:00:00Z");
  for (const id of [paid, failed]) {
    markPaymentProcessing({
      reference: `pi_${id}`,
      invoice_id: id,
      gateway: "stripe",
      method_type: "sepa_debit",
      amount: 100,
      currency: "EUR",
      source: "checkout",
    });
  }
  at("2026-12-16T12:00:00Z");
  openList();
  expect(applyLateFees({ byTheHour: true })).toBe(0);
  clearPaymentProcessing(`pi_${failed}`);
  expect(applyLateFees({ byTheHour: true })).toBe(1);
  expect([total(paid), total(failed)]).toEqual([100, 105]);
});

test("a payment page opened before the fee takes the old amount, the link takes the new one", async () => {
  const id = invoiceDue("2026-12-14");
  const { share_token, invoice_number } = getInvoice(id)!;
  const asked: number[] = [];
  setStripeConfiguredChecker(() => true);
  setStripeClientResolver(
    async () =>
      ({
        checkout: {
          sessions: {
            create: async (session: any) => {
              asked.push(session.line_items[0].price_data.unit_amount);
              return { id: `cs_${asked.length}`, url: "https://pay.example" };
            },
          },
        },
      }) as any,
  );
  const openPage = async () => {
    const res = await app.request(`/api/v1/public/invoices/${share_token}/pay`, { method: "POST" });
    expect(res.status).toBe(200);
  };
  at("2026-12-14T12:00:00Z");
  await openPage();
  at("2026-12-15T12:00:00Z");
  await runScheduledTasks();

  // What they were shown is what they pay. The fee stays open, nothing is lost or booked twice.
  const session = {
    id: "cs_1",
    payment_intent: "pi_1",
    payment_status: "paid",
    amount_total: 10000,
    currency: "eur",
    metadata: { invoice_id: id },
  };
  expect(handlePaymentSuccess(session as never)).toBe(true);
  expect(getInvoice(id)).toMatchObject({
    invoice_number,
    total: 105,
    amount_paid: 100,
    open_amount: 5,
    status: "overdue",
  });
  await openPage();
  expect(asked).toEqual([10000, 500]);
});
