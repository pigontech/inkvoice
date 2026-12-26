// A server that was off on a reminder's day makes up for it on its next run.
// October 2026: the 9th is a Friday, the 12th a Monday.

import { afterAll, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { setFallbackMailSender } from "../services/email.service";
import { createInvoice, markSent } from "../services/invoice.service";
import { createRule, processAllReminders } from "../services/reminder.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-reminder-catch-up.db";
const previousSmtpHost = process.env.SMTP_HOST;
let sent: string[] = [];
let emailSetUp = true;
let customerId: string;

function removeDatabase() {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
}

/** Runs the reminders at noon UTC of a day and says which went out. */
async function runOn(day: string): Promise<string[]> {
  setSystemTime(new Date(`${day}T12:00:00Z`));
  sent = [];
  await processAllReminders();
  return sent.sort();
}

function rule(name: string, days_offset: number, type = "after_due") {
  createRule({
    name,
    days_offset,
    type,
    email_subject: `${name}: {{due_date}}`,
    email_body: "Hello",
    is_active: true,
  });
}

function invoiceDue(due_date: string) {
  const invoice = createInvoice({
    customer_id: customerId,
    issue_date: "2026-09-01",
    due_date,
    items: [{ description: "Work", quantity: 1, unit_price: 100 }],
  });
  markSent(invoice.id);
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  delete process.env.SMTP_HOST;
  resetEnvCache();
  removeDatabase();
  initDatabase();
  runMigrations();
  await seed();
  getDb().run("UPDATE settings SET value = 'YYYY-MM-DD' WHERE key = 'date_format'");
  customerId = createCustomer({ name: "Late Payer Ltd", email: "late@example.com" }).id;
  setFallbackMailSender({
    isAvailable: async () => emailSetUp,
    send: async (message) => {
      sent.push(message.subject);
      return { success: true };
    },
  });
});

beforeEach(() => {
  emailSetUp = true;
  const db = getDb();
  db.run("DELETE FROM reminder_log");
  db.run("DELETE FROM reminder_rules");
  db.run("DELETE FROM settings WHERE key = 'reminder_last_run'");
  db.run("UPDATE invoices SET deleted_at = datetime('now')");
});

afterAll(() => {
  setSystemTime();
  setFallbackMailSender(null);
  closeDatabase();
  removeDatabase();
  if (previousSmtpHost === undefined) delete process.env.SMTP_HOST;
  else process.env.SMTP_HOST = previousSmtpHost;
  resetEnvCache();
});

describe("reminders after the server was off", () => {
  test("Monday sends what Saturday and Sunday missed, each once", async () => {
    rule("Overdue", 3);
    for (const due of ["2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09"]) invoiceDue(due);

    expect(await runOn("2026-10-09")).toEqual(["Overdue: 2026-10-06"]);
    expect(await runOn("2026-10-12")).toEqual([
      "Overdue: 2026-10-07",
      "Overdue: 2026-10-08",
      "Overdue: 2026-10-09",
    ]);
    expect(await runOn("2026-10-12")).toEqual([]);
  });

  test("it goes back three days, no further", async () => {
    rule("Overdue", 3);
    invoiceDue("2026-10-05"); // its day was the 8th, four days before
    invoiceDue("2026-10-06");

    await runOn("2026-10-05");
    expect(await runOn("2026-10-12")).toEqual(["Overdue: 2026-10-06"]);
  });

  test("with no day known yet, only today counts", async () => {
    rule("Overdue", 3);
    invoiceDue("2026-10-08");
    invoiceDue("2026-10-09");
    invoiceDue("2026-10-10"); // its day is the 13th

    expect(await runOn("2026-10-12")).toEqual(["Overdue: 2026-10-09"]);
    expect(await runOn("2026-10-14")).toEqual(["Overdue: 2026-10-10"]);
  });

  test("rules before and on the due date don't catch up", async () => {
    rule("Soon", 2, "before_due");
    rule("Today", 0, "on_due");
    rule("Overdue", 1);
    await runOn("2026-10-09");
    invoiceDue("2026-10-10"); // Saturday: on the day, and overdue on Sunday
    invoiceDue("2026-10-13"); // "before" was Sunday

    expect(await runOn("2026-10-12")).toEqual(["Overdue: 2026-10-10"]);
  });

  test("an invoice two rules fit gets only the later reminder", async () => {
    rule("Second", 2);
    rule("First", 1);
    await runOn("2026-10-09");
    invoiceDue("2026-10-09"); // First was the 10th, Second the 11th

    expect(await runOn("2026-10-12")).toEqual(["Second: 2026-10-09"]);
    expect(await runOn("2026-10-12")).toEqual([]);
  });

  test("two rules of the same day send one reminder, also over later runs", async () => {
    rule("One", 3);
    rule("Other", 3);
    invoiceDue("2026-10-09");

    expect(await runOn("2026-10-12")).toHaveLength(1);
    expect(await runOn("2026-10-12")).toEqual([]);
  });

  test("a new rule or a late entered invoice sends nothing for days the server ran", async () => {
    await runOn("2026-10-10");
    await runOn("2026-10-11");
    rule("Overdue", 3);
    invoiceDue("2026-10-06"); // its day was the 9th
    invoiceDue("2026-10-07"); // the 10th
    invoiceDue("2026-10-09"); // the 12th, when the server is off

    expect(await runOn("2026-10-11")).toEqual([]);
    expect(await runOn("2026-10-13")).toEqual(["Overdue: 2026-10-09"]);
  });

  test("a day without email set up is not made up for", async () => {
    rule("Overdue", 3);
    invoiceDue("2026-10-07");
    invoiceDue("2026-10-08");
    invoiceDue("2026-10-09"); // its day is the 12th, when the server is off
    emailSetUp = false;
    await runOn("2026-10-10");
    await runOn("2026-10-11");
    emailSetUp = true;

    expect(await runOn("2026-10-13")).toEqual(["Overdue: 2026-10-09"]);
  });
});
