// Reminder rules can follow read receipts: a rule can remind only about
// invoices the client has not opened yet, or only about those they have
// opened (with {{viewed_date}}), so the wording fits. 'any' is the old
// behaviour and the default.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { type OutgoingEmail, setFallbackMailSender } from "../services/email.service";
import { createInvoice, markSent } from "../services/invoice.service";
import { createRule, processAllReminders } from "../services/reminder.service";
import { updateSettings } from "../services/settings.service";
import { toIsoDate } from "../utils/date";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-reminder-read-receipts.db";
const previousSmtpHost = process.env.SMTP_HOST;
let app: Hono;
let token: string;
let sent: OutgoingEmail[] = [];

function daysAgo(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return toIsoDate(d);
}

/** A sent invoice due `dueDaysAgo` days ago, opened by the client or not. */
function unpaidInvoice(email: string, dueDaysAgo: number, viewedAt: string | null): string {
  const cust = createCustomer({ name: email.split("@")[0], email });
  const inv = createInvoice({
    customer_id: cust.id,
    issue_date: daysAgo(dueDaysAgo + 14),
    due_date: daysAgo(dueDaysAgo),
    items: [{ description: "Work", quantity: 1, unit_price: 100 }],
  });
  markSent(inv.id);
  getDb().run("UPDATE invoices SET first_viewed_at = ?, last_viewed_at = ? WHERE id = ?", [
    viewedAt,
    viewedAt,
    inv.id,
  ]);
  return inv.id;
}

function rule(viewCondition: "any" | "not_viewed" | "viewed" | undefined, days: number) {
  return createRule({
    name: `After ${days} days (${viewCondition ?? "default"})`,
    days_offset: days,
    type: "after_due",
    view_condition: viewCondition,
    email_subject: "Invoice {{invoice_number}}",
    email_body: "Opened on {{viewed_date}}.",
    is_active: true,
  });
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  delete process.env.SMTP_HOST;
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "testpass123" }),
  });
  token = ((await res.json()) as { data: { token: string } }).data.token;
  setFallbackMailSender({
    isAvailable: async () => true,
    send: async (message) => {
      sent.push(message);
      return { success: true };
    },
  });
});

afterEach(() => {
  sent = [];
  getDb().run("DELETE FROM reminder_log");
  getDb().run("DELETE FROM reminder_rules");
});

afterAll(() => {
  setFallbackMailSender(null);
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
  if (previousSmtpHost === undefined) delete process.env.SMTP_HOST;
  else process.env.SMTP_HOST = previousSmtpHost;
  resetEnvCache();
});

