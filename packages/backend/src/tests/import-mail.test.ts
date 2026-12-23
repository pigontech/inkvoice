// An import mails nobody, and neither do the reminders and statements that are
// switched on: on the first day they pass over what an import brought.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createToken } from "../services/api-token.service";
import { createCustomer } from "../services/customer.service";
import { setFallbackMailSender } from "../services/email.service";
import { createInvoice, markSent } from "../services/invoice.service";
import { suggestInvoiceImportMapping } from "../services/invoice-import.service";
import { processQuoteReminders } from "../services/quote-reminder.service";
import { createRule, processAllReminders } from "../services/reminder.service";
import { getSetting, updateSettings } from "../services/settings.service";
import { processAllStatements } from "../services/statement-schedule.service";
import { toIsoDate } from "../utils/date";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-import-mail.db";
const previousSmtpHost = process.env.SMTP_HOST;
let app: Hono;
let headers: Record<string, string>;
let sent: string[] = [];

const day = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return toIsoDate(d);
};

/** 1 (Monday) to 7 of the day `n` days from now, counted in UTC as the schedule does. */
const weekday = (n: number) => String(new Date(`${day(n)}T00:00:00Z`).getUTCDay() || 7);

function removeFiles() {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  delete process.env.SMTP_HOST;
  resetEnvCache();
  setFallbackMailSender({
    isAvailable: async () => true,
    send: async (message) => {
      sent.push(`${message.to}: ${message.subject}`);
      return { success: true };
    },
  });
});

/** A workspace with every automatic mail on, whose weekly statements are due today. */
beforeEach(async () => {
  closeDatabase();
  removeFiles();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  const { id } = getDb().query("SELECT id FROM users WHERE username = 'admin'").get() as {
    id: string;
  };
  headers = { Authorization: `Bearer ${createToken(id, "import", []).token}` };
  for (const [type, days_offset] of [
    ["before_due", 3],
    ["after_due", 7],
  ] as const) {
    createRule({
      name: type,
      type,
      days_offset,
      email_subject: `${type} {{invoice_number}}`,
      email_body: "Hello",
      is_active: true,
    });
  }
  createRule({
    name: "quote",
    target: "quote",
    type: "before_expiry",
    days_offset: 2,
    email_subject: "quote {{quote_number}}",
    email_body: "Hello",
    is_active: true,
  });
  updateSettings({
    statement_auto_enabled: "true",
    statement_auto_frequency: "weekly",
    statement_auto_day: weekday(0),
    statement_auto_filter: "open",
    statement_next_run_date: day(0),
    payment_confirmation_enabled: "true",
  });
  sent = [];
});

afterAll(() => {
  setFallbackMailSender(null);
  closeDatabase();
  removeFiles();
  if (previousSmtpHost !== undefined) process.env.SMTP_HOST = previousSmtpHost;
  resetEnvCache();
});

async function scheduler(): Promise<string[]> {
  sent = [];
  await processAllReminders();
  await processQuoteReminders();
  await processAllStatements();
  return sent.sort();
}

/** The same as a clock `hours` ahead, for what looks at when something was entered. */
const later = (hours: number) =>
  getDb().run("UPDATE invoices SET created_at = datetime(created_at, ?)", [`-${hours} hours`]);

async function importCsv() {
  createCustomer({ name: "Imported Ltd", email: "imported@example.com" });
  await importRows([
    `Imported Ltd,OLD-1,100,${day(-37)},${day(-7)},Sent`,
    `Imported Ltd,OLD-2,200,${day(-27)},${day(3)},Sent`,
  ]);
}

async function importRows(rows: string[]) {
  const csv = ["Client Name,Invoice Number,Amount,Date,Due Date,Status", ...rows].join("\n");
  const res = await app.request("/api/v1/invoices/import", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      csv,
      mapping: suggestInvoiceImportMapping(csv.split("\n")[0]!.split(",")),
      dry_run: false,
    }),
  });
  expect(res.status).toBe(200);
}

async function importBackup() {
  const zip = readFileSync(
    join(import.meta.dir, "fixtures", "backup-import", "crater-6.0.6-mysql-full.zip"),
  );
  const form = new FormData();
  form.append("backup", new File([new Uint8Array(zip)], "backup.zip"));
  form.append("company_id", "1");
  const res = await app.request("/api/v1/invoices/import/backup", {
    method: "POST",
    headers,
    body: form,
  });
  expect(res.status).toBe(200);
  const db = getDb();
  const unpaid = db
    .query("SELECT id FROM invoices WHERE status IN ('sent', 'overdue') ORDER BY invoice_number")
    .all() as { id: string }[];
  expect(unpaid.length).toBeGreaterThan(1);
  db.run("UPDATE invoices SET due_date = ? WHERE id = ?", [day(-7), unpaid[0]!.id]);
  db.run("UPDATE invoices SET due_date = ? WHERE id = ?", [day(3), unpaid[1]!.id]);
  db.run("UPDATE quotes SET status = 'sent', valid_until = ?", [day(2)]);
}

describe.each([
  ["a CSV file", importCsv],
  ["a Crater backup", importBackup],
] as const)("%s", (_, run) => {
  test("mails nobody on the first day, and follows the rules after it", async () => {
    await run();
    expect(await scheduler()).toEqual([]);
    later(23);
    expect(await scheduler()).toEqual([]);
    later(2);
    const mails = await scheduler();
    expect(mails.filter((m) => m.includes("after_due"))).toHaveLength(1);
    expect(mails.filter((m) => m.includes("before_due"))).toHaveLength(1);
    // The statements of this run went out a day late, and none was lost.
    expect(mails.some((m) => !/_due/.test(m))).toBe(true);
    expect(getSetting("statement_next_run_date")! > day(0)).toBe(true);
  });
});

test("everybody else gets their mail on time while imported invoices wait", async () => {
  const { id } = createCustomer({ name: "Here before", email: "before@example.com" });
  const own = createInvoice({
    customer_id: id,
    issue_date: day(-37),
    due_date: day(-7),
    items: [{ description: "Work", quantity: 1, unit_price: 50, tax_rate: 0 }],
  });
  markSent(own.id);
  await importCsv();
  const mails = await scheduler();
  expect(mails).toHaveLength(2);
  expect(mails.every((m) => m.startsWith("before@example.com: "))).toBe(true);
  // The run stays open for the ones that wait.
  expect(getSetting("statement_next_run_date")).toBe(day(0));
  expect(await scheduler()).toEqual([]);
});

test("somebody who imports every day still gets the statement, two days late", async () => {
  await importCsv();
  // The statements were due today, then yesterday, then the day before.
  for (const daysAgo of [0, 1, 2]) {
    later(24);
    updateSettings({
      statement_auto_day: weekday(-daysAgo),
      statement_next_run_date: day(-daysAgo),
    });
    await importRows([`Imported Ltd,DAILY-${daysAgo},50,${day(-20)},${day(20)},Sent`]);
    sent = [];
    await processAllStatements();
    expect(sent).toHaveLength(daysAgo === 2 ? 1 : 0);
    expect(getSetting("statement_next_run_date")! > day(0)).toBe(daysAgo === 2);
  }
});
