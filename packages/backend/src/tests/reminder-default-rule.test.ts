// A new workspace starts with one reminder rule: a week after the due date,
// created when the first-run setup finishes, in the language it picked. A
// workspace that already has rules, or that finished its setup before this
// existed, gets nothing.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { type OutgoingEmail, setFallbackMailSender } from "../services/email.service";
import { createInvoice, markSent } from "../services/invoice.service";
import {
  createDefaultRule,
  createRule,
  listRules,
  processAllReminders,
  removeUntouchedDefaultRule,
  updateRule,
} from "../services/reminder.service";
import { toIsoDate } from "../utils/date";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-reminder-default-rule.db";
const previousSmtpHost = process.env.SMTP_HOST;
let app: Hono;
let token: string;
let sent: OutgoingEmail[] = [];

function saveSettings(body: Record<string, string>) {
  return app.request("/api/v1/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

function daysAgo(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return toIsoDate(d);
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  delete process.env.SMTP_HOST;
  resetEnvCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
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

// Each test starts as a workspace that has not finished its setup.
beforeEach(() => {
  sent = [];
  const db = getDb();
  db.run("DELETE FROM reminder_log");
  db.run("DELETE FROM reminder_rules");
  db.run("DELETE FROM settings WHERE key = 'onboarding_completed'");
  db.run("UPDATE settings SET value = 'en-US' WHERE key = 'locale'");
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

describe("default reminder rule", () => {
  test("a fresh database has no rule until the setup finishes", async () => {
    expect(listRules()).toHaveLength(0);
    await saveSettings({ company_name: "Still setting up" });
    expect(listRules()).toHaveLength(0);
  });

  test("finishing the setup adds one active rule, a week after the due date", async () => {
    const res = await saveSettings({ onboarding_completed: "true", company_name: "Bakery" });
    expect(res.status).toBe(200);

    const rules = listRules();
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({
      name: "Overdue reminder",
      type: "after_due",
      days_offset: 7,
      view_condition: "any",
      is_active: 1,
    });
    expect(rules[0].email_subject).toBe("Overdue: invoice {{invoice_number}}");
  });

  test("later saves add nothing, and a deleted rule stays deleted", async () => {
    await saveSettings({ onboarding_completed: "true" });
    await saveSettings({ onboarding_completed: "true", company_name: "Renamed" });
    expect(listRules()).toHaveLength(1);

    getDb().run("DELETE FROM reminder_rules");
    await saveSettings({ onboarding_completed: "true", company_name: "Renamed again" });
    expect(listRules()).toHaveLength(0);
  });

  test("a workspace that already has a rule keeps just that one", async () => {
    createRule({
      name: "My own",
      days_offset: 3,
      type: "before_due",
      email_subject: "Soon due",
      email_body: "Hello",
      is_active: true,
    });
    await saveSettings({ onboarding_completed: "true" });
    expect(listRules().map((r) => r.name)).toEqual(["My own"]);
  });

  test("the rule speaks the language picked in the setup, English when the app has none", async () => {
    await saveSettings({ onboarding_completed: "true", locale: "de-DE" });
    expect(listRules()[0]).toMatchObject({
      name: "Zahlungserinnerung",
      email_subject: "Überfällig: Rechnung {{invoice_number}}",
    });

    getDb().run("DELETE FROM reminder_rules");
    expect(createDefaultRule("nl-NL")?.name).toBe("Overdue reminder");
  });

  test("its words are the ones the rule editor offers for an overdue rule", () => {
    const locales = join(import.meta.dir, "../../../frontend/src/i18n/locales");
    for (const lang of ["en", "tr", "de", "es", "fr"]) {
      getDb().run("DELETE FROM reminder_rules");
      const rule = createDefaultRule(lang);
      const editor = JSON.parse(
        readFileSync(join(locales, `${lang}.json`), "utf-8"),
      ).reminder_rules;
      expect(rule?.email_subject).toBe(editor.default_subject_overdue);
      expect(rule?.email_body).toBe(editor.default_body_overdue);
    }
  });

  test("it reminds about an invoice seven days overdue, once", async () => {
    await saveSettings({ onboarding_completed: "true" });
    const customer = createCustomer({ name: "Late Payer Ltd", email: "late@example.com" });
    for (const overdue of [6, 7]) {
      const invoice = createInvoice({
        customer_id: customer.id,
        issue_date: daysAgo(overdue + 14),
        due_date: daysAgo(overdue),
        items: [{ description: "Work", quantity: 1, unit_price: 100 }],
      });
      markSent(invoice.id);
    }

    expect(await processAllReminders()).toEqual({ sent: 1, errors: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("late@example.com");
    expect(sent[0].subject).toStartWith("Overdue: invoice ");
    expect(sent[0].text).toContain("Hi Late Payer Ltd,");

    expect(await processAllReminders()).toEqual({ sent: 0, errors: 0 });
  });
});

describe("default reminder rule and the sample data", () => {
  test("the sample schedule replaces an untouched default rule", async () => {
    await saveSettings({ onboarding_completed: "true" });
    expect(listRules()).toHaveLength(1);

    removeUntouchedDefaultRule();
    expect(listRules()).toHaveLength(0);
  });

  test("an edited default rule, or one that has sent a reminder, stays", () => {
    const edited = createDefaultRule("en");
    updateRule(edited!.id, { email_body: "Please pay." });
    removeUntouchedDefaultRule();
    expect(listRules()).toHaveLength(1);

    getDb().run("DELETE FROM reminder_rules");
    const used = createDefaultRule("en")!;
    const customer = createCustomer({ name: "Reminded", email: "reminded@example.com" });
    const invoice = createInvoice({
      customer_id: customer.id,
      issue_date: daysAgo(30),
      due_date: daysAgo(10),
      items: [{ description: "Work", quantity: 1, unit_price: 100 }],
    });
    getDb().run("INSERT INTO reminder_log (id, invoice_id, rule_id) VALUES ('log-1', ?, ?)", [
      invoice.id,
      used.id,
    ]);
    removeUntouchedDefaultRule();
    expect(listRules().map((r) => r.id)).toEqual([used.id]);
  });

  test("loading the sample data leaves its four rules and no default", async () => {
    getDb().run("DELETE FROM invoices");
    await saveSettings({ onboarding_completed: "true" });
    const res = await app.request("/api/v1/settings/seed-sample-data", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const names = listRules().map((r) => r.name);
    expect(names).toHaveLength(4);
    expect(names).not.toContain("Overdue reminder");
  });
});
