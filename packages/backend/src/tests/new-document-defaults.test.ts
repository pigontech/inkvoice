// What a new invoice or quote starts with: every role can read the defaults
// from Settings (#85), and a converted quote or a duplicate gets a due date
// that fits its own issue date.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { createInvoice, duplicateInvoice, getInvoice } from "../services/invoice.service";
import { convertToInvoice, createQuote, duplicateQuote } from "../services/quote.service";
import { updateSettings } from "../services/settings.service";
import { addDays } from "../utils/cash-discount";
import { moveWithIssueDate, todayIso } from "../utils/date";
import { resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";
import { dueDateFor } from "../utils/payment-terms";

const TEST_DB = "./data/test-new-document-defaults.db";
let app: Hono;
let customerId = "";

const items = [{ description: "Work", quantity: 1, unit_price: 100 }];

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123456";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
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
  customerId = createCustomer({ name: "Kunde GmbH" }).id;
  for (const role of ["Accountant", "Viewer", "ExternalAccountant"]) {
    getDb().run(
      "INSERT INTO users (id, username, password_hash, is_admin, is_active, role) VALUES (?, ?, 'x', 0, 1, ?)",
      [`user-${role}`, role.toLowerCase(), role],
    );
  }
  updateSettings({
    currency: "EUR",
    default_payment_terms: "Net 14",
    default_notes: "Vielen Dank",
    date_format: "DD.MM.YYYY",
    company_iban: "DE89370400440532013000",
    company_bank_details: "Musterbank",
    email_bcc: "books@example.com",
  });
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

describe("GET /workspace-defaults", () => {
  const read = async (path: string, role?: string) => {
    const token =
      role &&
      (await signToken({ sub: `user-${role}`, username: role.toLowerCase(), is_admin: false }));
    return app.request(`/api/v1${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  };

  test("gives every role what a new document starts with", async () => {
    for (const role of ["Accountant", "Viewer", "ExternalAccountant"]) {
      const res = await read("/workspace-defaults", role);
      expect(res.status).toBe(200);
      const { data } = (await res.json()) as { data: Record<string, string> };
      expect(data).toMatchObject({
        currency: "EUR",
        default_payment_terms: "Net 14",
        default_notes: "Vielen Dank",
        date_format: "DD.MM.YYYY",
      });
    }
  });

  test("leaves the rest of Settings to owners and Admins", async () => {
    const { data } = (await (await read("/workspace-defaults", "Accountant")).json()) as {
      data: Record<string, string>;
    };
    const allowed = new Set([
      "currency",
      "base_currency",
      "exchange_rate_auto_fetch",
      "locale",
      "date_format",
      "number_format",
      "fiscal_year_start_month",
      "prices_include_tax",
      "default_payment_terms",
      "default_notes",
      "default_quote_validity_days",
      "default_quote_notes",
      "payment_confirmation_enabled",
      "company_country",
      "email_configured",
    ]);
    expect(Object.keys(data).filter((key) => !allowed.has(key))).toEqual([]);
    expect((await read("/settings", "Accountant")).status).toBe(403);
  });

  test("needs a sign-in", async () => {
    expect((await read("/workspace-defaults")).status).toBe(401);
  });
});

describe("due dates of invoices made from another document", () => {
  const quote = () =>
    createQuote({ customer_id: customerId, issue_date: "2026-10-01", currency: "EUR", items });

  const convert = () => {
    const res = convertToInvoice(quote().id);
    if (!res.success) throw new Error(res.error);
    return getInvoice(res.data.invoice_id)!;
  };

  test("a converted quote is due by the default payment terms", () => {
    const inv = convert();
    expect(inv.payment_terms).toBe("Net 14");
    expect(inv.due_date).toBe(addDays(inv.issue_date, 14));
  });

  test("custom terms are kept without inventing a due date", () => {
    updateSettings({ default_payment_terms: "Zahlbar nach Absprache" });
    try {
      const inv = convert();
      expect(inv.payment_terms).toBe("Zahlbar nach Absprache");
      expect(inv.due_date).toBeNull();
    } finally {
      updateSettings({ default_payment_terms: "Net 14" });
    }
  });

  test("a duplicate is due as long after today as the original was after its issue date", () => {
    const old = createInvoice({
      customer_id: customerId,
      issue_date: "2026-10-01",
      due_date: "2026-10-31",
      payment_terms: "Net 30",
      items,
    });
    const copy = duplicateInvoice(old.id)!;
    expect(copy.issue_date).toBe(todayIso());
    expect(copy.due_date).toBe(addDays(todayIso(), 30));
    const open = createInvoice({ customer_id: customerId, issue_date: "2026-10-01", items });
    expect(duplicateInvoice(open.id)!.due_date).toBeNull();
  });

  test("a duplicated quote is valid as long as the original was", () => {
    const old = createQuote({
      customer_id: customerId,
      issue_date: "2026-10-01",
      valid_until: "2026-10-15",
      items,
    });
    expect(duplicateQuote(old.id)!.valid_until).toBe(addDays(todayIso(), 14));
    expect(duplicateQuote(quote().id)!.valid_until).toBeNull();
  });

  test("the date helpers cross months and never go before the issue date", () => {
    expect(dueDateFor("2026-12-22", "Net 14")).toBe("2027-01-05");
    expect(dueDateFor("2026-12-22", "due on receipt")).toBe("2026-12-22");
    expect(dueDateFor("2026-12-22", null)).toBeNull();
    expect(moveWithIssueDate("2026-03-31", "2026-03-01", "2026-12-22")).toBe("2027-01-21");
    expect(moveWithIssueDate("2026-02-20", "2026-03-01", "2026-12-22")).toBe("2026-12-22");
  });
});
