// A business in Germany can't record cash: software that does needs a certified
// security device there. Every way to record a payment or a refund refuses it and
// says what to do instead, in the reader's language. Without a country, a German
// region or VAT ID counts. What was recorded before stays.

import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { getPaymentExportRows } from "../services/accounting-export.service";
import { createToken } from "../services/api-token.service";
import { setUserLanguage } from "../services/auth.service";
import { createCustomer } from "../services/customer.service";
import {
  createCreditNote,
  createInvoice,
  finaliseForSending,
  getInvoice,
} from "../services/invoice.service";
import { listPayments, recordPayment } from "../services/payment.service";
import { updateSettings } from "../services/settings.service";
import { UI_LANGUAGES } from "../types/user";
import { resetEnvCache } from "../utils/env";
import { CASH_REFUSALS } from "../utils/payment-methods";

const TEST_DB = "./data/test-cash-payments.db";
const { NO_CASH, NO_CASH_REFUND, CASH_NEEDS_COUNTRY } = CASH_REFUSALS;
let app: Hono;
let token: string;
let userId: string;
let customerId: string;

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(`/api/v1${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

/** A sent invoice over 100. */
function invoice(): string {
  const { id } = createInvoice({
    customer_id: customerId,
    issue_date: "2026-12-01",
    items: [{ description: "Work", quantity: 1, unit_price: 100 }],
  });
  finaliseForSending(id);
  return id;
}

/** A sent credit note for an invoice that was paid, so 100 goes back. */
function creditNote(): string {
  const id = invoice();
  recordPayment(id, { amount: 100, payment_date: "2026-12-05", method: "card" });
  const note = createCreditNote(id);
  if (!note.success) throw new Error(note.error);
  return finaliseForSending(note.data.id)!.id;
}

const refund = (id: string, refund_method?: string) =>
  post(`/invoices/${id}/mark-paid`, { refund_method });

const pay = (id: string, method: string, headers?: Record<string, string>) =>
  post(`/invoices/${id}/payments`, { amount: 40, payment_date: "2026-12-10", method }, headers);

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "cashpaymentspass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  const res = await post("/auth/login", { username: "admin", password: "cashpaymentspass" });
  token = ((await res.json()) as { data: { token: string } }).data.token;
  userId = (getDb().query("SELECT id FROM users").get() as { id: string }).id;
  customerId = createCustomer({ name: "Ada Ltd" }).id;
});

afterAll(() => {
  resetEnvCache();
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

beforeEach(() => {
  setUserLanguage(userId, null);
  updateSettings({ company_country: "DE", locale: "en-US", company_tax_id: "" });
});

test("cash is refused in Germany, and nothing is recorded", async () => {
  const id = invoice();
  const res = await pay(id, "cash");
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ success: false, error: NO_CASH.en, code: "NO_CASH" });
  expect(listPayments(id)).toEqual([]);
  expect(getInvoice(id)).toMatchObject({ status: "sent", amount_paid: 0 });
});

test("one payment for several invoices is refused as a whole", async () => {
  const ids = [invoice(), invoice()];
  const groupPayment = (method: string) =>
    post("/invoices/group-payments", {
      payment_date: "2026-12-10",
      method,
      allocations: ids.map((invoice_id) => ({ invoice_id, amount: 40 })),
    });
  const res = await groupPayment("cash");
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ success: false, error: NO_CASH.en, code: "NO_CASH" });
  expect(ids.flatMap(listPayments)).toEqual([]);
  expect((await groupPayment("check")).status).toBe(201);
});

test("a refund in cash is refused, one in another way or without saying how is not", async () => {
  const id = creditNote();
  const res = await refund(id, "cash");
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({
    success: false,
    error: NO_CASH_REFUND.en,
    code: "NO_CASH_REFUND",
  });
  expect(getInvoice(id)).toMatchObject({ status: "sent", refunded_amount: 0, refund_method: null });
  expect((await refund(id)).status).toBe(200);
  expect(getInvoice(id)).toMatchObject({
    status: "paid",
    refunded_amount: 100,
    refund_method: null,
  });
  expect((await refund(creditNote(), "card")).status).toBe(200);
});

test("every other method stays, and so does marking the invoice as paid", async () => {
  const id = invoice();
  for (const method of ["bank_transfer", "card", "check", "credit", "other"]) {
    const res = await post(`/invoices/${id}/payments`, {
      amount: 10,
      payment_date: "2026-12-10",
      method,
    });
    expect(res.status).toBe(201);
  }
  expect((await post(`/invoices/${id}/mark-paid`, {})).status).toBe(200);
  expect(getInvoice(id)).toMatchObject({ status: "paid", amount_paid: 100 });
});

test("a business elsewhere, or without a country, records cash as before", async () => {
  for (const country of ["AT", "US", ""]) {
    updateSettings({ company_country: country });
    expect((await pay(invoice(), "cash")).status).toBe(201);
    expect((await refund(creditNote(), "cash")).status).toBe(200);
  }
});

test("without a country, a German region or VAT ID is enough to refuse it", async () => {
  for (const german of [{ locale: "de-DE" }, { company_tax_id: "DE 123456789" }]) {
    updateSettings({ company_country: "", locale: "de-AT", company_tax_id: "", ...german });
    const res = await pay(invoice(), "cash");
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: CASH_NEEDS_COUNTRY.en,
      code: "CASH_NEEDS_COUNTRY",
    });
    expect(await (await refund(creditNote(), "cash")).json()).toMatchObject({
      code: "CASH_NEEDS_COUNTRY",
    });
    expect((await pay(invoice(), "bank_transfer")).status).toBe(201);
    updateSettings({ company_country: "AT" });
    expect((await pay(invoice(), "cash")).status).toBe(201);
  }
});

test("cash recorded before keeps its method, and the payment can be deleted", async () => {
  updateSettings({ company_country: "AT" });
  const id = invoice();
  await pay(id, "cash");
  const note = creditNote();
  await refund(note, "cash");
  updateSettings({ company_country: "DE" });
  expect(getInvoice(note)).toMatchObject({ refunded_amount: 100, refund_method: "cash" });
  const files = getPaymentExportRows({}).filter((row) => row.method === "cash");
  expect(files.map((row) => row.amount)).toEqual(expect.arrayContaining([40, -100]));
  const [payment] = listPayments(id);
  expect(payment).toMatchObject({ method: "cash", amount: 40 });
  const res = await app.request(`/api/v1/invoices/${id}/payments/${payment!.id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(res.status).toBe(200);
});

