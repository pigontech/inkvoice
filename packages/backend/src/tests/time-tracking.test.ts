import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { getInvoice } from "../services/invoice.service";
import { renderInvoiceHtml } from "../services/pdf.service";
import { updateSettings } from "../services/settings.service";
import {
  calculateMonthBalance,
  createEntry,
  deleteEntry,
  getExpiredCredit,
  getMonthBalance,
  releaseExpiredCredit,
  reopenMonth,
  saveTerms,
  settleMonth,
} from "../services/time-tracking.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-time-tracking.db";
const TODAY = "2027-06-15";

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "timetrackingtestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  updateSettings({ default_payment_terms: "Net 14" });
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

function makeCustomer(): string {
  const id = crypto.randomBytes(16).toString("hex");
  getDb().run("INSERT INTO customers (id, name) VALUES (?, ?)", [id, "Casa Test"]);
  saveTerms(id, { hourly_rate: 70, included_minutes_per_month: 30, included_from: "2027-01" });
  return id;
}

function log(customerId: string, work_date: string, minutes: number) {
  const result = createEntry(customerId, { work_date, minutes, description: "Änderung" });
  if (!result.success) throw new Error(result.error);
  return result.data;
}

describe("calculateMonthBalance", () => {
  const terms = { hourly_rate: 70, included_minutes_per_month: 30, included_from: "2027-01" };
  const balanceFor = (worked: Record<string, number>, month: string, released = {}) =>
    calculateMonthBalance(terms, null, worked, released, month);

  test("unused minutes roll over within the year", () => {
    const { balance } = balanceFor({ "2027-03": 80 }, "2027-03");
    expect(balance.credit_before_minutes).toBe(90);
    expect(balance.credit_used_minutes).toBe(80);
    expect(balance.billed_minutes).toBe(0);
    expect(balance.credit_after_minutes).toBe(10);
  });

  test("only the rest beyond the credit is billed, rounded up once for the month", () => {
    const { balance } = balanceFor({ "2027-01": 31, "2027-02": 47 }, "2027-02");
    expect(balance.credit_before_minutes).toBe(30);
    expect(balance.overage_minutes).toBe(17);
    expect(balance.billed_minutes).toBe(30);
    expect(balance.amount).toBe(35);
  });

  test("credit left on December 31 is reported as expired, not carried over", () => {
    const { balance, expired } = balanceFor({ "2027-12": 60 }, "2028-01");
    expect(expired).toEqual({ "2027": 300 });
    expect(balance.credit_before_minutes).toBe(30);
  });

  test("released minutes add to the month they are released in", () => {
    const { balance } = balanceFor({ "2028-02": 100 }, "2028-02", { "2028-02": 45 });
    expect(balance.credit_before_minutes).toBe(105);
    expect(balance.billed_minutes).toBe(0);
  });

  test("no credit accrues before the contract starts", () => {
    const late = { ...terms, included_from: "2027-03" };
    const run = (worked: Record<string, number>, month: string) =>
      calculateMonthBalance(late, null, worked, {}, month).balance;
    expect(run({ "2027-02": 10 }, "2027-02").billed_minutes).toBe(15);
    expect(run({}, "2027-04").credit_before_minutes).toBe(60);
  });
});