describe("reminders driven by read receipts", () => {
  test("a not_viewed rule reminds only about invoices the client has not opened", async () => {
    unpaidInvoice("unopened-a@example.com", 3, null);
    unpaidInvoice("opened-a@example.com", 3, "2026-01-10 09:30:00");
    rule("not_viewed", 3);

    const result = await processAllReminders();

    expect(result).toEqual({ sent: 1, errors: 0 });
    expect(sent.map((m) => m.to)).toEqual(["unopened-a@example.com"]);
  });

  test("a viewed rule reminds only about opened invoices and fills {{viewed_date}}", async () => {
    unpaidInvoice("unopened-b@example.com", 5, null);
    unpaidInvoice("opened-b@example.com", 5, "2026-01-10 09:30:00");
    rule("viewed", 5);

    await processAllReminders();

    expect(sent.map((m) => m.to)).toEqual(["opened-b@example.com"]);
    expect(sent[0].text).toStartWith("Opened on 2026-01-10.\n\n");
  });

  test("a rule without a condition reminds about every unpaid invoice, as before", async () => {
    unpaidInvoice("unopened-c@example.com", 6, null);
    unpaidInvoice("opened-c@example.com", 6, "2026-01-10 09:30:00");
    const created = rule(undefined, 6);
    expect(created.view_condition).toBe("any");

    await processAllReminders();

    expect(sent.map((m) => m.to).sort()).toEqual([
      "opened-c@example.com",
      "unopened-c@example.com",
    ]);
  });

  test("a reminder goes to the global BCC list too", async () => {
    unpaidInvoice("copied@example.com", 7, null);
    rule(undefined, 7);
    updateSettings({ email_bcc: "archive@example.com" });
    try {
      await processAllReminders();
      expect(sent.map((m) => [m.to, m.bcc])).toEqual([
        ["copied@example.com", ["archive@example.com"]],
      ]);
    } finally {
      updateSettings({ email_bcc: "" });
    }
  });

  test("two rules on the same day send one reminder per invoice, worded by whether it was opened", async () => {
    unpaidInvoice("unopened-d@example.com", 8, null);
    unpaidInvoice("opened-d@example.com", 8, "2026-01-10 09:30:00");
    createRule({
      name: "Unopened",
      days_offset: 8,
      type: "after_due",
      view_condition: "not_viewed",
      email_subject: "Did you get invoice {{invoice_number}}?",
      email_body: "b",
      is_active: true,
    });
    createRule({
      name: "Opened",
      days_offset: 8,
      type: "after_due",
      view_condition: "viewed",
      email_subject: "Invoice {{invoice_number}} is overdue",
      email_body: "b",
      is_active: true,
    });

    await processAllReminders();

    const byTo = Object.fromEntries(sent.map((m) => [m.to, m.subject]));
    expect(Object.keys(byTo).sort()).toEqual(["opened-d@example.com", "unopened-d@example.com"]);
    expect(byTo["unopened-d@example.com"]).toStartWith("Did you get invoice");
    expect(byTo["opened-d@example.com"]).toEndWith("is overdue");
  });

  test("amounts and dates read as on the invoice, in the customer's language", async () => {
    const english = createCustomer({ name: "Amy", email: "format-en@example.com" });
    const german = createCustomer({
      name: "Jonas",
      email: "format-de@example.com",
      language: "de-DE",
    });
    for (const cust of [english, german]) {
      const inv = createInvoice({
        customer_id: cust.id,
        issue_date: daysAgo(25),
        due_date: daysAgo(11),
        items: [{ description: "Work", quantity: 1, unit_price: 1234.5 }],
      });
      markSent(inv.id);
    }
    createRule({
      name: "Formats",
      days_offset: 11,
      type: "after_due",
      email_subject: "Invoice {{invoice_number}}",
      email_body: "{{amount_due}} of {{total}}, due {{due_date}}",
      is_active: true,
    });

    await processAllReminders();

    const byTo = Object.fromEntries(sent.map((m) => [m.to, m]));
    expect(byTo["format-en@example.com"].text).toStartWith(
      `$1,234.50 of $1,234.50, due ${daysAgo(11)}\n\n`,
    );
    // Intl puts a no-break space before the symbol in German.
    expect(byTo["format-de@example.com"].text).toStartWith(
      `1.234,50\u00a0$ of 1.234,50\u00a0$, due ${daysAgo(11)}\n\n`,
    );
    // Under the rule's own words, the open amount is labelled in the same language.
    expect(byTo["format-en@example.com"].text).toContain("Amount due: $1,234.50");
    expect(byTo["format-de@example.com"].text).toContain("Offener Betrag: 1.234,50\u00a0$");
    expect(byTo["format-de@example.com"].html).toContain('<html lang="de"');
    expect(byTo["format-de@example.com"].html).toContain("Offener Betrag");
  });

  test("a rule that has sent reminders can be deleted", async () => {
    unpaidInvoice("deleted-rule@example.com", 9, null);
    const used = rule("any", 9);
    await processAllReminders();
    expect(sent).toHaveLength(1);

    const res = await app.request(`/api/v1/reminder-rules/${used.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const left = getDb()
      .query("SELECT COUNT(*) AS n FROM reminder_log WHERE rule_id = ?")
      .get(used.id) as { n: number };
    expect(left.n).toBe(0);
  });

  test("the API stores the condition and rejects an unknown one", async () => {
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
    const body = {
      name: "Nudge",
      days_offset: 2,
      type: "after_due",
      email_subject: "s",
      email_body: "b",
      is_active: true,
    };

    const created = await app.request("/api/v1/reminder-rules", {
      method: "POST",
      headers,
      body: JSON.stringify({ ...body, view_condition: "not_viewed" }),
    });
    expect(created.status).toBe(201);
    const rule = ((await created.json()) as { data: { id: string; view_condition: string } }).data;
    expect(rule.view_condition).toBe("not_viewed");

    const updated = await app.request(`/api/v1/reminder-rules/${rule.id}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ view_condition: "viewed" }),
    });
    expect(
      ((await updated.json()) as { data: { view_condition: string } }).data.view_condition,
    ).toBe("viewed");

    const bad = await app.request("/api/v1/reminder-rules", {
      method: "POST",
      headers,
      body: JSON.stringify({ ...body, view_condition: "sometimes" }),
    });
    expect(bad.status).toBe(400);
  });
});