test("the service itself refuses it, so no other way in goes around it", () => {
  const id = invoice();
  const cash = { amount: 40, payment_date: "2026-12-10", method: "cash" };
  expect(() => recordPayment(id, cash)).toThrow(NO_CASH.en);
  expect(recordPayment(id, { ...cash, imported: true }).success).toBe(true);
});

test("a request can't pass for an import", async () => {
  const body = { amount: 40, payment_date: "2026-12-10", method: "cash", imported: true };
  expect((await post(`/invoices/${invoice()}/payments`, body)).status).toBe(400);
});

test("an AI tool gets the same answer", async () => {
  const res = await post(
    "/mcp",
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "record_payment",
        arguments: { invoice_id: invoice(), amount: 40, method: "cash" },
      },
    },
    { Authorization: `Bearer ${createToken(userId, "assistant", []).token}` },
  );
  const { result } = (await res.json()) as {
    result: { isError: boolean; content: { text: string }[] };
  };
  expect(result.isError).toBe(true);
  expect(result.content[0]!.text).toContain(NO_CASH.en);
});

test("the answer comes in the language somebody picked, else in the one of their device", async () => {
  const id = invoice();
  const text = async (asked?: string) => {
    const res = await pay(id, "cash", asked ? { "Accept-Language": asked } : {});
    return ((await res.json()) as { error: string }).error;
  };
  expect(await text()).toBe(NO_CASH.en);
  expect(await text("de-DE,de;q=0.9,en;q=0.8")).toBe(NO_CASH.de);
  expect(await text("pt-BR, fr;q=0.8")).toBe(NO_CASH.fr);
  setUserLanguage(userId, "tr");
  expect(await text("de-DE")).toBe(NO_CASH.tr);
});

test("the web app has the same words", () => {
  const locales = join(import.meta.dir, "../../../frontend/src/i18n/locales");
  for (const language of UI_LANGUAGES) {
    const file = JSON.parse(readFileSync(join(locales, `${language}.json`), "utf-8"));
    expect(file.record_payment.no_cash).toBe(NO_CASH[language]);
    expect(file.refund.no_cash).toBe(NO_CASH_REFUND[language]);
    expect(file.record_payment.cash_needs_country).toBe(CASH_NEEDS_COUNTRY[language]);
  }
});