describe("settling a month", () => {
  test("bills the overage as a draft with the time statement and service period", () => {
    const customerId = makeCustomer();
    log(customerId, "2027-01-10", 50);
    log(customerId, "2027-01-20", 10);

    const result = settleMonth(customerId, "2027-01", TODAY);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.billed_minutes).toBe(30);

    const invoice = getInvoice(result.data.invoice_id!)!;
    expect(invoice.status).toBe("draft");
    expect(invoice.total).toBe(35);
    expect(invoice.due_date).toBe("2027-06-29");
    expect([invoice.service_period_start, invoice.service_period_end]).toEqual([
      "2027-01-01",
      "2027-01-31",
    ]);
    expect(invoice.notes).toContain("10.01.2027  0:50 h  Änderung");
  });

  test("a month covered by credit closes without an invoice", () => {
    const customerId = makeCustomer();
    log(customerId, "2027-02-03", 20);
    const result = settleMonth(customerId, "2027-02", TODAY);
    expect(result.success && result.data.invoice_id).toBe(null);
  });

  test("entries of a settled month can no longer change", () => {
    const customerId = makeCustomer();
    const entry = log(customerId, "2027-01-05", 20);
    settleMonth(customerId, "2027-01", TODAY);

    expect(
      createEntry(customerId, { work_date: "2027-01-30", minutes: 5, description: "x" }).success,
    ).toBe(false);
    expect(deleteEntry(customerId, entry.id).success).toBe(false);
  });

  test("months are settled in order and only once they are over", () => {
    const customerId = makeCustomer();
    log(customerId, "2027-01-05", 20);
    log(customerId, "2027-02-05", 20);

    expect(settleMonth(customerId, "2027-02", TODAY).success).toBe(false);
    expect(settleMonth(customerId, "2027-06", TODAY).success).toBe(false);
    expect(settleMonth(customerId, "2027-01", TODAY).success).toBe(true);
    expect(settleMonth(customerId, "2027-01", TODAY).success).toBe(false);
  });

  test("reopening removes the draft invoice and unlocks the entries", () => {
    const customerId = makeCustomer();
    log(customerId, "2027-01-05", 45);
    const settled = settleMonth(customerId, "2027-01", TODAY);
    if (!settled.success) throw new Error(settled.error);

    expect(reopenMonth(customerId, "2027-01").success).toBe(true);
    expect(getInvoice(settled.data.invoice_id!)?.deleted_at).toBeTruthy();
    expect(
      createEntry(customerId, { work_date: "2027-01-30", minutes: 5, description: "x" }).success,
    ).toBe(true);
  });

  test("a month whose invoice was sent cannot be reopened", () => {
    const customerId = makeCustomer();
    log(customerId, "2027-01-05", 45);
    const settled = settleMonth(customerId, "2027-01", TODAY);
    if (!settled.success) throw new Error(settled.error);
    getDb().run("UPDATE invoices SET status = 'sent' WHERE id = ?", [settled.data.invoice_id]);

    expect(reopenMonth(customerId, "2027-01").success).toBe(false);
  });

  test("the German template prints the time statement next to the service period", () => {
    const customerId = makeCustomer();
    log(customerId, "2027-01-10", 50);
    const settled = settleMonth(customerId, "2027-01", TODAY);
    if (!settled.success) throw new Error(settled.error);
    const template = getDb()
      .query("SELECT id FROM templates WHERE type = 'builtin' AND name = 'Deutsch'")
      .get() as { id: string };
    getDb().run("UPDATE invoices SET template_id = ? WHERE id = ?", [
      template.id,
      settled.data.invoice_id,
    ]);

    const html = renderInvoiceHtml(settled.data.invoice_id!)!;
    expect(html).toContain("Aufstellung der Zeiten, Januar 2027");
    expect(html).toContain("10.01.2027  0:50 h  Änderung");
    expect(html).not.toContain("<strong>Leistungszeitraum:</strong> Aufstellung");
  });
});

describe("credit over time", () => {
  test("changing the allowance does not rewrite credit a closed month already used", () => {
    const customerId = makeCustomer();
    log(customerId, "2027-01-10", 10);
    settleMonth(customerId, "2027-01", TODAY);
    saveTerms(customerId, {
      hourly_rate: 70,
      included_minutes_per_month: 60,
      included_from: "2027-01",
    });

    expect(getMonthBalance(customerId, "2027-01").credit_after_minutes).toBe(20);
    expect(getMonthBalance(customerId, "2027-02").credit_before_minutes).toBe(80);
  });

  test("expired credit is fixed once December is closed and can be released, not more", () => {
    const customerId = makeCustomer();
    log(customerId, "2027-12-01", 60);
    const release = { month: "2028-03", expired_year: "2027" };
    expect(releaseExpiredCredit(customerId, { ...release, minutes: 30 }).success).toBe(false);

    expect(settleMonth(customerId, "2027-12", "2028-02-01").success).toBe(true);
    expect(getMonthBalance(customerId, "2027-06").worked_minutes).toBe(0);
    expect(getExpiredCredit(customerId, "2027")).toEqual({
      year: "2027",
      minutes: 300,
      released_minutes: 0,
    });

    expect(releaseExpiredCredit(customerId, { ...release, minutes: 301 }).success).toBe(false);
    expect(releaseExpiredCredit(customerId, { ...release, minutes: 120 }).success).toBe(true);
    expect(releaseExpiredCredit(customerId, { ...release, minutes: 181 }).success).toBe(false);
    expect(getMonthBalance(customerId, "2028-03").credit_before_minutes).toBe(90 + 120);
    expect(reopenMonth(customerId, "2027-12").success).toBe(false);
  });

  test("moving the allowance start earlier does not refill months before the first close", () => {
    const customerId = makeCustomer();
    saveTerms(customerId, {
      hourly_rate: 70,
      included_minutes_per_month: 30,
      included_from: "2027-03",
    });
    log(customerId, "2027-03-02", 10);
    settleMonth(customerId, "2027-03", TODAY);
    saveTerms(customerId, {
      hourly_rate: 70,
      included_minutes_per_month: 30,
      included_from: "2027-01",
    });

    expect(getMonthBalance(customerId, "2027-02").credit_after_minutes).toBe(0);
  });
});
